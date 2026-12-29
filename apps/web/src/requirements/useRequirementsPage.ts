import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  getRequirement,
  getTender,
  listDocuments,
  listGates,
  listRequirements,
} from "../api/client";
import type {
  BidListItemResponse,
  DocumentResponse,
  GateResponse,
  RequirementDetailResponse,
  RequirementResponse,
} from "../api/client";
import { isGone } from "../bid/bidReader";
import { runIsGoing } from "../documents/page/titleWords";
import { latestGate } from "../gates/latestGate";
import { QUIET_READ_FLOOR_MS } from "../home/useBidList";
import { useBoundedPoll } from "../hooks/useBoundedPoll";
import { useEventStream } from "../hooks/useEventStream";
import type { StreamRead } from "../hooks/useEventStream";
import { useListReads } from "../hooks/useListReads";
import { pageMoment } from "./pageMoment";

// The Requirements page's reads: the bid, its latest run's reviews and every
// requirement. Three as the page opens, the bid's files as a fourth while the
// review waits ("Did TenderOS miss anything?"), and none while it rests: the
// run's stream says when something moved.
//
// Three people in one office share 100 requests a minute, so:
// - a message on the stream reads the bid, once in 10 seconds at most; the
//   reviews only when the run, its step or its open review moved; the list only
//   when a run has just finished reading;
// - a poll reads the bid only while a run reads the tender, because the api
//   sends no message for its progress. First after 5 seconds, then up to 30;
// - a 429 is waited out, and the page keeps what it shows.
//
// The three are put on the page together. One at a time, a bid whose review has
// opened would show for a moment beside the reviews from before it, and the
// title would say something that was never so.

export interface Shown {
  bid: BidListItemResponse;
  // The latest run's; empty with no run.
  gates: readonly GateResponse[];
  // Those set aside too.
  all: readonly RequirementResponse[];
}

export interface Detail {
  one: RequirementDetailResponse;
  // When this page last had it from the api (Date.now()).
  at: number;
}

// What this page has split and joined since it was opened.
export interface Made {
  // Each new part, with the one it was cut from.
  partOf: ReadonlyMap<string, string>;
  // The codes that became part of a requirement.
  joinedIn: ReadonlyMap<string, readonly string[]>;
}
const NOTHING_MADE: Made = { partOf: new Map(), joinedIn: new Map() };

// Only a requirement read by itself has its page's text, and says why it was
// checked as it was. In the list it has neither.
const hasDetail = (one: RequirementResponse): one is RequirementDetailResponse =>
  "check_reasoning" in one;

interface Parts {
  bid?: boolean;
  gates?: boolean;
  list?: boolean;
}
const EVERYTHING: Parts = { bid: true, gates: true, list: true };

export interface RequirementsReads {
  shown: Shown | null;
  // Every version of the bid's files, read while the review waits and when a
  // requirement's file was replaced; null until then, and when they could not
  // be read.
  docs: readonly DocumentResponse[] | null;
  docsFailed: boolean;
  readDocs: () => Promise<void>;
  gone: boolean;
  // The first read failed.
  failed: boolean;
  // A later one did, so what is shown may be old.
  stale: boolean;
  // The poll stopped after 15 minutes with no change.
  stopped: boolean;
  // Another number when the list is another list: a run has read the tender, or
  // a new review has opened. Its order is then made again.
  order: number;
  now: (parts?: Parts) => Promise<void>;
  checkAgain: () => Promise<void>;
  // What this page changed itself, as the api answered.
  putOne: (one: RequirementResponse) => void;
  // The first part, then the new ones.
  putSplit: (parts: readonly RequirementResponse[]) => void;
  // `other` is part of it now, and is deleted.
  putJoined: (one: RequirementResponse, other: RequirementResponse) => void;
  made: Made;
  putGate: (gate: GateResponse) => void;
  // A requirement with its page's text: kept until the requirement changes.
  detailOf: (one: RequirementResponse) => Detail | null;
  // Reads it; resolves to null when that failed.
  readDetail: (id: string) => Promise<RequirementDetailResponse | null>;
}

export const REQUIREMENTS_POLL_FIRST_MS = 5_000;
const BUSY_WAIT_MS = 60_000;

const runKey = ({ run, open_gate, status, outcome }: BidListItemResponse) =>
  [run?.id, run?.status, run?.step, open_gate?.gate_id, status, outcome?.kind].join(" ");

// Whether the step is one in which the list is being written.
const isWriting = (bid: BidListItemResponse) =>
  runIsGoing(bid) &&
  (bid.run!.step === null ||
    bid.run!.step === "planning" ||
    bid.run!.step === "extracting_requirements");

// A decision is never taken back, so a review this page has seen decided is not
// opened again by a read that began before it.
const keepDecided = (
  fresh: readonly GateResponse[],
  before: readonly GateResponse[],
): readonly GateResponse[] =>
  fresh.map((gate) => {
    if (gate.status !== "pending") return gate;
    const was = before.find((one) => one.gate_id === gate.gate_id);
    return was !== undefined && was.status !== "pending" ? was : gate;
  });

export const isReadingNow = ({ bid, all, gates }: Shown) =>
  pageMoment({ bid, all, gates }).is === "reading";

export function useRequirementsPage(tenderId: string): RequirementsReads {
  const [shown, setShown] = useState<Shown | null>(null);
  const [order, setOrder] = useState(0);
  const [gone, setGone] = useState(false);
  const [trouble, setTrouble] = useState(false);
  const [details, setDetails] = useState<ReadonlyMap<string, Detail>>(new Map());
  const [made, setMade] = useState(NOTHING_MADE);
  // Deleted by a join of this page. A list that was asked for before the join
  // still has them, and would put them back. An id never comes again.
  const joinedAway = useRef(new Set<string>());

  const latest = useRef<Shown | null>(null);
  const here = useRef(true);
  const sent = useRef(0);
  const applied = useRef(0);
  const lastRead = useRef(Number.NEGATIVE_INFINITY);
  const heldUntil = useRef(0);
  const reads = useListReads();
  const soonRef = useRef<(parts: Parts) => void>(() => {});

  const put = useCallback((next: Shown) => {
    const before = latest.current;
    latest.current = next;
    setShown(next);
    if (before === null) return;
    const reviewOf = (one: Shown) => latestGate(one.gates, "requirement_review")?.gate_id;
    const isRead = isReadingNow(before) && !isReadingNow(next);
    const isNewReview =
      reviewOf(next) !== undefined && reviewOf(next) !== reviewOf(before) && !isReadingNow(next);
    if (isRead || isNewReview) setOrder((number) => number + 1);
  }, []);

  const now = useCallback(
    async (asked: Parts = EVERYTHING): Promise<void> => {
      const number = ++sent.current;
      const before = latest.current;
      // As the page opens the list does not wait for the bid.
      const list = () => {
        const started = reads.start();
        return listRequirements(tenderId, { includeSetAside: true }).then((fresh) => ({
          started,
          fresh,
        }));
      };
      const parts = before === null ? EVERYTHING : asked;
      if (parts.bid) lastRead.current = Date.now();
      try {
        const listed = parts.list ? list() : null;
        // Its failure is met below; the bid's may come first.
        listed?.catch(() => {});
        const bid = parts.bid ? await getTender(tenderId) : before!.bid;
        if (!here.current) return;
        const moved = before === null || runKey(before.bid) !== runKey(bid);
        const isWritten =
          before !== null && moved && isReadingNow(before) && !isWriting(bid) && listed === null;
        const { run } = bid;
        const [gates, answer] = await Promise.all([
          run === null
            ? []
            : parts.gates || moved
              ? listGates(run.id)
              : (latest.current?.gates ?? []),
          listed ?? (isWritten ? list() : null),
        ]);
        if (!here.current) return;
        const current = latest.current;
        const all =
          answer === null
            ? (current?.all ?? [])
            : reads
                .merge(answer.started, answer.fresh, [...(current?.all ?? [])])
                .filter((one) => !joinedAway.current.has(one.id));
        // A later round has answered already: only its list can still add
        // something, and useListReads.ts has settled that.
        if (current !== null && number < applied.current) {
          put({ ...current, all });
        } else {
          applied.current = number;
          put({ bid, all, gates: keepDecided(gates, current?.gates ?? []) });
        }
        setTrouble(false);
      } catch (err) {
        if (!here.current) return;
        if (isGone(err)) {
          setGone(true);
          return;
        }
        if (err instanceof ApiError && err.status === 429) {
          const wait = err.retryAfterSeconds;
          heldUntil.current = Date.now() + (wait === null ? BUSY_WAIT_MS : wait * 1000);
          // What is shown stays, and it is read once the wait is over.
          if (latest.current !== null) {
            soonRef.current(asked);
            return;
          }
        }
        setTrouble(true);
      }
    },
    [tenderId, reads, put],
  );

  // Once for all that ask within 10 seconds, and not before a 429 allows.
  const due = useRef<Parts | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soon = useCallback(
    (parts: Parts) => {
      due.current = { ...due.current, ...parts };
      if (timer.current !== null) return;
      const at = Math.max(lastRead.current + QUIET_READ_FLOOR_MS, heldUntil.current);
      timer.current = setTimeout(
        () => {
          timer.current = null;
          const asked = due.current ?? {};
          due.current = null;
          void now(asked);
        },
        Math.max(0, at - Date.now()),
      );
    },
    [now],
  );
  soonRef.current = soon;

  useEffect(() => {
    here.current = true;
    void now();
    return () => {
      here.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [now]);

  // ---------------------------------------- what moves while the page is open

  const bid = shown?.bid ?? null;
  const run = bid?.run ?? null;
  const following = bid !== null && bid.status === "created" && runIsGoing(bid);
  const opened = useRef<string | null>(null);
  useEventStream<null>(
    async (why: StreamRead) => {
      // The page has just read what the first of the three would.
      if (why === "connecting") return null;
      if (why === "open" && opened.current !== run?.id) {
        // What happened between the page's first read and the stream's start.
        opened.current = run?.id ?? null;
        await now({ bid: true, gates: true });
      } else {
        soon({ bid: true });
      }
      return null;
    },
    run?.id ?? "",
    following,
  );

  const reading = shown !== null && isReadingNow(shown);
  const poll = useBoundedPoll(
    async () => {
      if (Date.now() < heldUntil.current) return;
      await now({ bid: true });
    },
    reading,
    bid === null ? "" : `${runKey(bid)} ${run?.extraction?.done} ${run?.extraction?.total}`,
    REQUIREMENTS_POLL_FIRST_MS,
  );

  // ---------------------------------------- the bid's files

  // The review that waits. A file no requirement came from is in no citation,
  // so only this list has it.
  const moment = shown === null ? null : pageMoment(shown);
  const waiting = moment?.is === "open" ? moment.gate.gate_id : "";
  // The files of requirements whose own was replaced: the title says which day,
  // and the paper opens the new one.
  const replaced = (shown?.all ?? [])
    .filter((one) => one.rejected_at === null && one.source_mark_reason === "replaced")
    .flatMap((one) => (one.citations ?? []).map((place) => place.document_id));
  const replacedKey = [...new Set(replaced)].sort().join(" ");
  const [docs, setDocs] = useState<{
    waiting: string;
    replaced: string;
    all: DocumentResponse[];
  } | null>(null);
  const [docsFailed, setDocsFailed] = useState(false);
  const docsAsked = useRef(0);
  const readDocs = useCallback(async () => {
    const number = ++docsAsked.current;
    try {
      const all = await listDocuments(tenderId, true);
      if (!here.current || number !== docsAsked.current) return;
      // Only now: "Try again" is under a person's hand until there is an answer.
      setDocsFailed(false);
      setDocs({ waiting, replaced: replacedKey, all });
    } catch {
      // The words that need it are written to stand without it.
      if (here.current && number === docsAsked.current) setDocsFailed(true);
    }
  }, [tenderId, waiting, replacedKey]);
  // One read for both, and none again for what is known.
  const docsKnown =
    (waiting === "" || docs?.waiting === waiting) &&
    (replacedKey === "" || docs?.replaced === replacedKey);
  useEffect(() => {
    if (!docsKnown) void readDocs();
  }, [docsKnown, readDocs]);

  const lastQuiet = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    function quietly() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastQuiet.current < QUIET_READ_FLOOR_MS) return;
      if (Date.now() < heldUntil.current) return;
      lastQuiet.current = Date.now();
      void now();
      if (waiting !== "") void readDocs();
    }
    window.addEventListener("focus", quietly);
    document.addEventListener("visibilitychange", quietly);
    return () => {
      window.removeEventListener("focus", quietly);
      document.removeEventListener("visibilitychange", quietly);
    };
  }, [now, waiting, readDocs]);

  const { stopped, checkAgain: pollAgain } = poll;
  const checkAgain = useCallback(async () => {
    // Puts the poll back to its first delay as well.
    if (stopped) pollAgain();
    await now();
  }, [now, stopped, pollAgain]);

  // ---------------------------------------- one requirement

  // These are as the api has them now. `into` puts them in the list.
  const putRows = useCallback(
    (
      rows: readonly RequirementResponse[],
      into: (all: readonly RequirementResponse[]) => readonly RequirementResponse[],
    ) => {
      const read = rows.filter(hasDetail);
      for (const { id } of rows) reads.changed(id);
      if (read.length > 0) {
        setDetails((before) => {
          const after = new Map(before);
          for (const one of read) after.set(one.id, { one, at: Date.now() });
          return after;
        });
      }
      const current = latest.current;
      if (current !== null) put({ ...current, all: into(current.all) });
    },
    [reads, put],
  );

  const putOne = useCallback(
    (one: RequirementResponse) =>
      putRows([one], (all) => all.map((row) => (row.id === one.id ? one : row))),
    [putRows],
  );

  const putSplit = useCallback(
    (parts: readonly RequirementResponse[]) => {
      const [first, ...later] = parts;
      const isPart = new Set(later.map(({ id }) => id));
      putRows(parts, (all) =>
        all
          .filter((row) => !isPart.has(row.id))
          .flatMap((row) => (row.id === first.id ? parts : [row])),
      );
      setMade((before) => ({
        ...before,
        partOf: new Map([...before.partOf, ...later.map(({ id }) => [id, first.id] as const)]),
      }));
    },
    [putRows],
  );

  const putJoined = useCallback(
    (one: RequirementResponse, other: RequirementResponse) => {
      joinedAway.current.add(other.id);
      putRows([one], (all) =>
        all.filter((row) => row.id !== other.id).map((row) => (row.id === one.id ? one : row)),
      );
      setMade((before) => ({
        ...before,
        joinedIn: new Map(before.joinedIn).set(one.id, [
          ...(before.joinedIn.get(one.id) ?? []),
          other.display_code,
        ]),
      }));
    },
    [putRows],
  );

  const putGate = useCallback(
    (gate: GateResponse) => {
      const current = latest.current;
      if (current === null) return;
      put({
        ...current,
        gates: current.gates.map((one) => (one.gate_id === gate.gate_id ? gate : one)),
      });
      // The run moves on a moment later, and its stream may be down.
      soon({ bid: true, gates: true });
    },
    [put, soon],
  );

  const readDetail = useCallback(
    async (id: string) => {
      try {
        const one = await getRequirement(id);
        if (here.current) putOne(one);
        return one;
      } catch {
        return null;
      }
    },
    [putOne],
  );

  const detailOf = useCallback(
    (one: RequirementResponse) => {
      const kept = details.get(one.id);
      const isSame =
        kept !== undefined &&
        kept.one.updated_at === one.updated_at &&
        (kept.one.source_marked_at ?? null) === (one.source_marked_at ?? null);
      return isSame ? kept : null;
    },
    [details],
  );

  return {
    shown,
    docs: docs?.all ?? null,
    docsFailed,
    readDocs,
    gone,
    failed: shown === null && trouble,
    stale: shown !== null && trouble,
    stopped,
    order,
    now,
    checkAgain,
    putOne,
    putSplit,
    putJoined,
    made,
    putGate,
    detailOf,
    readDetail,
  };
}

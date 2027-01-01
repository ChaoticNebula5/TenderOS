import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  getCompliance,
  getComplianceTrace,
  getRequirement,
  getTender,
  listCompliance,
  listDocuments,
  listGates,
  listRequirements,
} from "../api/client";
import type {
  BidListItemResponse,
  ComplianceResponse,
  ComplianceTraceResponse,
  DocumentResponse,
  GateResponse,
  RequirementDetailResponse,
  RequirementResponse,
} from "../api/client";
import { isGone } from "../bid/bidReader";
import { runIsGoing } from "../documents/page/titleWords";
import { keepDecided, latestGate } from "../gates/latestGate";
import { QUIET_READ_FLOOR_MS } from "../home/useBidList";
import { useEventStream } from "../hooks/useEventStream";
import type { StreamRead } from "../hooks/useEventStream";
import { useListReads } from "../hooks/useListReads";
import { detailNow } from "../requirementList/detail";
import type { Detail } from "../requirementList/detail";
import { pageMoment } from "./pageMoment";

// The Compliance page's reads: the bid, its latest run's reviews, every live
// requirement and every answer. Four as the page opens, two for the row that is
// open, and none while it rests: the run's stream says when something moved.
// Nothing is polled, because the api says nothing of how far a check has come.
//
// Three people in one office share 100 requests a minute, so:
// - a message on the stream reads the bid, once in 10 seconds at most; the
//   reviews only when the run, its step or its open review moved; the two lists
//   only when TenderOS has just finished checking;
// - a 429 is waited out, and the page keeps what it shows.
//
// The four are put on the page together, so that a title never counts answers of
// one moment beside a review of another.

export interface Shown {
  bid: BidListItemResponse;
  // The latest run's; empty with no run.
  gates: readonly GateResponse[];
  // Those set aside are not among them.
  all: readonly RequirementResponse[];
  entries: readonly ComplianceResponse[];
}

interface Parts {
  bid?: boolean;
  gates?: boolean;
  // Both of them.
  lists?: boolean;
}
const EVERYTHING: Parts = { bid: true, gates: true, lists: true };

export interface ComplianceReads {
  shown: Shown | null;
  gone: boolean;
  // The first read failed.
  failed: boolean;
  // A later one did, so what is shown may be old.
  stale: boolean;
  // Another number when the list is another list: TenderOS has checked every
  // requirement again. Its order is then made again.
  order: number;
  now: (parts?: Parts) => Promise<void>;
  // Answers as the api has just given them back, and the review once it is
  // decided. A read that began before does not put the old ones back.
  putAnswers: (entries: readonly ComplianceResponse[]) => void;
  putGate: (gate: GateResponse) => void;
  // A requirement with its page's text: kept until the requirement changes.
  detailOf: (one: RequirementResponse) => Detail | null;
  readDetail: (id: string) => Promise<RequirementDetailResponse | null>;
  // What an answer rests on: kept until the answer is another one.
  traceOf: (entry: ComplianceResponse) => ComplianceTraceResponse | null;
  readTrace: (id: string) => Promise<ComplianceTraceResponse | null>;
  // The answer of one requirement, once it was checked by itself.
  readAnswer: (requirementId: string) => Promise<ComplianceResponse | null>;
  // Every version of the bid's files; null until a file of the open row was
  // replaced, and when they could not be read.
  docs: readonly DocumentResponse[] | null;
  readDocs: (replaced: string) => void;
}

const BUSY_WAIT_MS = 60_000;

const runKey = ({ run, open_gate, status, outcome }: BidListItemResponse) =>
  [run?.id, run?.status, run?.step, open_gate?.gate_id, status, outcome?.kind].join(" ");

type MomentOf = Pick<Shown, "bid" | "gates" | "entries">;

const momentOf = ({ bid, gates, entries }: MomentOf) =>
  pageMoment({ bid, gates, hasAnswers: entries.length > 0 }).is;

// Every answer is about to be written, or is being written.
const isWaiting = (shown: MomentOf) =>
  ["held", "checking", "before", "before_again"].includes(momentOf(shown));

const reviewOf = ({ gates }: Pick<Shown, "gates">) =>
  latestGate(gates, "compliance_review")?.gate_id;

// Its answers were written since: a review has opened that was not there, or
// the page is past the moment in which they are written.
const isWritten = (before: MomentOf, now: MomentOf) =>
  !isWaiting(now) &&
  (isWaiting(before) || (reviewOf(now) !== undefined && reviewOf(now) !== reviewOf(before)));

// The proof and the answer are of one moment. Correcting the kind of a paper closes an
// answer, or opens it, and does not touch its time.
type OfAMoment = Pick<ComplianceResponse, "updated_at" | "answer_closed" | "latest_closed">;
const isSameAnswer = (one: OfAMoment, other: OfAMoment) =>
  one.updated_at === other.updated_at &&
  one.answer_closed === other.answer_closed &&
  one.latest_closed === other.latest_closed;

const busyFor = (err: unknown): number | null =>
  err instanceof ApiError && err.status === 429
    ? err.retryAfterSeconds === null
      ? BUSY_WAIT_MS
      : err.retryAfterSeconds * 1000
    : null;

export function useCompliancePage(tenderId: string): ComplianceReads {
  const [shown, setShown] = useState<Shown | null>(null);
  const [order, setOrder] = useState(0);
  const [gone, setGone] = useState(false);
  const [trouble, setTrouble] = useState(false);
  const [details, setDetails] = useState<ReadonlyMap<string, Detail>>(new Map());
  const [traces, setTraces] = useState<ReadonlyMap<string, ComplianceTraceResponse>>(new Map());

  const latest = useRef<Shown | null>(null);
  const here = useRef(true);
  const sent = useRef(0);
  const applied = useRef(0);
  const lastRead = useRef(Number.NEGATIVE_INFINITY);
  const heldUntil = useRef(0);
  const requirementReads = useListReads();
  const answerReads = useListReads();
  const soonRef = useRef<(parts: Parts) => void>(() => {});

  const put = useCallback((next: Shown) => {
    const before = latest.current;
    latest.current = next;
    setShown(next);
    if (before !== null && isWritten(before, next)) setOrder((number) => number + 1);
  }, []);

  const now = useCallback(
    async (asked: Parts = EVERYTHING): Promise<void> => {
      const number = ++sent.current;
      const before = latest.current;
      const parts = before === null ? EVERYTHING : asked;
      if (parts.bid) lastRead.current = Date.now();

      // The two are one part: a requirement without its answer is "not checked".
      const lists = async () => {
        const started = { all: requirementReads.start(), entries: answerReads.start() };
        const [all, entries] = await Promise.all([
          listRequirements(tenderId),
          listCompliance(tenderId),
        ]);
        return { started, all, entries };
      };
      try {
        // As the page opens the lists do not wait for the bid.
        const listed = parts.lists ? lists() : null;
        // Its failure is met below; the bid's may come first.
        listed?.catch(() => {});
        const bid = parts.bid ? await getTender(tenderId) : before!.bid;
        if (!here.current) return;
        const moved = before === null || runKey(before.bid) !== runKey(bid);
        const { run } = bid;
        const gates =
          run === null
            ? []
            : parts.gates || moved
              ? await listGates(run.id)
              : (latest.current?.gates ?? []);
        if (!here.current) return;
        const isOver =
          listed === null &&
          before !== null &&
          (isWritten(before, { bid, gates, entries: before.entries }) ||
            // The list is another one while TenderOS checks once more.
            (isWaiting(before) && momentOf(before) !== momentOf({ ...before, bid, gates })));
        const answer = await (listed ?? (isOver ? lists() : null));
        if (!here.current) return;
        const current = latest.current;
        const both =
          answer === null
            ? { all: current?.all ?? [], entries: current?.entries ?? [] }
            : {
                all: requirementReads.merge(answer.started.all, answer.all, [
                  ...(current?.all ?? []),
                ]),
                entries: answerReads.merge(answer.started.entries, answer.entries, [
                  ...(current?.entries ?? []),
                ]),
              };
        // A later round has answered already: only its lists can still add
        // something, and useListReads.ts has settled that.
        if (current !== null && number < applied.current) {
          put({ ...current, ...both });
        } else {
          applied.current = number;
          put({ bid, gates: keepDecided(gates, current?.gates ?? []), ...both });
        }
        setTrouble(false);
      } catch (err) {
        if (!here.current) return;
        if (isGone(err)) {
          setGone(true);
          return;
        }
        const wait = busyFor(err);
        if (wait !== null) {
          heldUntil.current = Date.now() + wait;
          // What is shown stays, and it is read once the wait is over.
          if (latest.current !== null) {
            soonRef.current(asked);
            return;
          }
        }
        setTrouble(true);
      }
    },
    [tenderId, requirementReads, answerReads, put],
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

  const lastQuiet = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    function quietly() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastQuiet.current < QUIET_READ_FLOOR_MS) return;
      if (Date.now() < heldUntil.current) return;
      lastQuiet.current = Date.now();
      void now();
    }
    window.addEventListener("focus", quietly);
    document.addEventListener("visibilitychange", quietly);
    return () => {
      window.removeEventListener("focus", quietly);
      document.removeEventListener("visibilitychange", quietly);
    };
  }, [now]);

  // ---------------------------------------- one of them

  // A row that opens in a busy minute waits, and is read once more when the api
  // says it may be. Only a second refusal is a failure.
  const patiently = useCallback(async <T>(read: () => Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (err) {
      const wait = busyFor(err);
      if (wait === null) throw err;
      heldUntil.current = Date.now() + wait;
      await new Promise((resolve) => setTimeout(resolve, wait));
      // Nobody is there to read it.
      if (!here.current) throw err;
      return read();
    }
  }, []);

  // When each answer was last put on the page, in the order of the puts. Not by its
  // own time: that is when its transaction began, and can go back.
  const puts = useRef({ count: 0, of: new Map<string, number>() });

  const putAnswers = useCallback(
    (entries: readonly ComplianceResponse[]) => {
      const current = latest.current;
      if (current === null) return;
      const at = ++puts.current.count;
      for (const { id } of entries) {
        puts.current.of.set(id, at);
        answerReads.changed(id);
      }
      const now = new Map(entries.map((entry) => [entry.id, entry]));
      const was = new Set(current.entries.map(({ id }) => id));
      put({
        ...current,
        entries: [
          ...current.entries.map((entry) => now.get(entry.id) ?? entry),
          ...entries.filter(({ id }) => !was.has(id)),
        ],
      });
    },
    [answerReads, put],
  );

  // One answer, read by itself. Nothing is put when a press has put one meanwhile:
  // this read may be of the answer from before it.
  const readEntry = useCallback(
    async (id: string) => {
      const from = puts.current.count;
      const entry = await patiently(() => getCompliance(id));
      if (here.current && (puts.current.of.get(id) ?? 0) <= from) putAnswers([entry]);
      return entry;
    },
    [patiently, putAnswers],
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
        const one = await patiently(() => getRequirement(id));
        if (!here.current) return null;
        requirementReads.changed(id);
        setDetails((before) => new Map(before).set(id, { one, at: Date.now() }));
        const current = latest.current;
        if (current !== null) {
          put({ ...current, all: current.all.map((row) => (row.id === id ? one : row)) });
        }
        return one;
      } catch {
        return null;
      }
    },
    [patiently, requirementReads, put],
  );

  // The proof has to be of the answer on the page. When it is of another one
  // the answer is read once more, and the proof after it if they still differ.
  const readTrace = useCallback(
    async (id: string) => {
      try {
        for (let round = 0; round < 2; round += 1) {
          const trace = await patiently(() => getComplianceTrace(id));
          if (!here.current) return null;
          const isOfThisOne = () => {
            const entry = latest.current?.entries.find((one) => one.id === id);
            return entry !== undefined && isSameAnswer(entry, trace);
          };
          if (!isOfThisOne()) {
            await readEntry(id);
            if (!here.current) return null;
          }
          if (isOfThisOne()) {
            setTraces((before) => new Map(before).set(id, trace));
            return trace;
          }
        }
        return null;
      } catch {
        return null;
      }
    },
    [patiently, readEntry],
  );

  const readAnswer = useCallback(
    async (requirementId: string) => {
      const isIts = (entry: ComplianceResponse) => entry.requirement_id === requirementId;
      const known = latest.current?.entries.find(isIts);
      try {
        if (known !== undefined) return await readEntry(known.id);
        // The first answer of one that had none is known by the requirement only.
        const entry = (await patiently(() => listCompliance(tenderId))).find(isIts) ?? null;
        if (entry !== null && here.current) putAnswers([entry]);
        return entry;
      } catch {
        return null;
      }
    },
    [tenderId, patiently, readEntry, putAnswers],
  );

  const [docs, setDocs] = useState<readonly DocumentResponse[] | null>(null);
  // Which replaced files they were asked for: once for each.
  const docsAsked = useRef(new Set<string>());
  const readDocs = useCallback(
    (replaced: string) => {
      if (docsAsked.current.has(replaced)) return;
      docsAsked.current.add(replaced);
      listDocuments(tenderId, true).then(
        (all) => {
          if (here.current) setDocs(all);
        },
        () => {
          // The words that need them are written to stand without them.
          docsAsked.current.delete(replaced);
        },
      );
    },
    [tenderId],
  );

  return {
    shown,
    gone,
    failed: shown === null && trouble,
    stale: shown !== null && trouble,
    order,
    now,
    putAnswers,
    putGate,
    detailOf: useCallback(
      (one: RequirementResponse) => detailNow(details.get(one.id), one),
      [details],
    ),
    readDetail,
    traceOf: useCallback(
      (entry: ComplianceResponse) => {
        const kept = traces.get(entry.id);
        return kept !== undefined && isSameAnswer(entry, kept) ? kept : null;
      },
      [traces],
    ),
    readTrace,
    readAnswer,
    docs,
    readDocs,
  };
}

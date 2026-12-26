import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  getTender,
  listDocuments,
  listRequirements,
  listSubmissionItems,
  listWorkflowRuns,
} from "../../api/client";
import type {
  BidListItemResponse,
  DocumentResponse,
  RequirementResponse,
  SubmissionItemResponse,
} from "../../api/client";
import { isGone, isWorking } from "../../bid/bidReader";
import { QUIET_READ_FLOOR_MS } from "../../home/useBidList";
import { useBoundedPoll } from "../../hooks/useBoundedPoll";
import { useListReads } from "../../hooks/useListReads";
import { isParsing } from "./fileWords";
import { anyHasRead, tenderRead } from "./tenderRead";
import { isCurrent } from "./versions";

// The Documents page's reads: the bid, every version of its files, and what
// the tender asks for. Three as the page opens, and none while it rests.
//
// Three people in one office share 100 requests a minute, so:
// - a poll reads only while something moves: the files while one is being
//   read, the bid while a run works. First after 5 seconds, then twice as long
//   each time up to 30 (useBoundedPoll). A run at a review polls nothing;
// - the files and the list are read when the run's step changes, not at every
//   round;
// - reads asked for together, or within 5 seconds, are made once (soon);
// - a 429 is waited out, and the page keeps what it shows.
//
// A read is numbered, and an answer older than one already shown is dropped
// (useListReads): a slow read never takes a new file off the page.

export type Part = "bid" | "docs" | "items";
const ALL: readonly Part[] = ["bid", "docs", "items"];

export const DOCUMENTS_POLL_FIRST_MS = 5_000;
export const SOON_MS = 5_000;
const BUSY_WAIT_MS = 60_000;

export interface DocumentsReads {
  bid: BidListItemResponse | null;
  // Every version, without a file this page removed.
  docs: readonly DocumentResponse[] | null;
  // Null when the list has not been read, or could not be.
  items: readonly SubmissionItemResponse[] | null;
  // Whether a run has read the tender; null when nothing could say.
  read: boolean | null;
  // Everything the page's first words rest on has been read, or has failed.
  ready: boolean;
  gone: boolean;
  // The bid or its files could not be read as the page opened.
  failed: boolean;
  // A read after that failed, so what is shown may be old.
  stale: boolean;
  // The poll stopped after 15 minutes with no change.
  stopped: boolean;
  now: (parts?: readonly Part[]) => Promise<void>;
  soon: (parts: readonly Part[]) => void;
  // "Check again", wherever it stands.
  checkAgain: () => Promise<void>;
  // A change this page made and the api has answered.
  putDoc: (doc: DocumentResponse) => void;
  putItem: (item: SubmissionItemResponse) => void;
  removeDoc: (id: string) => void;
  // After a change whose answer was lost: reads again, and says how it stands
  // now. Null when that read failed too.
  docsNow: () => Promise<readonly DocumentResponse[] | null>;
  itemsNow: () => Promise<readonly SubmissionItemResponse[] | null>;
  // Another value each time the run moves on.
  runKey: string | null;
}

const NONE: ReadonlySet<never> = new Set<never>();

export function useDocumentsPage(tenderId: string): DocumentsReads {
  const [bid, setBid] = useState<BidListItemResponse | null>(null);
  const [allDocs, setDocs] = useState<DocumentResponse[] | null>(null);
  const [items, setItems] = useState<SubmissionItemResponse[] | null>(null);
  const [gone, setGone] = useState(false);
  // The parts whose last read had no answer.
  const [failed, setFailed] = useState<ReadonlySet<Part>>(NONE);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(NONE);
  // What the bid's runs say, asked once and only when nothing else does.
  const [runs, setRuns] = useState<{ read: boolean | null } | null>(null);

  const docReads = useListReads();
  const itemReads = useListReads();
  const bidReads = useRef({ sent: 0, shown: 0 });
  const here = useRef(true);
  const lastRead = useRef<Record<Part, number>>({ bid: 0, docs: 0, items: 0 });
  const heldUntil = useRef(0);
  const answered = useRef(new Set<Part>());
  // What the last read of the files and of the list answered, for the two
  // below that need it before the page has drawn it. Null when it failed.
  const latest = useRef<{
    bid: null;
    docs: DocumentResponse[] | null;
    items: SubmissionItemResponse[] | null;
  }>({ bid: null, docs: null, items: null });
  // `soon` below, for a read that has to wait.
  const soonRef = useRef<(parts: readonly Part[]) => void>(() => {});

  const readOne = useCallback(
    async (part: Part): Promise<void> => {
      lastRead.current[part] = Date.now();
      latest.current[part] = null;
      try {
        if (part === "bid") {
          const number = ++bidReads.current.sent;
          const fresh = await getTender(tenderId);
          if (!here.current || number < bidReads.current.shown) return;
          bidReads.current.shown = number;
          setBid(fresh);
        } else if (part === "docs") {
          const started = docReads.start();
          const fresh = await listDocuments(tenderId, true);
          if (!here.current) return;
          latest.current.docs = fresh;
          setDocs((before) => docReads.merge(started, fresh, before ?? []));
        } else {
          const started = itemReads.start();
          const fresh = await listSubmissionItems(tenderId);
          if (!here.current) return;
          latest.current.items = fresh;
          setItems((before) => itemReads.merge(started, fresh, before ?? []));
        }
        answered.current.add(part);
        setFailed((before) =>
          before.has(part) ? new Set([...before].filter((one) => one !== part)) : before,
        );
      } catch (err) {
        if (!here.current) return;
        if (isGone(err)) {
          setGone(true);
          return;
        }
        if (err instanceof ApiError && err.status === 429) {
          const wait = err.retryAfterSeconds;
          heldUntil.current = Date.now() + (wait === null ? BUSY_WAIT_MS : wait * 1000);
          // What is shown stays, and the part is read once the wait is over.
          if (answered.current.has(part)) {
            soonRef.current([part]);
            return;
          }
        }
        setFailed((before) => new Set(before).add(part));
      }
    },
    [tenderId, docReads, itemReads],
  );

  // At once, whatever was read when: a person's press, or a change of theirs.
  const now = useCallback(
    async (parts: readonly Part[] = ALL) => {
      await Promise.all(parts.map(readOne));
    },
    [readOne],
  );

  // Once for all that ask within 5 seconds, and not before a 429 allows.
  const due = useRef(new Set<Part>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soon = useCallback(
    (parts: readonly Part[]) => {
      for (const part of parts) due.current.add(part);
      if (timer.current !== null || due.current.size === 0) return;
      const last = Math.max(...[...due.current].map((part) => lastRead.current[part]));
      const at = Math.max(last + SOON_MS, heldUntil.current);
      timer.current = setTimeout(
        () => {
          timer.current = null;
          const asked = [...due.current];
          due.current.clear();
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

  const docs = useMemo(
    () => (allDocs === null ? null : allDocs.filter((doc) => !removed.has(doc.id))),
    [allDocs, removed],
  );

  // ---------------------------------------- whether a run has read the tender

  const itemsRead = items !== null || failed.has("items");
  const loaded = bid !== null && docs !== null && itemsRead;
  const known = loaded ? tenderRead(bid, docs, items) : null;
  const askRuns = loaded && known === null && runs === null;
  useEffect(() => {
    if (!askRuns) return;
    let current = true;
    listWorkflowRuns(tenderId).then(
      (all) => {
        if (current) setRuns({ read: anyHasRead(all) });
      },
      () => {
        if (current) setRuns({ read: null });
      },
    );
    return () => {
      current = false;
    };
  }, [askRuns, tenderId]);
  const read = known ?? runs?.read ?? null;

  // ---------------------------------------- what moves while the page is open

  const run = bid?.run ?? null;
  const working = bid !== null && isWorking(bid);
  const parsing = docs?.some((doc) => isCurrent(doc) && isParsing(doc)) ?? false;

  // A run that moved on may have read the files, written the list, or both.
  const runKey =
    bid === null ? null : `${run?.id} ${run?.status} ${run?.step} ${bid.open_gate?.gate_id}`;
  const lastRunKey = useRef<string | null>(null);
  useEffect(() => {
    const before = lastRunKey.current;
    lastRunKey.current = runKey;
    if (before !== null && runKey !== null && before !== runKey) soon(["docs", "items"]);
  }, [runKey, soon]);

  // A file says that a run is reading it, and the bid here has no run going:
  // somebody started one.
  const startedElsewhere =
    bid !== null && !working && (docs?.some((doc) => doc.being_read === true) ?? false);
  useEffect(() => {
    if (startedElsewhere) soon(["bid"]);
  }, [startedElsewhere, soon]);

  const fingerprint = JSON.stringify([
    runKey,
    run?.extraction?.done ?? null,
    docs?.map((doc) => [doc.id, doc.parse_status, doc.being_read === true]) ?? null,
  ]);
  const poll = useBoundedPoll(
    async () => {
      if (Date.now() < heldUntil.current) return;
      const parts: Part[] = [];
      if (parsing) parts.push("docs");
      if (working) parts.push("bid");
      await now(parts);
    },
    parsing || working,
    fingerprint,
    DOCUMENTS_POLL_FIRST_MS,
  );

  const lastQuiet = useRef(0);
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

  const { checkAgain: pollAgain } = poll;
  const checkAgain = useCallback(async () => {
    // Puts the poll back to its first delay; the runs are asked again if they
    // did not answer.
    if (poll.stopped) pollAgain();
    setRuns((before) => (before?.read === null ? null : before));
    await now();
  }, [now, poll.stopped, pollAgain]);

  // ---------------------------------------- what this page changed itself

  const putDoc = useCallback(
    (doc: DocumentResponse) => {
      docReads.changed(doc.id);
      setDocs((before) => before?.map((one) => (one.id === doc.id ? doc : one)) ?? null);
    },
    [docReads],
  );
  const putItem = useCallback(
    (item: SubmissionItemResponse) => {
      itemReads.changed(item.id);
      setItems((before) => before?.map((one) => (one.id === item.id ? item : one)) ?? null);
    },
    [itemReads],
  );
  const removeDoc = useCallback((id: string) => {
    setRemoved((before) => new Set(before).add(id));
  }, []);

  const docsNow = useCallback(async () => {
    await readOne("docs");
    return latest.current.docs;
  }, [readOne]);
  const itemsNow = useCallback(async () => {
    await readOne("items");
    return latest.current.items;
  }, [readOne]);

  const shown = bid !== null && docs !== null;
  return {
    bid,
    docs,
    items,
    read,
    ready: loaded && (known !== null || runs !== null),
    gone,
    failed: !shown && (failed.has("bid") || failed.has("docs")),
    stale: shown && [...failed].some((part) => part !== "items" || items !== null),
    stopped: poll.stopped,
    now,
    soon,
    checkAgain,
    putDoc,
    putItem,
    removeDoc,
    docsNow,
    itemsNow,
    runKey,
  };
}

// The bid's requirements, for how many came from a file: read when a question
// that needs them first opens, and kept until the run moves on. Null while they
// are on their way and when they could not be read: the question then says what
// is so either way.
export function useRequirementsOnce(
  tenderId: string,
  wanted: boolean,
  runKey: string | null,
): readonly RequirementResponse[] | null {
  const [kept, setKept] = useState<{
    of: string | null;
    all: readonly RequirementResponse[] | null;
  } | null>(null);
  const known = kept !== null && kept.of === runKey;
  useEffect(() => {
    if (!wanted || known) return;
    let current = true;
    listRequirements(tenderId).then(
      (all) => {
        if (current) setKept({ of: runKey, all });
      },
      () => {
        // Asked again by the next question.
        if (current) setKept({ of: runKey, all: null });
      },
    );
    return () => {
      current = false;
    };
  }, [tenderId, wanted, known, runKey]);
  // A question that closed after a failed read leaves nothing kept.
  if (!wanted && kept !== null && kept.all === null) setKept(null);
  return known ? kept.all : null;
}

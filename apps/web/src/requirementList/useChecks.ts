import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  REQUIREMENT_GONE,
  checkCompliance,
  isFinishedOperation,
  listActiveOperations,
  verifyRequirement,
} from "../api/client";
import type { OperationResponse } from "../api/client";
import { checkRefused } from "./checkWords";
import type { CheckEnd, CheckKind, CheckNow, Refusal } from "./checkWords";

// The checks a person asked for, by requirement: one against its page, or one of
// its compliance. Several can go at a time, each on its own operation, and one
// that was already going as the page opened is followed as well.
//
// What is read once one has ended, and what is said of it, is each page's own:
// the requirement on one, its answer on the other.
//
// The page renders a FollowCheck.tsx for each of `running`, because a hook can
// follow one operation only (hooks/useOperation.ts). What it hears comes back
// through `heard`.

export interface CheckState {
  kind: CheckKind;
  // Null once it has ended, or was refused.
  now: CheckNow | null;
  end: CheckEnd | null;
  refusal: Refusal | null;
}

export interface RunningCheck {
  requirementId: string;
  operationId: string;
}

interface ChecksFacts<T> {
  tenderId: string;
  // Which kinds to look for as the page opens; one that turns true later is
  // looked for then. Each is asked once.
  look: Readonly<Record<CheckKind, boolean>>;
  // Reads what the check was of again and puts it on the page. Null when it
  // could not be read.
  readOne: (id: string) => Promise<T | null>;
  // What came of it. `one`: as it is after the check; null when the requirement
  // has gone or could not be read.
  ended: (operation: OperationResponse, one: T | null) => CheckEnd;
  // The requirement has gone: the list is read again.
  onGone: () => void;
  // What came of a check, or why it was not begun.
  onEnded: (id: string, words: string) => void;
  // What to say of a requirement that was set aside, where the page has no button
  // that brings it back.
  setAside?: Refusal;
}

export interface Checks {
  of: (id: string) => CheckState | null;
  running: readonly RunningCheck[];
  start: (id: string, kind: CheckKind) => Promise<Refusal | null>;
  heard: (id: string, operation: OperationResponse) => void;
  // Its result has been read: something else is done with it now.
  forget: (id: string) => void;
}

type Kept = CheckState & { operationId: string | null };

const nowOf = (operation: OperationResponse): CheckNow =>
  operation.status === "running" ? "running" : "queued";

// Those that were going before this page opened.
function useAlreadyGoing(
  tenderId: string,
  kind: CheckKind,
  wanted: boolean,
  heard: Checks["heard"],
) {
  useEffect(() => {
    if (!wanted) return;
    let here = true;
    listActiveOperations(tenderId, kind).then(
      (active) => {
        if (!here) return;
        for (const operation of active) {
          if (operation.target_id != null) heard(operation.target_id, operation);
        }
      },
      () => {
        // Nothing is lost: a press answers with the check that is going.
      },
    );
    return () => {
      here = false;
    };
  }, [tenderId, kind, wanted, heard]);
}

export function useChecks<T>({
  tenderId,
  look,
  readOne,
  ended,
  onGone,
  onEnded,
  setAside,
}: ChecksFacts<T>): Checks {
  const [checks, setChecks] = useState<ReadonlyMap<string, Kept>>(new Map());
  const set = useCallback((id: string, next: Kept | null) => {
    setChecks((before) => {
      const after = new Map(before);
      if (next === null) after.delete(id);
      else after.set(id, next);
      return after;
    });
  }, []);

  const told = useRef({ readOne, ended, onGone, onEnded, setAside });
  useEffect(() => {
    told.current = { readOne, ended, onGone, onEnded, setAside };
  });

  // One key for one try, kept while nobody knows whether it arrived: a second
  // press after a lost answer then makes no second check.
  const keys = useRef(new Map<string, string>());
  // Heard to its end already. The stream and the poll can both say so.
  const over = useRef(new Set<string>());

  const heard = useCallback(
    (id: string, operation: OperationResponse) => {
      if (operation.kind !== "requirement_check" && operation.kind !== "compliance_check") return;
      const { kind, operation_id: operationId } = operation;
      // Also a "running" that was answered before the end and came after it.
      if (over.current.has(operationId)) return;
      if (!isFinishedOperation(operation)) {
        set(id, { kind, now: nowOf(operation), end: null, refusal: null, operationId });
        return;
      }
      over.current.add(operationId);
      void (async () => {
        const isGone = operation.error_code === REQUIREMENT_GONE;
        // First, so that the row shows what changed beside what is said of it.
        const one = isGone ? null : await told.current.readOne(id);
        const end = told.current.ended(operation, one);
        set(id, { kind, now: null, end, refusal: null, operationId: null });
        told.current.onEnded(id, end.words);
        if (isGone) told.current.onGone();
      })();
    },
    [set],
  );

  const start = useCallback(
    async (id: string, kind: CheckKind): Promise<Refusal | null> => {
      const keyOf = `${kind} ${id}`;
      const key = keys.current.get(keyOf) ?? crypto.randomUUID();
      keys.current.set(keyOf, key);
      set(id, { kind, now: "queued", end: null, refusal: null, operationId: null });
      try {
        const ask = kind === "requirement_check" ? verifyRequirement : checkCompliance;
        const operation = await ask(id, key);
        keys.current.delete(keyOf);
        heard(id, operation);
        return null;
      } catch (err) {
        if (err instanceof ApiError) keys.current.delete(keyOf);
        const refusal = checkRefused(err, kind, told.current.setAside);
        set(id, { kind, now: null, end: null, refusal, operationId: null });
        return refusal;
      }
    },
    [set, heard],
  );

  useAlreadyGoing(tenderId, "requirement_check", look.requirement_check, heard);
  useAlreadyGoing(tenderId, "compliance_check", look.compliance_check, heard);

  return {
    of: useCallback((id: string) => checks.get(id) ?? null, [checks]),
    running: [...checks].flatMap(([requirementId, { now, operationId }]) =>
      now !== null && operationId !== null ? [{ requirementId, operationId }] : [],
    ),
    start,
    heard,
    forget: useCallback((id: string) => {
      // One that is still going keeps its place.
      setChecks((before) => {
        if ((before.get(id)?.now ?? null) !== null || !before.has(id)) return before;
        const after = new Map(before);
        after.delete(id);
        return after;
      });
    }, []),
  };
}

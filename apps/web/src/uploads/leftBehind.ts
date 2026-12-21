import { useSyncExternalStore } from "react";
import type { LeftBehind } from "./uploadStore";

// The files a session's end stopped, for the login page that comes next. The
// shell's uploads go with the shell, so this is all that stays of them: in this
// tab's memory, never in the browser's storage, and so gone on a reload. A new
// session's shell forgets it.

const NOTHING: LeftBehind = { notSent: [], maybe: [] };
let left: LeftBehind = NOTHING;
const listeners = new Set<() => void>();

function tell(next: LeftBehind): void {
  left = next;
  for (const listener of [...listeners]) listener();
}

export function keepLeftBehind(next: LeftBehind): void {
  if (next.notSent.length + next.maybe.length > 0) tell(next);
}

export function forgetLeftBehind(): void {
  if (left !== NOTHING) tell(NOTHING);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLeftBehind(): LeftBehind {
  return useSyncExternalStore(subscribe, () => left);
}

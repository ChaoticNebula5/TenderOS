// Plan item 66, PR 46 (decision 0141): step 11's proof that a pushed event
// reached an open tab.
//
// full-flow.spec.ts counted any tasks request the open tab started after the
// approval request was sent. PR 30's E2E run 1 showed why that is not proof:
// the tab's own after-connect refetch started 17 ms after the approval click
// and was taken for the push, while the approval's events were written later.
//
// Here the open tab records, in the order they happen, every stream it opens,
// every stream message it receives (with the event's own timestamp from the
// message), and every tasks fetch it starts (with the answer's status once
// it arrives). The push is proven by:
// - a message for an event written after the approval: its timestamp is
//   later than the gate's decided_at, both from the server's clock;
// - then a tasks fetch in the same tab, with no stream opened in between (a
//   reconnect refetches too, and would not be a push);
// - whose answer has arrived.

export type LiveTabEntry = {
  kind: "open" | "message" | "tasks";
  // A message's event timestamp (ISO 8601), when its data carried one.
  timestamp?: string;
  // A tasks fetch's answer status, once the answer has arrived.
  status?: number;
};

export type PushedRefetch = { messageIndex: number; fetchIndex: number; status: number };

// The first message-then-refetch pair that proves the push, or null while
// there is none yet (the caller polls).
export function findPushedRefetch(
  log: readonly LiveTabEntry[],
  decidedAtMs: number,
): PushedRefetch | null {
  for (let m = 0; m < log.length; m++) {
    const message = log[m];
    if (message.kind !== "message" || message.timestamp === undefined) continue;
    if (!(Date.parse(message.timestamp) > decidedAtMs)) continue;
    for (let f = m + 1; f < log.length; f++) {
      const next = log[f];
      if (next.kind === "open") break;
      if (next.kind !== "tasks") continue;
      if (next.status === undefined) return null;
      return { messageIndex: m, fetchIndex: f, status: next.status };
    }
  }
  return null;
}

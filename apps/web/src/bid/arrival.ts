// What another page asks of the Bid page as it opens it: put focus on the
// large line, and say one thing. Edit details opens the Bid page this way
// after a save ("Saved."), and after the bid is withdrawn or marked submitted
// (then the large line itself is said, once it is known).
//
// A save that undoes the final check says so, and that stays on the page too
// (`notice`), with the way to the check: it could be run only once the change
// was saved.
//
// It travels in the address's own state, so a plain visit has none. The Bid
// page takes it once and clears it, so a reload does not say it again.

export interface Arrival {
  // Null: say the large line.
  say: string | null;
  // What was said is also shown, with the link to the final check.
  notice: boolean;
}

export const arriving = (say: string | null, notice = false) => ({
  bidArrival: { say, notice } satisfies Arrival,
});

export function arrivalOf(state: unknown): Arrival | null {
  const given = (state as { bidArrival?: { say?: unknown; notice?: unknown } } | null)?.bidArrival;
  if (given === undefined || given === null) return null;
  return {
    say: typeof given.say === "string" ? given.say : null,
    notice: given.notice === true,
  };
}

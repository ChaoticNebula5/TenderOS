// Two ways TenderOS itself ends a run, in one place: the Bid page says them
// under "The run stopped while ..." and the bid's history says them on the
// entry, so the two cannot come to say different things.
//
// No full stop: the Bid page puts the day or the time after them. Neither has
// a subject to blame: "TenderOS stopped the run" would say it chose to.

export const RUN_ENDING = {
  timed_out: "It ran past its time limit",
  worker_lost: "The machine running it was lost",
} as const;

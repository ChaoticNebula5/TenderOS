// The next id in a queue after `from`, going round to the start after the last.
// `from` itself is never the answer. Null when none is accepted.
//
// A screen asks it for the next open item after a decision; the queue asks it
// which row takes the place of one that has gone.
export function nextAfter(
  ids: readonly string[],
  from: string,
  accepts: (id: string) => boolean,
): string | null {
  const at = ids.indexOf(from);
  const round = [...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0))];
  return round.find(accepts) ?? null;
}

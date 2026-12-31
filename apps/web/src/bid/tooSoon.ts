// The second press of a double click must not answer something that appeared
// between the two: a warning the save stopped for, or a question asked again.
// A press this soon after it appeared was meant for what was there before. It
// must not take the focus from it either, which a mouse does as it goes down:
// the caller stops that press too (preventDefault on mousedown).

export const TOO_SOON_MS = 500;

// `appearedAt` is performance.now() as it appeared, or null when nothing did.
export const tooSoon = (appearedAt: number | null): boolean =>
  appearedAt !== null && performance.now() - appearedAt < TOO_SOON_MS;

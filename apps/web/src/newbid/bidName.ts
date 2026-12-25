// The api's rule for a bid's name and its client's (core/bid_name.py in the
// backend), so New bid says what is wrong before anything is sent: up to 300
// characters, no tab, line break or other control character. Given trimmed. The
// words are in newBidWords.ts. bidName.test.ts holds the limit to the api's.

export const MAX_BID_NAME_LENGTH = 300;

// Control characters, and the two separators that break a line as one does.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export type NameProblem = "missing" | "too-long" | "control";

// What is wrong with a name that is there, or null. The api counts code points:
// a string's own length counts an emoji twice.
export function clientProblem(name: string): Exclude<NameProblem, "missing"> | null {
  if ([...name].length > MAX_BID_NAME_LENGTH) return "too-long";
  return CONTROL.test(name) ? "control" : null;
}

// The bid's own: the same, and it has to be there.
export const nameProblem = (name: string): NameProblem | null =>
  name === "" ? "missing" : clientProblem(name);

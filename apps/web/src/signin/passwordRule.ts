// The api's rule for a new password (core/password_rule.py in the backend), so
// a person is told before it is sent: 15 to 128 characters, nothing trimmed
// and nothing else asked for. Only for a new account: signing in checks no
// length.

const LEAST = 15;
const MOST = 128;

// The api counts code points, and a string's own length counts an emoji twice.
const lengthOf = (password: string) => [...password].length;

const characters = (count: number) => (count === 1 ? "character" : "characters");

/** What is wrong with it, or null. */
export function checkNewPassword(password: string): string | null {
  const length = lengthOf(password);
  if (length === 0) return "Choose a password.";
  if (length < LEAST) return `Use at least ${LEAST} characters. This is ${length}.`;
  if (length > MOST) return `Use at most ${MOST} characters. This is ${length}.`;
  return null;
}

/** The line under the field, which counts as the person types. */
export function newPasswordHelp(password: string): string {
  const length = lengthOf(password);
  if (length === 0) return `At least ${LEAST} characters. A short sentence is easiest to remember.`;
  if (length < LEAST) return `${LEAST - length} more ${characters(LEAST - length)}.`;
  if (length > MOST) return `${length - MOST} ${characters(length - MOST)} too many.`;
  return "Long enough.";
}

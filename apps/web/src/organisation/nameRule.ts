// The api's rule for a display name and for an organisation's name at sign-up
// (core/display_name.py and core/organization_name.py in the backend), so a
// person is told what is wrong before it is sent: trimmed, 1 to 80 characters,
// no tab, line break or other control character. `blank` is what an empty one
// is answered with.

const MOST = 80;
// Control characters, and the two separators that break a line as one does.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const letters = new Intl.Segmenter("en", { granularity: "grapheme" });

// The api counts code points. A string's own length counts an emoji twice, and
// the eye counts a whole family, seven code points, as one.
const lengthOf = (name: string) => [...name].length;

export function checkName(
  raw: string,
  blank = "Enter your name.",
): { name: string; error: null } | { error: string } {
  const name = raw.trim();
  if (name === "") return { error: blank };
  const length = lengthOf(name);
  if (length > MOST) {
    const error = `Use at most ${MOST} characters. This is ${length}.`;
    const seen = [...letters.segment(name)].length;
    return {
      error: seen > MOST ? error : `${error} Some letters and emoji count as more than one.`,
    };
  }
  if (CONTROL.test(name)) return { error: "Take out the tab or line break." };
  return { name, error: null };
}

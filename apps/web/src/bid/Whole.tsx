// Words with "sign-off" kept on one line of a phone: a browser may break a word
// after its hyphen. The text stays as it was written. For the places of the Bid
// page where the word can meet a line's end: the large line, the sentence, the
// panel's rows, the heading of "Start with this one" and the steps' words.
//
// Words that are split are all in spans, the pieces beside "sign-off" too: axe
// judges an element's own text in one go, and two pieces with different things
// under them leave it unable to tell their contrast.
export function Whole({ words }: { words: string }) {
  const parts = words.split(/(sign-off)/);
  if (parts.length === 1) return words;
  return parts.map((part, at) => (
    <span key={at} className={part === "sign-off" ? "bid-now__whole" : undefined}>
      {part}
    </span>
  ));
}

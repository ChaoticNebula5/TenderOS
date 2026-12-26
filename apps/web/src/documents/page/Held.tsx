import { Fragment } from "react";
import type { Held as HeldWords } from "./fileWords";
import "./Held.css";

// Words of which some never break inside: a person's name and a time, in a
// file's row and in the line of an older version. Each of those goes to the
// next line as one piece. A name wider than the whole line still breaks, at its
// own spaces, so a long one cannot push the page sideways.
export function Held({ words }: { words: HeldWords }) {
  return words.map((part, at) =>
    typeof part === "string" ? (
      <Fragment key={at}>{part}</Fragment>
    ) : (
      <span key={at} className="held-word">
        {part.whole}
      </span>
    ),
  );
}

import type { Rich } from "../bid/wordParts";
import { Whole } from "../bid/Whole";

// A sentence with bold runs, as the word files write it. The title's lead, a
// row's sentence and what a save will do are all one of these.
export function RichWords({ words }: { words: Rich }) {
  return words.map((part, at) =>
    typeof part === "string" ? (
      part !== "" && <Whole key={at} words={part} />
    ) : (
      <b key={at}>
        <Whole words={part.b} />
      </b>
    ),
  );
}

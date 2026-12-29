import { Fragment } from "react";
import type { Run } from "./find";

// A requirement's words, with an amber line under the ones a search found
// (find.ts says which). Its text is the same with the marks and without, so a
// screen reader's name for the row does not change as a person types.

export function FoundWords({ words, found }: { words: string; found: readonly Run[] }) {
  if (found.length === 0) return words;
  return (
    <>
      {found.map(({ start, end }, at) => (
        <Fragment key={start}>
          {words.slice(at === 0 ? 0 : found[at - 1].end, start)}
          <mark className="requirement__found">{words.slice(start, end)}</mark>
        </Fragment>
      ))}
      {words.slice(found[found.length - 1].end)}
    </>
  );
}

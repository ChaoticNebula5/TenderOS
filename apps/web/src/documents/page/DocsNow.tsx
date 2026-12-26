import type { ReactNode, RefObject } from "react";
import { Link } from "react-router-dom";
import { Whole } from "../../bid/Whole";
import { Button } from "../../components/ui/Button";
import { buttonClassName } from "../../components/ui/buttonClassName";
import { OpenFile } from "./OpenFile";
import { titleButtonId } from "./rowIds";
import type { Sentence, TitleButton, TitleWords } from "./titleWords";
import "./DocsNow.css";

// The Documents page's title, the sentence under it and their buttons. The
// title is the page's <h1> and speaks to the person; the words that need them
// are in the band (DESIGN.md, Emphasis). titleWords.ts wrote every word, and
// the page does what a button asks: this only lays them out.
//
// A question one of these buttons asks opens under them, not in the file's
// row, which may be far down the page.

interface DocsNowProps {
  words: TitleWords;
  title: RefObject<HTMLHeadingElement | null>;
  onPress: (button: TitleButton) => void;
  // The button being worked on.
  busy: TitleButton["kind"] | null;
  // The question a button here opened.
  question: ReactNode;
  // Why the last press did nothing.
  trouble: ReactNode;
}

const BUSY: Partial<Record<TitleButton["kind"], string>> = {
  read_again: "Reading it again",
  check_again: "Checking",
};

export function DocsNow({ words, title, onPress, busy, question, trouble }: DocsNowProps) {
  const { line, sentence, buttons } = words;
  return (
    <div className="docs-now">
      <h1 ref={title} tabIndex={-1} className="docs-now__line">
        <Whole words={line.before} />
        {line.marked !== null && (
          <mark className="docs-now__marked">
            <Whole words={line.marked} />
          </mark>
        )}
        <Whole words={line.after} />
      </h1>
      <p className="docs-now__sentence">{parts(sentence)}</p>
      {buttons.length > 0 && (
        <div className="docs-now__buttons">
          {buttons.map((button) => {
            const variant = button.primary ? "primary" : "secondary";
            switch (button.kind) {
              case "link":
                return (
                  <Link key={button.words} to={button.to} className={buttonClassName(variant)}>
                    {button.words}
                  </Link>
                );
              case "open":
                return (
                  <OpenFile
                    key={button.words}
                    documentId={button.doc.id}
                    filename={button.doc.filename}
                    className={buttonClassName(variant)}
                  >
                    {button.words}
                  </OpenFile>
                );
              default:
                return (
                  <Button
                    key={button.words}
                    id={titleButtonId(button.kind)}
                    variant={variant}
                    busy={busy === button.kind}
                    busyLabel={BUSY[button.kind]}
                    onClick={() => onPress(button)}
                  >
                    {button.words}
                  </Button>
                );
            }
          })}
        </div>
      )}
      {trouble}
      {question !== null && <div className="docs-now__question">{question}</div>}
    </div>
  );
}

const parts = (sentence: Sentence) =>
  sentence.map((part, at) => {
    if (typeof part === "string") return part === "" ? null : <Whole key={at} words={part} />;
    if ("b" in part) return <b key={at}>{part.b}</b>;
    // Where there is nothing to drag a file from, the stylesheet shows "add".
    return (
      <span key={at}>
        <span className="docs-now__by-pointer">{part.drop}</span>
        <span className="docs-now__by-touch">{part.add}</span>
      </span>
    );
  });

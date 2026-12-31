import type { RefObject } from "react";
import { Link } from "react-router-dom";
import type { GateResponse } from "../api/client";
import { Whole } from "../bid/Whole";
import type { LargeLine, Rich } from "../bid/wordParts";
import { buttonClassName } from "../components/ui/buttonClassName";
import { OutcomeFacts } from "../components/ui/OutcomeFacts";
import { GateOutcome } from "../gates/GateOutcome";
import { RichWords } from "./RichWords";
import "./ReqsNow.css";

// The title of a page with a list of requirements, the sentence under it and its
// button. The title is the page's <h1> and speaks to the person; the words that
// need them are in the band (DESIGN.md, Emphasis). Each page writes its own
// words (requirements/titleWords.ts, compliance/titleWords.ts).
//
// After the review the page stays, so what came of it stands here and not in
// the page's place: who decided, a decision of this person's that did not
// count, a note that was not sent.

export interface TitleButton {
  words: string;
  to: string;
  primary: boolean;
}

export interface TitleWords {
  line: LargeLine;
  lead: Rich;
  // The review was opened again: who sent it back, and their note.
  before: { words: string; note: string | null } | null;
  // The sign-off's note, which TenderOS goes by now. A note of the review's own
  // is with the rest of what became of it (gates/GateOutcome.tsx).
  note: { label: string | null; text: string } | null;
  // The lead says who decided and when, so nothing else does.
  saysWho: boolean;
  button: TitleButton | null;
}

interface ReqsNowProps {
  words: TitleWords;
  title: RefObject<HTMLHeadingElement | null>;
  // This review, once it is decided and while what came of it is still so.
  decided: GateResponse | null;
}

export function ReqsNow({ words, title, decided }: ReqsNowProps) {
  const { line, lead, before, note, saysWho, button } = words;
  const says = (
    <p className="reqs-now__lead">
      <RichWords words={lead} />
    </p>
  );
  return (
    <div className="reqs-now">
      <h1 ref={title} tabIndex={-1} className="reqs-now__line">
        <Whole words={line.before} />
        {line.marked !== null && (
          <mark className="reqs-now__marked">
            <Whole words={line.marked} />
          </mark>
        )}
        <Whole words={line.after} />
      </h1>
      {before !== null && (
        <div className="reqs-now__before">
          <p>
            <Whole words={before.words} />
          </p>
          {before.note !== null && <p className="outcome__note">{before.note}</p>}
        </div>
      )}
      {decided !== null ? (
        <GateOutcome key={decided.gate_id} gate={decided} hideBy={saysWho}>
          {says}
        </GateOutcome>
      ) : (
        <OutcomeFacts words={{ by: null, note }}>{says}</OutcomeFacts>
      )}
      {button !== null && (
        <Link to={button.to} className={buttonClassName(button.primary ? "primary" : "secondary")}>
          {button.words}
        </Link>
      )}
    </div>
  );
}

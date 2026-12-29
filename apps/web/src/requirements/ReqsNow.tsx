import type { RefObject } from "react";
import { Link } from "react-router-dom";
import type { GateResponse } from "../api/client";
import { Whole } from "../bid/Whole";
import { buttonClassName } from "../components/ui/buttonClassName";
import { OutcomeFacts } from "../components/ui/OutcomeFacts";
import { GateOutcome } from "../gates/GateOutcome";
import { RichWords } from "./RichWords";
import type { TitleWords } from "./titleWords";
import "./ReqsNow.css";

// The Requirements page's title, the sentence under it and its button. The
// title is the page's <h1> and speaks to the person; the words that need them
// are in the band (DESIGN.md, Emphasis). titleWords.ts wrote every word.
//
// After the review the page stays, so what came of it stands here and not in
// the page's place: who decided, a decision of this person's that did not
// count, a note that was not sent.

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

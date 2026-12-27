import { useId } from "react";
import { Button } from "../../components/ui/Button";
import { holdsPrices } from "./itemWords";
import { Question } from "./Question";
import "./PriceQuestion.css";

// "Does Rates.xlsx hold our prices?", asked before an Excel file is sent. The
// answer decides who can open it, so each answer says that, and a person who
// will not be able to open it reads so under Yes, before the press.
//
// It is asked for a file added in "Which file is it?" (ItemQuestion.tsx), for
// one that takes the place of a file of ours, and for one put in the place of
// a file the client sent (routes/Documents.tsx). What each answer does is the
// caller's. A press is the answer: there is nothing to choose first.

interface PriceQuestionProps {
  // The file's name.
  filename: string;
  // The id of what the question is about, as in Question.tsx.
  about?: string;
  yes: string;
  no: string;
  // The way out, which has the focus: nothing is sent.
  leave: string;
  // This person may open prices.
  opensPrices: boolean;
  onYes: () => void;
  onNo: () => void;
  onLeave: () => void;
}

export function PriceQuestion({
  filename,
  about,
  yes,
  no,
  leave,
  opensPrices,
  onYes,
  onNo,
  onLeave,
}: PriceQuestionProps) {
  const id = useId();
  return (
    <Question
      about={about}
      title={holdsPrices.question(filename)}
      busy={false}
      onLeave={onLeave}
      buttons={
        <Button data-first="" variant="text" onClick={onLeave}>
          {leave}
        </Button>
      }
    >
      <div className="price-question">
        <Button
          className="price-question__answer"
          aria-describedby={opensPrices ? undefined : `${id}-cannot`}
          onClick={onYes}
        >
          {yes}
        </Button>
        {!opensPrices && (
          <p id={`${id}-cannot`} className="price-question__cannot">
            {holdsPrices.cannotOpen}
          </p>
        )}
        <Button className="price-question__answer" onClick={onNo}>
          {no}
        </Button>
      </div>
    </Question>
  );
}

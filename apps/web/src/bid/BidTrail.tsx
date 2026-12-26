import { Link } from "react-router-dom";
import { Button } from "../components/ui/Button";
import { CHECK_AGAIN, REVIEWS_FAILED, TRAIL_TITLE } from "./bidWords";
import type { StepState, TrailGroup, TrailStep } from "./trail";
import { Whole } from "./Whole";

// The bid, start to finish: eight steps in three groups, drawn from what
// trail.ts worked out. Each step is a dot, its name and one line of words.
//
// - "Done: ", "Now: " or "Later: " comes before the name for a screen reader
//   ("Not done: " on a closed bid, where nothing comes later), and the step
//   that is now has aria-current. The dot only repeats that: the current
//   step's amber is under the contrast a graphic needs on the light ground, so
//   it is never the only sign.
// - A name is a link once the step's page has something to show (trail.ts
//   says when); otherwise plain text.
// - The line joining the dots is ink as far as the bid has got.
//
// Named BidTrail, not Trail: beside trail.ts, a file that differs only by a
// capital would be the same import on Windows and another one on Linux.

const SAID: Readonly<Record<StepState, string>> = {
  done: "Done: ",
  now: "Now: ",
  later: "Later: ",
};

interface BidTrailProps {
  groups: readonly TrailGroup[];
  closed: boolean;
  // The reviews could not be read: the steps say what the bid alone tells.
  reviewsFailed: boolean;
  onCheckAgain: () => void;
}

export function BidTrail({ groups, closed, reviewsFailed, onCheckAgain }: BidTrailProps) {
  const steps = groups.flatMap((group) => group.steps);
  return (
    <section className="bid-trail" aria-labelledby="bid-trail-title">
      <h2 id="bid-trail-title" className="bid-trail__title">
        {TRAIL_TITLE}
      </h2>
      {groups.map((group) => (
        <div key={group.title} className="bid-trail__group">
          <h3
            className={
              group.reached
                ? "bid-trail__group-title"
                : "bid-trail__group-title bid-trail__group-title--later"
            }
          >
            {group.title}
          </h3>
          <ol className="bid-trail__steps">
            {group.steps.map((step) => {
              const at = steps.indexOf(step);
              return (
                <Step
                  key={step.key}
                  step={step}
                  said={closed && step.state === "later" ? "Not done: " : SAID[step.state]}
                  first={at === 0}
                  last={at === steps.length - 1}
                  afterDone={at > 0 && steps[at - 1].state === "done"}
                />
              );
            })}
          </ol>
        </div>
      ))}
      {reviewsFailed && (
        <p className="bid-trail__trouble">
          <span>{REVIEWS_FAILED}</span>
          <Button variant="text" onClick={onCheckAgain}>
            {CHECK_AGAIN}
          </Button>
        </p>
      )}
    </section>
  );
}

interface StepProps {
  step: TrailStep;
  said: string;
  first: boolean;
  last: boolean;
  afterDone: boolean;
}

function Step({ step, said, first, last, afterDone }: StepProps) {
  const classes = [
    "bid-trail__step",
    `bid-trail__step--${step.state}`,
    first ? "bid-trail__step--first" : "",
    last ? "bid-trail__step--last" : "",
    afterDone ? "bid-trail__step--after-done" : "",
  ];
  const dot =
    step.state === "now" && step.alarm
      ? "bid-trail__dot bid-trail__dot--alarm"
      : `bid-trail__dot bid-trail__dot--${step.state}`;
  return (
    <li
      className={classes.filter(Boolean).join(" ")}
      aria-current={step.state === "now" ? "step" : undefined}
    >
      <span className={dot} aria-hidden="true">
        {step.state === "done" && (
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M2.2 6.4 4.8 9l5-5.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
      <span className="bid-trail__said">
        <span className="visually-hidden">{said}</span>
        {step.to === null ? (
          <span className="bid-trail__name">{step.name}</span>
        ) : (
          <Link className="bid-trail__name" to={step.to}>
            {step.name}
          </Link>
        )}
        <span className="bid-trail__words">
          <Whole words={step.words} />
        </span>
      </span>
    </li>
  );
}

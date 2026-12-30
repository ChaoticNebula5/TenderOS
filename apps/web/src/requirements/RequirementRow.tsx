import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Rich } from "../bid/wordParts";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { Pill } from "../components/ui/Pill";
import type { ArrowRows } from "../components/ui/useArrowRows";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import { Trouble } from "../documents/page/Question";
import type { Run } from "./find";
import { FoundWords } from "./FoundWords";
import { RichWords } from "./RichWords";
import { actId, rowId } from "./rowIds";
import type { RowAct, RowButton, RowMeta, RowState } from "./rowWords";

// One requirement: a button with its words, where it is from and how it
// stands, and under it, while it is open, what can be done with it. It draws
// what rowWords.ts and the page say, and decides nothing.

interface RequirementRowProps {
  id: string;
  words: string;
  // The words a search found in them.
  found?: readonly Run[];
  meta: RowMeta;
  state: RowState;
  // Set aside: its words are struck through.
  isAside: boolean;
  // It needs a look.
  strong: boolean;
  // Something was typed here and is not saved.
  unsaved: boolean;
  open: boolean;
  onPress: () => void;
  keys: ReturnType<ArrowRows["propsOf"]>;
  // While it is open: it may have opened by itself just now.
  still?: HeldStillHandlers;
  // RowOpen, while it is open.
  children: ReactNode;
}

const NOTHING_FOUND: readonly Run[] = [];

export function RequirementRow({
  id,
  words,
  found = NOTHING_FOUND,
  meta,
  state,
  isAside,
  strong,
  unsaved,
  open,
  onPress,
  keys,
  still,
  children,
}: RequirementRowProps) {
  const looks = [
    "requirement",
    open && "requirement--open",
    strong && "requirement--strong",
    isAside && "requirement--aside",
  ];
  const stateLooks = [
    "requirement__state",
    state.light && "requirement__state--light",
    // On a narrow window it stands in the line under the words, or the first line
    // of the open row says the same with the day.
    ((meta.narrow !== null && !unsaved) || (open && state.did)) && "requirement__state--wide",
  ];
  return (
    <li className={looks.filter(Boolean).join(" ")} {...still}>
      <button
        {...keys}
        data-arrow-row=""
        id={rowId(id)}
        type="button"
        className="requirement__row"
        aria-expanded={open}
        aria-controls={open ? `${rowId(id)}-open` : undefined}
        onClick={onPress}
      >
        <span className="requirement__words">
          <span className="requirement__text">
            <FoundWords words={words} found={found} />
          </span>
          <span className="requirement__meta">
            {meta.words}
            {meta.narrow !== null && <span className="requirement__narrow"> · {meta.narrow}</span>}
          </span>
        </span>
        <span className={stateLooks.filter(Boolean).join(" ")}>
          {unsaved ? (
            <Pill tone="slate">Not saved</Pill>
          ) : state.tone === null ? (
            state.words
          ) : (
            <Pill tone={state.tone} working={state.working}>
              {state.words}
            </Pill>
          )}
        </span>
      </button>
      {open && (
        <div id={`${rowId(id)}-open`} className="requirement__open">
          {children}
        </div>
      )}
    </li>
  );
}

export interface RowTrouble {
  words: string;
  // What to know about it, after it.
  more?: string;
  // The Compliance page is where it is put right.
  toCompliance?: true;
  // The bid's page has what it names.
  toBid?: true;
  // Given when nobody can say whether it was saved.
  onCheckAgain?: () => void;
  checking?: boolean;
}

interface RowOpenProps {
  id: string;
  bidId: string;
  // How it stands, and why it needs a look.
  says: Rich | null;
  // The page it came from, on a narrow window.
  paper: ReactNode;
  // It has no compliance answer, or is being checked for one.
  noAnswer: Rich | null;
  // What the row's first button would do beyond the row.
  follows: Rich | null;
  // What came of a check.
  result: { words: string; failed: boolean; toCompliance: boolean } | null;
  // What this person typed and cannot save now.
  unsent: string | null;
  buttons: readonly RowButton[];
  // The one being sent.
  busy: RowAct | null;
  // Another row's change is being sent.
  held: boolean;
  onAct: (act: RowAct) => void;
  trouble: RowTrouble | null;
  // In the place of the buttons.
  form: ReactNode;
}

const BUSY: Readonly<Record<RowAct, string>> = {
  correct: "Opening...",
  change: "Opening...",
  split: "Opening...",
  join: "Opening...",
  confirm: "Saving...",
  optional: "Saving...",
  aside: "Setting aside...",
  restore: "Bringing it back...",
  check: "Asking...",
  compliance: "Asking...",
};

export function RowOpen({
  id,
  bidId,
  says,
  paper,
  noAnswer,
  follows,
  result,
  unsent,
  buttons,
  busy,
  held,
  onAct,
  trouble,
  form,
}: RowOpenProps) {
  const act = (which: RowAct) => ({
    id: actId(id, which),
    busy: busy === which,
    busyLabel: BUSY[which],
    disabled: held || (busy !== null && busy !== which),
    onClick: () => onAct(which),
  });
  return (
    <>
      {says !== null && (
        <p className="requirement__says">
          <RichWords words={says} />
        </p>
      )}
      {result !== null &&
        (result.failed ? (
          <Notice variant="failed">{result.words}</Notice>
        ) : (
          <p className="requirement__says">
            {result.words}
            {result.toCompliance && (
              <>
                {" "}
                <Link to={`/tenders/${bidId}/compliance`}>Go to compliance</Link>
              </>
            )}
          </p>
        ))}
      {paper}
      {noAnswer !== null && (
        <p className="requirement__says">
          <RichWords words={noAnswer} />
        </p>
      )}
      {unsent !== null && (
        <p className="requirement__unsent">
          <b>What you wrote is not saved:</b> {unsent}
        </p>
      )}
      {form ??
        (buttons.length > 0 && (
          <>
            {follows !== null && (
              <p className="requirement__says">
                <RichWords words={follows} />
              </p>
            )}
            <div className="requirement__buttons">
              {buttons.map(({ act: which, words, look }) => (
                <Button key={which} variant={look} {...act(which)}>
                  {words}
                </Button>
              ))}
            </div>
          </>
        ))}
      {form === null && trouble !== null && <RowSays trouble={trouble} bidId={bidId} />}
    </>
  );
}

// Why the last press did not go through: under the buttons, or in the form.
export function RowSays({ trouble, bidId }: { trouble: RowTrouble; bidId: string }) {
  return (
    <div className="requirement__trouble">
      <Trouble>
        {trouble.words}
        {trouble.more !== undefined && <span className="requirement__more"> {trouble.more}</span>}
      </Trouble>
      {trouble.toBid && <Link to={`/tenders/${bidId}`}>Go to the bid</Link>}
      {trouble.toCompliance && <Link to={`/tenders/${bidId}/compliance`}>Go to compliance</Link>}
      {trouble.onCheckAgain && (
        <Button
          variant="text"
          busy={trouble.checking}
          busyLabel="Checking..."
          onClick={trouble.onCheckAgain}
        >
          Check again
        </Button>
      )}
    </div>
  );
}

import { useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { ComplianceTraceResponse, EvidenceTraceResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { Citation } from "../components/ui/Citation";
import { SheetHead } from "../components/ui/PaperFigure";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { useOpenDocument } from "../documents/useOpenDocument";
import type { DateView } from "../format/date";
import type { AnswerRow } from "./answers";
import type { Reader } from "./answerWords";
import { LONGEST_EXCERPT, haveParts, haveWhere, proofWords } from "./proofWords";
import type { NoProof } from "./proofWords";
import { startOf } from "./shortSay";

// The sheet "You have": what the company can show for a requirement, as its own
// documents say it. It lies over the lower edge of "They ask" (Sheets.tsx).
//
// With no proof there is no sheet: a dashed place with nothing in it, so that a
// gap is seen before anything is read. A text that this person may not read is
// not a gap, and has its sheet with who can read it.
//
// No line of it is in the band. Measured on 65 pairs, no way to find the line
// marked enough of them, and two of three marked a wrong one.

interface HaveSheetProps {
  row: AnswerRow;
  // Null while it is read.
  trace: ComplianceTraceResponse | null;
  failed: boolean;
  onAgain: () => Promise<unknown>;
  // What stands where there is none (proofWords.ts, noProof).
  none: NoProof;
  // "Check it again" on the empty sheet, where that is what comes next.
  check: ReactNode;
  reader: Reader;
}

const TITLE = "You have";

export function HaveSheet({ row, trace, failed, onAgain, none, check, reader }: HaveSheetProps) {
  const id = useId();
  const parts = useMemo(
    () => (trace === null ? null : haveParts(trace, row, reader)),
    [trace, row, reader],
  );

  // One that was never checked has nothing to read.
  if (row.entry === null || parts?.length === 0) {
    return (
      <div role="group" aria-labelledby={id} className="have-none">
        <h3 id={id}>{none.title}</h3>
        <p>{none.says}</p>
        {check}
      </div>
    );
  }
  if (parts === null) {
    return (
      <div
        role="group"
        aria-labelledby={id}
        aria-busy={!failed}
        className="paper have-sheet have-sheet--wait"
      >
        <SheetHead id={id} title={TITLE} where={null} />
        {failed ? <NotRead onAgain={onAgain} /> : <SkeletonLines lines={4} />}
      </div>
    );
  }
  const isOneProof = parts.length === 1 && parts[0].proofs.length === 1;
  return (
    <div role="group" aria-labelledby={id} className="paper have-sheet">
      <SheetHead id={id} title={TITLE} where={haveWhere(parts)} />
      {parts.map(({ title, proofs }) => (
        <div key={title ?? ""} className="have-sheet__part">
          {title !== null && <h4 className="have-sheet__whose">{title}</h4>}
          {proofs.map((proof) => (
            <OneProof
              key={proof.evidence_link_id}
              proof={proof}
              alone={isOneProof}
              view={reader.view}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function NotRead({ onAgain }: { onAgain: HaveSheetProps["onAgain"] }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <p className="paper__problem" role="alert">
        The proof could not be read.
      </p>
      <Button
        className="paper-wait__again"
        busy={asking}
        busyLabel="Reading..."
        onClick={async () => {
          setAsking(true);
          await onAgain();
          setAsking(false);
        }}
      >
        Try again
      </Button>
    </>
  );
}

function OneProof({
  proof,
  alone,
  view,
}: {
  proof: EvidenceTraceResponse;
  alone: boolean;
  view: DateView | undefined;
}) {
  const words = useMemo(() => proofWords(proof, { alone, view }), [proof, alone, view]);
  const opener = useOpenDocument(words.canOpen ? words.place : null);
  const [isWhole, setIsWhole] = useState(false);
  const { first, text, instead, hidden, title, file, facts } = words;
  const start = text === null ? null : startOf(text, LONGEST_EXCERPT);
  return (
    <div className="proof">
      {first !== null && (
        <p className={first.counts ? "proof__since" : "proof__not"}>{first.words}</p>
      )}
      {instead !== null && <p className="paper__note">{instead}</p>}
      {text !== null && <blockquote className="proof__quote">{isWhole ? text : start}</blockquote>}
      {start !== text && (
        <Button
          variant="text"
          className="proof__more"
          aria-expanded={isWhole}
          onClick={() => setIsWhole(!isWhole)}
        >
          {isWhole ? "Show less" : "Show all of it"}
        </Button>
      )}
      {hidden !== null && <p className="paper__note">{hidden}</p>}
      <Citation
        place={words.place}
        opener={words.canOpen ? opener : null}
        // It is said over the words.
        saysChanged={false}
        file={
          <>
            {title !== null && <b>{title}</b>}
            {file !== null && <span>{file}</span>}
            {facts.map((fact) => (
              <span key={fact}>{fact}</span>
            ))}
          </>
        }
      />
    </div>
  );
}

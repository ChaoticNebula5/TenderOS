import { useLayoutEffect } from "react";
import { Link } from "react-router-dom";
import type {
  BidOpenGate,
  GateResponse,
  GateType,
  RolePermissionsResponse,
  SourceCitation,
} from "../api/client";
import { whoCan } from "../compliance/closedAnswerWords";
import { Button } from "../components/ui/Button";
import { PaperFigure } from "../components/ui/PaperFigure";
import { Pill } from "../components/ui/Pill";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { useOpenDocument } from "../documents/useOpenDocument";
import { CHECK_AGAIN, PART_FAILED } from "./bidWords";
import type { SignOffNow } from "./signOffNow";
import { useStartWithThisOne } from "./useStartWithThisOne";
import { Whole } from "./Whole";

// The panel beside a review that is this person's: the one item to look at
// first, with the tender's own sentence on a paper figure where the review is
// about requirements. useStartWithThisOne.ts decides the item and makes the
// reads; this draws it, and says so when a read fails.

interface StartWithThisOneProps {
  bidId: string;
  gateType: GateType;
  gates: readonly GateResponse[] | null;
  open: BidOpenGate | null;
  // The review's live counts as text: the panel reads again when they change.
  counts: string;
  // What the page knows of an open sign-off; null at any other review.
  signOff: SignOffNow | null;
  // The api's role table; null when it is not to hand.
  roles: readonly RolePermissionsResponse[] | null;
  // This panel reads for itself and redraws without the page. "Check again"
  // goes as it does, so the page is told, and finds focus a place.
  onRedrawn: () => void;
}

export function StartWithThisOne({
  bidId,
  gateType,
  gates,
  open,
  counts,
  signOff,
  roles,
  onRedrawn,
}: StartWithThisOneProps) {
  const { start, citation, failed, readAgain } = useStartWithThisOne(
    bidId,
    gateType,
    gates,
    open,
    counts,
    signOff,
  );
  // With no list of values: after every commit of the panel.
  useLayoutEffect(onRedrawn);

  if (failed) {
    return (
      <p className="bid-panel__note">
        {PART_FAILED}{" "}
        <Button variant="text" onClick={readAgain}>
          {CHECK_AGAIN}
        </Button>
      </p>
    );
  }
  if (start === null) {
    return (
      <div aria-busy="true">
        <SkeletonLines lines={4} />
      </div>
    );
  }

  switch (start.kind) {
    case "clear":
      return <p className="bid-panel__note">{start.words}</p>;
    case "counts":
      return (
        <>
          <h3>
            <Whole words={start.heading} />
          </h3>
          <dl className="bid-panel__rows">
            {start.rows.map((row) => (
              <div key={row.label} className="bid-panel__row">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        </>
      );
    case "blocker":
      return (
        <>
          <h3>
            <Whole words={start.heading} />
          </h3>
          <p className="bid-start__finding">{start.words}</p>
          {start.more !== null && (
            <p className="bid-panel__note">
              <Link to={`/tenders/${bidId}/readiness`}>{start.more}</Link>
            </p>
          )}
        </>
      );
    case "finding":
      return (
        <>
          <h3>
            <Whole words={start.heading} />
          </h3>
          <p className="bid-start__answer">
            {start.pill !== null && <Pill tone={start.pill.tone}>{start.pill.label}</Pill>}
            <span className="bid-start__finding">{start.words}</span>
          </p>
        </>
      );
    case "requirement":
      return (
        <>
          <h3>
            <Whole words={start.heading} />
          </h3>
          {citation !== null && <Sentence citation={citation} />}
          <p className="bid-start__answer">
            {start.pill !== null && <Pill tone={start.pill.tone}>{start.pill.label}</Pill>}
            <span>
              {start.words}
              {start.colleague !== undefined && whoCan(roles, start.colleague)}
            </span>
          </p>
        </>
      );
  }
}

// The tender's sentence, with its file and page. When this role may not read
// it, the figure says who can, and still names the file and the page.
function Sentence({ citation }: { citation: SourceCitation }) {
  const opener = useOpenDocument(citation);
  return (
    <PaperFigure
      place={citation}
      text={citation.text}
      withheldTo={citation.text_restricted_to}
      contactHidden={citation.contact_details_masked}
      size="rail"
      opener={opener}
    />
  );
}

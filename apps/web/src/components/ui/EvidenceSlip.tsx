import { useId } from "react";
import type { PastProjectFacts, TextRestrictedTo } from "../../api/client";
import {
  changedWords,
  CONTACT_HIDDEN_WORDS,
  placeInFile,
  projectWords,
  WITHHELD_WORDS,
} from "../../documents/sourceWords";
import type { DocumentPlace } from "../../documents/sourceWords";
import type { DocumentOpener } from "../../documents/useOpenDocument";
import { TONE_COLOUR } from "../../status/statusMap";
import type { StatusDescriptor } from "../../status/statusMap";
import { Button } from "./Button";
import "./Paper.css";
import "./EvidenceSlip.css";

// One piece of evidence behind an answer (DESIGN.md, "Evidence slip"). On the
// design the whole slip is a link. Here its title is the button and the press
// area covers the slip, so a screen reader hears "Open" and the title, and
// reads the excerpt and the state as text.

interface EvidenceSlipProps {
  title: string;
  excerpt: string | null;
  withheldTo?: TextRestrictedTo | null;
  contactHidden?: boolean;
  // Null for evidence with no document behind it.
  place: DocumentPlace | null;
  project?: PastProjectFacts | null;
  // describeStatus("validity", ...).
  state: StatusDescriptor;
  // From useOpenDocument(place).
  opener: DocumentOpener;
}

export function EvidenceSlip({
  title,
  excerpt,
  withheldTo = null,
  contactHidden = false,
  place,
  project = null,
  state,
  opener,
}: EvidenceSlipProps) {
  const metaId = useId();
  const withheld = withheldTo !== null;
  const changed = place && changedWords(place);
  const meta = [
    place?.document_filename,
    place && placeInFile(place),
    project && projectWords(project),
    opener.opening && "Opening...",
  ].filter(Boolean);
  return (
    <div className="paper slip">
      <span className="slip__page" aria-hidden="true" />
      <div className="slip__body">
        {place === null || withheld ? (
          <p className="slip__title">{title}</p>
        ) : (
          <Button
            variant="text"
            className="slip__title slip__open"
            aria-describedby={metaId}
            busy={opener.opening}
            onClick={opener.open}
          >
            <span>
              <span className="visually-hidden">Open</span> {title}
            </span>
          </Button>
        )}
        {withheld || excerpt === null ? (
          <p className="paper__note">
            {withheld ? WITHHELD_WORDS[withheldTo] : "No excerpt was recorded."}
          </p>
        ) : (
          <p className="slip__excerpt">“{excerpt}”</p>
        )}
        {contactHidden && !withheld && <p className="paper__note">{CONTACT_HIDDEN_WORDS}</p>}
        {meta.length > 0 && (
          <p id={metaId} className="slip__meta">
            {meta.join(" · ")}
          </p>
        )}
        {changed && <p className="paper__note">{changed}</p>}
        {opener.problem && (
          <p className="paper__problem" role="alert">
            {opener.problem}
          </p>
        )}
      </div>
      <span className={`slip__state slip__state--${TONE_COLOUR[state.tone]}`}>{state.label}</span>
    </div>
  );
}

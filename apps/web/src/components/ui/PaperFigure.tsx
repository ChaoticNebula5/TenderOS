import { useId } from "react";
import type { TextRestrictedTo } from "../../api/client";
import { CONTACT_HIDDEN_WORDS, placeInFile, WITHHELD_WORDS } from "../../documents/sourceWords";
import type { DocumentPlace } from "../../documents/sourceWords";
import type { DocumentOpener } from "../../documents/useOpenDocument";
import { Citation } from "./Citation";
import "./Paper.css";
import "./PaperFigure.css";

// The tender's own words, as a page lying on the desk (DESIGN.md, "Paper
// figure"). For source text only: TenderOS's own words never go in `text` (The
// Paper Rule).

interface PaperFigureProps {
  place: DocumentPlace;
  // Who wrote it, where that helps: "Kaveri Metro Rail · KMRC/S&T/2026/14".
  from?: string;
  text: string | null;
  // Who can read the text, when this role cannot. Null when it can.
  withheldTo?: TextRestrictedTo | null;
  contactHidden?: boolean;
  // "rail" is for the narrow column beside the work.
  size?: "work" | "rail";
  // From useOpenDocument(place).
  opener: DocumentOpener;
}

export function PaperFigure({
  place,
  from,
  text,
  withheldTo = null,
  contactHidden = false,
  size = "work",
  opener,
}: PaperFigureProps) {
  const sourceId = useId();
  const where = placeInFile(place);
  const file = place.document_filename;
  const withheld = withheldTo !== null;
  return (
    <figure
      className={`paper paper-figure paper-figure--${size}`}
      aria-label={where === null ? file : `${file}, ${where}`}
    >
      <p id={sourceId} className="paper-figure__source">
        {from === undefined ? (
          <>
            <span>{file}</span> {where !== null && <b>{where}</b>}
          </>
        ) : (
          <>
            <span>{from}</span> <b>{where === null ? file : `${file} · ${where}`}</b>
          </>
        )}
      </p>
      {withheld || text === null ? (
        <p className="paper__note">
          {withheld ? WITHHELD_WORDS[withheldTo] : "No text was recorded."}
        </p>
      ) : (
        <blockquote className="paper-figure__quote">{text}</blockquote>
      )}
      {contactHidden && !withheld && <p className="paper__note">{CONTACT_HIDDEN_WORDS}</p>}
      <figcaption>
        <Citation place={place} opener={withheld ? null : opener} describedBy={sourceId} />
      </figcaption>
    </figure>
  );
}

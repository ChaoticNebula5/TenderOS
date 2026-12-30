import { useId } from "react";
import type { TextRestrictedTo } from "../../api/client";
import type { CitedLine } from "../../documents/citedLine";
import { CONTACT_HIDDEN_WORDS, placeInFile, WITHHELD_WORDS } from "../../documents/sourceWords";
import type { DocumentPlace } from "../../documents/sourceWords";
import type { DocumentOpener } from "../../documents/useOpenDocument";
import { Button } from "./Button";
import { Citation } from "./Citation";
import type { NewerVersion } from "./Citation";
import { PageStrip } from "./PageStrip";
import "./Paper.css";
import "./PaperFigure.css";

// The tender's own words, as a page lying on the desk (DESIGN.md, "Paper
// figure"). For source text only: TenderOS's own words never go in `text` (The
// Paper Rule).

// Another place the same thing was read from.
export interface OtherPlace {
  id: string;
  // "p. 41", "Corrigendum 1, p. 2".
  words: string;
  onShow: () => void;
}

interface PaperFigureProps {
  place: DocumentPlace;
  // Who wrote it, where that helps: "Kaveri Metro Rail · KMRC/S&T/2026/14".
  from?: string;
  // The clause's own heading, over its words.
  heading?: string | null;
  text: string | null;
  // The run of the text that is cited, in the band (documents/citedLine.ts).
  cited?: CitedLine | null;
  // Who can read the text, when this role cannot. Null when it can.
  withheldTo?: TextRestrictedTo | null;
  contactHidden?: boolean;
  also?: readonly OtherPlace[];
  // The version that took this one's place, when the page knows it.
  newer?: NewerVersion | null;
  // The pages of its file that a requirement came from, drawn as a line under
  // the file's name with this one taller (PageStrip.tsx).
  pages?: { count: number; marked: readonly number[]; here: number } | null;
  // "rail" is for the narrow column beside the work, "page" for the paper a
  // page is read against.
  size?: "work" | "rail" | "page";
  // From useOpenDocument(place).
  opener: DocumentOpener;
}

const NONE: readonly OtherPlace[] = [];

export function PaperFigure({
  place,
  from,
  heading = null,
  text,
  cited = null,
  withheldTo = null,
  contactHidden = false,
  also = NONE,
  newer = null,
  pages = null,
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
        {pages !== null && <PageStrip on="paper" {...pages} />}
      </p>
      {withheld || text === null ? (
        <p className="paper__note">
          {withheld ? WITHHELD_WORDS[withheldTo] : "No text was recorded."}
        </p>
      ) : (
        <>
          {heading !== null && <p className="paper-figure__heading">{heading}</p>}
          <blockquote className="paper-figure__quote">
            {cited === null ? (
              text
            ) : (
              <>
                {text.slice(0, cited.start)}
                <mark className="paper-figure__cited">{text.slice(cited.start, cited.end)}</mark>
                {text.slice(cited.end)}
              </>
            )}
          </blockquote>
        </>
      )}
      {contactHidden && !withheld && <p className="paper__note">{CONTACT_HIDDEN_WORDS}</p>}
      {also.length > 0 && (
        <div className="paper-figure__also">
          <span>Also here:</span>
          {also.map(({ id, words, onShow }) => (
            <Button key={id} variant="text" className="paper-figure__place" onClick={onShow}>
              {words}
            </Button>
          ))}
        </div>
      )}
      <figcaption>
        <Citation
          place={place}
          opener={withheld ? null : opener}
          newer={newer}
          describedBy={sourceId}
        />
      </figcaption>
    </figure>
  );
}

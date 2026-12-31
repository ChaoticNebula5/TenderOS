import type { ReactNode } from "react";
import {
  changedWords,
  openNewWords,
  openOldWords,
  openWords,
  shortOpenWords,
} from "../../documents/sourceWords";
import type { DocumentPlace } from "../../documents/sourceWords";
import type { DocumentOpener } from "../../documents/useOpenDocument";
import { Button } from "./Button";
import "./Paper.css";
import "./Citation.css";

// The foot of a paper figure: opens the document at the quoted page, and says
// what has become of the source since it was read (DESIGN.md, "Citation").
//
// A button and not a link: the file needs the session's token, so it has no
// address. `opener` comes from useOpenDocument(place). Leave it null when this
// role may not read the text: the file is refused to the same people.

// The file that took this one's place, for a page that knows it: the quote is
// then of the old version, and both can be opened.
export interface NewerVersion {
  filename: string;
  // "on 21 Dec", or null when the day is not known.
  when: string | null;
  opener: DocumentOpener;
}

interface CitationProps {
  place: DocumentPlace;
  opener: DocumentOpener | null;
  newer?: NewerVersion | null;
  // The element that names the source. Two figures on one page can both say
  // "Open p. 4 in the document".
  describedBy?: string;
  // What stands at the foot's start, where the paper's head does not name its
  // file. The button is short then: "Open p. 4".
  file?: ReactNode;
  // What has become of the source is said elsewhere on the paper.
  saysChanged?: boolean;
}

export function Citation({
  place,
  opener,
  newer = null,
  describedBy,
  file,
  saysChanged = true,
}: CitationProps) {
  const changed = newer === null && saysChanged ? changedWords(place) : null;
  if (opener === null && changed === null && newer === null && file === undefined) return null;
  const problem = opener?.problem ?? (opener === null ? null : newer?.opener.problem);
  const short = file === undefined ? null : shortOpenWords(place);
  return (
    <div className="citation">
      {newer !== null && (
        <p className="citation__old">
          <b>This is the old version.</b> A newer one took its place
          {newer.when !== null && ` ${newer.when}`}.
        </p>
      )}
      {changed !== null && <p className="paper__note">{changed}</p>}
      {file !== undefined && <div className="citation__file">{file}</div>}
      {opener !== null && (
        <Button
          variant="text"
          className="citation__open"
          aria-describedby={describedBy}
          // Several sheets on one page can say "Open p. 4".
          aria-label={
            short === null || newer !== null || opener.opening
              ? undefined
              : `${short}, ${place.document_filename}`
          }
          busy={opener.opening}
          busyLabel="Opening..."
          onClick={opener.open}
        >
          {newer === null ? (short ?? openWords(place)) : openOldWords(place)}
        </Button>
      )}
      {opener !== null && newer !== null && (
        <Button
          variant="text"
          className="citation__open"
          busy={newer.opener.opening}
          busyLabel="Opening..."
          onClick={newer.opener.open}
        >
          {openNewWords(newer.filename)}
        </Button>
      )}
      {problem && (
        <p className="paper__problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

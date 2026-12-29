import { changedWords, openNewWords, openOldWords, openWords } from "../../documents/sourceWords";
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
}

export function Citation({ place, opener, newer = null, describedBy }: CitationProps) {
  const changed = newer === null ? changedWords(place) : null;
  if (opener === null && changed === null && newer === null) return null;
  const problem = opener?.problem ?? (opener === null ? null : newer?.opener.problem);
  return (
    <div className="citation">
      {newer !== null && (
        <p className="citation__old">
          <b>This is the old version.</b> A newer one took its place
          {newer.when !== null && ` ${newer.when}`}.
        </p>
      )}
      {changed !== null && <p className="paper__note">{changed}</p>}
      {opener !== null && (
        <Button
          variant="text"
          className="citation__open"
          aria-describedby={describedBy}
          busy={opener.opening}
          busyLabel="Opening..."
          onClick={opener.open}
        >
          {newer === null ? openWords(place) : openOldWords(place)}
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

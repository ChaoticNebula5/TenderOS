import { changedWords, openWords } from "../../documents/sourceWords";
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

interface CitationProps {
  place: DocumentPlace;
  opener: DocumentOpener | null;
  // The element that names the source. Two figures on one page can both say
  // "Open p. 4 in the document".
  describedBy?: string;
}

export function Citation({ place, opener, describedBy }: CitationProps) {
  const changed = changedWords(place);
  if (opener === null && changed === null) return null;
  return (
    <div className="citation">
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
          {openWords(place)}
        </Button>
      )}
      {opener?.problem && (
        <p className="paper__problem" role="alert">
          {opener.problem}
        </p>
      )}
    </div>
  );
}

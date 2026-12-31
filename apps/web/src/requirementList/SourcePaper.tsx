import { useId, useMemo, useState } from "react";
import type { DocumentResponse, RequirementResponse, SourceCitation } from "../api/client";
import { Button } from "../components/ui/Button";
import type { NewerVersion } from "../components/ui/Citation";
import { PaperFigure, SheetHead } from "../components/ui/PaperFigure";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { citedLine } from "../documents/citedLine";
import { useOpenDocument } from "../documents/useOpenDocument";
import { formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import type { Detail } from "./detail";
import { newerOf } from "./newerVersion";
import { placeWords } from "./places";

// The tender's own words for the row that is open, with the line it came from
// in the band. One of them on the page: beside the list, or in the row on a
// narrow window (routes/Requirements.tsx says which). On the Compliance page it
// is the first of two sheets, and has a title (compliance/Sheets.tsx).
//
// It finds the line and the version that took a file's place, and
// PaperFigure.tsx draws. The page keys it by the requirement, so another row
// starts at its own first place.

interface SourcePaperProps {
  one: RequirementResponse;
  // Null while it is read.
  detail: Detail | null;
  failed: boolean;
  onAgain: () => Promise<unknown>;
  // Every version of the bid's files; null when they were not read.
  docs: readonly DocumentResponse[] | null;
  // The pages of a file that a requirement came from. Not given while a run
  // reads: the list is the old one then.
  markedOf?: (documentId: string) => readonly number[];
  // "They ask", where it is one of two sheets.
  title?: string;
  view?: DateView;
}

export function SourcePaper({
  one,
  detail,
  failed,
  onAgain,
  docs,
  markedOf,
  title,
  view,
}: SourcePaperProps) {
  const id = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  // One of two sheets is a group by its title, whatever is on it.
  const named = title === undefined ? {} : { role: "group", "aria-labelledby": id };
  if (detail === null) {
    return (
      <div className="paper paper-wait" aria-busy={!failed} {...named}>
        {title !== undefined && <SheetHead id={id} title={title} where={null} />}
        {failed ? (
          <>
            <p className="paper__problem" role="alert">
              The page could not be read.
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
        ) : (
          <SkeletonLines lines={6} />
        )}
      </div>
    );
  }

  const places = detail.one.citations ?? [];
  const place = places.find((each) => each.chunk_id === chosen) ?? places[0];
  if (place === undefined) {
    if (title === undefined) return null;
    // The other sheet lies over this one, so it is there all the same.
    return (
      <div className="paper paper-figure paper-figure--sheet" {...named}>
        <SheetHead id={id} title={title} where={null} />
        <p className="paper__note">Where the tender says this was not recorded.</p>
      </div>
    );
  }
  return (
    <OnePlace
      key={place.chunk_id}
      words={one.requirement_text}
      place={place}
      others={places.filter((each) => each !== place)}
      onShow={setChosen}
      docs={docs}
      markedOf={markedOf}
      title={title}
      view={view}
    />
  );
}

function OnePlace({
  words,
  place,
  others,
  onShow,
  docs,
  markedOf,
  title,
  view,
}: {
  words: string;
  place: SourceCitation;
  others: readonly SourceCitation[];
  onShow: (chunkId: string) => void;
  docs: readonly DocumentResponse[] | null;
  markedOf: SourcePaperProps["markedOf"];
  title: string | undefined;
  view: DateView | undefined;
}) {
  const { text, page_num: here, page_count: count } = place;
  const line = useMemo(() => (text === null ? null : citedLine(words, text)), [words, text]);
  const opener = useOpenDocument(place);

  const newer = useMemo(
    () => (place.document_superseded && docs !== null ? newerOf(docs, place.document_id) : null),
    [place, docs],
  );
  const newerPlace = useMemo(
    () =>
      newer === null
        ? null
        : { document_id: newer.current.id, document_filename: newer.current.filename },
    [newer],
  );
  const newerOpener = useOpenDocument(newerPlace);
  const version: NewerVersion | null =
    newer === null
      ? null
      : {
          filename: newer.current.filename,
          when: formatWhen(newer.next.created_at, "day", view),
          opener: newerOpener,
        };

  return (
    <PaperFigure
      size="page"
      title={title}
      place={place}
      // A Word file's place is its headings already, in the line above.
      heading={place.page_num === null ? null : (place.heading_path.at(-1) ?? null)}
      text={text}
      cited={line}
      withheldTo={place.text_withheld ? (place.text_restricted_to ?? "nobody") : null}
      contactHidden={place.contact_details_masked}
      also={others.map((other) => ({
        id: other.chunk_id,
        words: placeWords(other),
        onShow: () => onShow(other.chunk_id),
      }))}
      newer={version}
      pages={
        markedOf === undefined || here == null || count == null || count < 2
          ? null
          : { count, marked: markedOf(place.document_id), here }
      }
      opener={opener}
    />
  );
}

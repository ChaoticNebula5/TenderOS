import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../components/ui/Button";
import { PageStrip } from "../components/ui/PageStrip";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { Trouble } from "../documents/page/Question";
import { useOpenDocument } from "../documents/useOpenDocument";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import { RichWords } from "../requirementList/RichWords";
import { MISSED_ID } from "../requirementList/rowIds";
import { FILES_FAILED, MISSED, inOrder, missedLead } from "./missedWords";
import type { FileSays, Reader } from "./missedWords";
import type { GivenFile } from "./pagesGiven";
import "./Missed.css";

// "Did TenderOS miss anything?", under the list while the review waits: each of
// the client's files, the pages requirements came from, and in bold what gave
// none. A person knows which pages matter, and TenderOS does not.
//
// The facts are pagesGiven.ts's and the words missedWords.ts's.

interface MissedProps {
  // Null while they are read, and when that failed.
  files: readonly GivenFile[] | null;
  failed: boolean;
  onAgain: () => Promise<void>;
  reader: Reader;
  bidId: string;
  // After a press that brought this under the hand.
  held: HeldStillHandlers;
}

export function Missed({ files, failed, onAgain, reader, bidId, held }: MissedProps) {
  const [asking, setAsking] = useState(false);
  // The files are there, and the button that asked for them has gone. Focus
  // stays in this section; the page would send it to its title, far above.
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (files === null || !asked.current) return;
    asked.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [files]);
  return (
    <section
      className="missed"
      {...held}
      aria-labelledby={MISSED_ID}
      aria-busy={files === null && !failed ? true : undefined}
    >
      <div className="missed__head">
        <h2 id={MISSED_ID} ref={heading} tabIndex={-1}>
          {MISSED}
        </h2>
        {files !== null && files.length > 0 && <p>{missedLead(files, reader)}</p>}
      </div>
      {files !== null ? (
        files.length > 0 && (
          // "list" said again: Safari drops it from a list with no markers.
          <ul role="list">
            {inOrder(files).map(({ file, says }) => (
              <FileLine key={file.doc.id} file={file} says={says} bidId={bidId} />
            ))}
          </ul>
        )
      ) : failed ? (
        <div className="missed__failed">
          <Trouble>{FILES_FAILED}</Trouble>
          <Button
            busy={asking}
            busyLabel="Reading..."
            onClick={async () => {
              asked.current = true;
              setAsking(true);
              await onAgain();
              setAsking(false);
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <SkeletonLines lines={4} />
      )}
    </section>
  );
}

function FileLine({ file, says, bidId }: { file: GivenFile; says: FileSays; bidId: string }) {
  const { doc } = file;
  const { gave, words, strip, opens, toDocuments } = says;
  return (
    <li className="missed__file">
      <div className="missed__name">
        <b>{doc.filename}</b>
        {gave !== null && <span>{gave}</span>}
      </div>
      <div className="missed__pages">
        {strip !== null && (
          <div>
            <PageStrip {...strip} />
            <div className="missed__ends" aria-hidden="true">
              <span>p. 1</span>
              <span>p. {strip.count}</span>
            </div>
          </div>
        )}
        {(words.length > 0 || toDocuments) && (
          <div className="missed__says">
            <p>
              <RichWords words={words} />
            </p>
            {opens.map(({ words: label, page }) => (
              <OpenAt key={label} file={file} words={label} page={page} />
            ))}
            {toDocuments && (
              <Link to={`/tenders/${bidId}/documents`} className="missed__link">
                See it in Documents
              </Link>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

// One button, with its own answer: two runs of a file have two.
function OpenAt({ file, words, page }: { file: GivenFile; words: string; page: number | null }) {
  const { id, filename } = file.doc;
  const place = useMemo(
    () => ({ document_id: id, document_filename: filename, page_num: page }),
    [id, filename, page],
  );
  const { opening, problem, open } = useOpenDocument(place);
  return (
    <>
      <Button
        variant="text"
        busy={opening}
        busyLabel="Opening..."
        // "Open p. 25" could be of any of the files.
        aria-label={`${words}, ${filename}`}
        onClick={open}
      >
        {words}
      </Button>
      {problem !== null && <Trouble>{problem}</Trouble>}
    </>
  );
}

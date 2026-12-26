import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Button } from "../../components/ui/Button";
import { hasProblem } from "./fileWords";
import { Held } from "./Held";
import { OpenFile } from "./OpenFile";
import { BEING_READ, OLDER_AT_FIRST, SHOW_OLDER, olderWords, openOlder } from "./questionWords";
import type { PageFile } from "./versions";

// What a file's Change opens: what can be done with it, and its older versions.
// "Read it again" is there only for a file that could not be read. While a run
// is reading the file nothing about it can change, so one sentence stands in
// the buttons' place, and the older versions can still be opened.
//
// Each button opens a question in this menu's place (FileQuestions.tsx,
// KindQuestion.tsx); reading a file again asks nothing, because a second press
// changes nothing.

interface FileMenuProps {
  file: PageFile;
  readingAgain: boolean;
  onReadAgain: () => void;
  onReplace: () => void;
  onRemove: () => void;
  onSayKind: () => void;
  onLeave: () => void;
  // Why the last press did nothing.
  trouble: ReactNode;
}

export function FileMenu({
  file,
  readingAgain,
  onReadAgain,
  onReplace,
  onRemove,
  onSayKind,
  onLeave,
  trouble,
}: FileMenuProps) {
  const { doc, older } = file;
  const [all, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.querySelector<HTMLElement>("[data-first]")?.focus();
  }, []);
  const again = hasProblem(doc);
  const shown = all ? older : older.slice(0, OLDER_AT_FIRST);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onLeave();
  }

  return (
    <div
      ref={box}
      className="file-menu"
      role="group"
      aria-label={`Change ${doc.filename}`}
      onKeyDown={onKeyDown}
    >
      {doc.being_read === true ? (
        <p>{BEING_READ}</p>
      ) : (
        <div className="file-menu__buttons">
          {again && (
            <Button
              data-first=""
              busy={readingAgain}
              busyLabel="Reading it again"
              onClick={onReadAgain}
            >
              Read it again
            </Button>
          )}
          <Button data-first={again ? undefined : ""} onClick={onReplace}>
            Replace it
          </Button>
          <Button onClick={onRemove}>Remove it</Button>
          <Button onClick={onSayKind}>Say what it is</Button>
        </div>
      )}
      {trouble}
      {older.length > 0 && (
        <div className="file-menu__older">
          {shown.map((version) => (
            <p key={version.id}>
              <Held words={olderWords(version)} />{" "}
              <OpenFile documentId={version.id} filename={version.filename}>
                {openOlder(version)}
              </OpenFile>
            </p>
          ))}
          {shown.length < older.length && (
            <button type="button" className="open-file file-row__ask" onClick={() => setAll(true)}>
              {SHOW_OLDER}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

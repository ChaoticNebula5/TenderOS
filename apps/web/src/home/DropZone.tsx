import { useRef } from "react";
import type { DragEvent } from "react";
import { Button } from "../components/ui/Button";
import { UploadIcon } from "../components/ui/icons";
import { ACCEPT } from "../uploads/uploadLimit";
import { useUploads } from "../uploads/uploadsContext";
import { CHOOSE, DROP_HERE, FORMATS, draggedCount, dropTo } from "../uploads/uploadWords";
import "./DropZone.css";

// Where the tender documents are dropped, on Home's card and on New bid
// (DESIGN.md, "Drop zone"): a dashed box on --sunk with the upload icon, "Drop
// the tender documents here", and under it "or browse" with the types and the
// limit.
//
// - While files are dragged anywhere over the window, every zone on the page
//   shows its drop state at once: a solid ink line, the amber-soft ground, and
//   the bid the drop goes to. The zone under the pointer takes the drop.
// - "browse" is a button that looks like a link; it opens the file chooser.
// - On a screen with no hover (a phone or a tablet), there is nothing to drag
//   from: the box holds the secondary button "Choose the tender documents",
//   with the types under it. The stylesheet picks the words (hover: none).
// - The box takes the card's spare height when the card beside it is taller,
//   with what it holds in the middle.
//
// The words of both are in the page, and the stylesheet shows one set, so the
// Tab path holds one button either way.

interface DropZoneProps {
  bidName: string;
  onFiles: (files: File[]) => void;
  // One more sentence under the types, for a page where a drop does something
  // other than send the files at once: New bid holds them until its bid is
  // created, and says so here. Not shown while files are dragged.
  note?: string;
  // The zone's first line, for a page whose own button already opens the file
  // chooser (the Bid page: "Or drop them here"). The zone then has no "browse"
  // and no button of its own, so the page keeps one way to choose.
  beside?: string;
}

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

export function DropZone({ bidName, onFiles, note, beside }: DropZoneProps) {
  const drag = useUploads()?.drag ?? null;
  const input = useRef<HTMLInputElement>(null);
  const choose = () => input.current?.click();

  return (
    <div
      className={drag === null ? "drop-zone" : "drop-zone drop-zone--over"}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        // Says yes to the drop here; the window says no everywhere else
        // (useWindowFileDrag.ts).
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        onFiles([...event.dataTransfer.files]);
      }}
    >
      <UploadIcon className="drop-zone__icon" />
      {drag !== null ? (
        <>
          <p className="drop-zone__first">{dropTo(bidName)}</p>
          {drag.count !== null && <p className="drop-zone__second">{draggedCount(drag.count)}</p>}
        </>
      ) : beside !== undefined ? (
        <>
          <p className="drop-zone__first drop-zone__by-pointer">{beside}</p>
          <p className="drop-zone__second">{FORMATS}</p>
        </>
      ) : (
        <>
          <p className="drop-zone__first drop-zone__by-pointer">{DROP_HERE}</p>
          <p className="drop-zone__second drop-zone__by-pointer">
            or{" "}
            <button type="button" className="drop-zone__browse" onClick={choose}>
              browse
            </button>
            . {FORMATS}
          </p>
          <div className="drop-zone__by-touch">
            <Button variant="secondary" onClick={choose}>
              {CHOOSE}
            </Button>
          </div>
          <p className="drop-zone__second drop-zone__by-touch">{FORMATS}</p>
          {note !== undefined && <p className="drop-zone__second">{note}</p>}
        </>
      )}
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file chosen again is a change too.
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </div>
  );
}

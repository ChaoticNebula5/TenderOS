import { useRef } from "react";
import { UploadIcon } from "../../components/ui/icons";
import { takesDrop } from "../../uploads/takesDrop";
import { ACCEPT } from "../../uploads/uploadLimit";
import { useUploads } from "../../uploads/uploadsContext";
import type { FileList } from "../../uploads/uploadStore";
import { draggedCount } from "../../uploads/uploadWords";
import { DROP_WORDS } from "./dropWords";
import "./DropPlace.css";

// The one-line place to drop a file, under each list of the Documents page
// (DESIGN.md, "Drop zone"). The page has two, so each has its own words, and
// while files are dragged over the window each says whose files it takes.
//
// "or browse" is a button that opens the file chooser. Where there is nothing
// to drag from (a phone, a tablet) the stylesheet shows "Choose a file" in
// place of the words about dropping: one button is on the Tab path either way.

interface DropPlaceProps {
  list: FileList;
  // Nothing from the client yet: our place then has its opening words.
  first: boolean;
  onFiles: (files: File[]) => void;
}

export function DropPlace({ list, first, onFiles }: DropPlaceProps) {
  const drag = useUploads()?.drag ?? null;
  const input = useRef<HTMLInputElement>(null);
  const choose = () => input.current?.click();
  const words = DROP_WORDS[list];

  return (
    <div
      className={drag === null ? "drop-place" : "drop-place drop-place--over"}
      {...takesDrop(onFiles)}
    >
      <UploadIcon className="drop-place__icon" />
      {drag !== null ? (
        <p className="drop-place__words">
          <b>{words.over}</b>
          {drag.count !== null && ` ${draggedCount(drag.count)}`}
        </p>
      ) : (
        <p className="drop-place__words">
          <b>{first ? words.first : words.lead}</b>{" "}
          <span className="drop-place__by-pointer">
            {words.drop}{" "}
            <button type="button" className="drop-place__browse" onClick={choose}>
              or browse
            </button>
          </span>
          <span className="drop-place__by-touch">
            <button type="button" className="drop-place__browse" onClick={choose}>
              Choose a file
            </button>
          </span>
        </p>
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

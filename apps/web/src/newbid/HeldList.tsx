import { useRef } from "react";
import { flushSync } from "react-dom";
import { Button } from "../components/ui/Button";
import { Pill } from "../components/ui/Pill";
import { formatFileSize } from "../uploads/uploadWords";
import type { HeldFile } from "./heldFiles";
import { REMOVE, WILL_NOT_BE_SENT } from "./newBidWords";
import "./HeldList.css";

// The files New bid holds, one line each (DESIGN.md, "File lines"): the name,
// cut with an ellipsis when long, its size, and "Remove". A file that will
// not be sent has the alarm pill before its name and why under it, as a file
// not added has on Home's card; it stays until it is removed, so the person
// sees what became of it.
//
// Every button says "Remove" and is described by its file's name, so its
// name is its label and a screen reader still says which file.
//
// Removing a file takes its button away, and focus with it. Focus goes to the
// line that takes its place, else the one before, else where the caller says
// (the drop zone), so a keyboard is never left at the top of the page.

interface HeldListProps {
  files: readonly HeldFile[];
  onRemove: (file: HeldFile) => void;
  // Where focus goes once the last file is removed.
  onEmptied: () => void;
}

export function HeldList({ files, onRemove, onEmptied }: HeldListProps) {
  const list = useRef<HTMLUListElement>(null);

  function remove(file: HeldFile, at: number) {
    // The line is gone from the page before focus is moved.
    flushSync(() => onRemove(file));
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button") ?? [];
    const next = buttons[Math.min(at, buttons.length - 1)];
    if (next) next.focus();
    else onEmptied();
  }

  return (
    <ul ref={list} className="held-list">
      {files.map((one, at) => {
        const name = `held-name-${one.id}`;
        return (
          <li key={one.id} className="held-list__file">
            <span id={name} className="held-list__name">
              {one.refused !== null && (
                <>
                  <Pill tone="alarm">{WILL_NOT_BE_SENT}</Pill>{" "}
                </>
              )}
              {one.file.name}
            </span>
            <span className="held-list__size">{formatFileSize(one.file.size)}</span>
            <Button variant="text" aria-describedby={name} onClick={() => remove(one, at)}>
              {REMOVE}
            </Button>
            {one.refused !== null && <span className="held-list__why">{one.refused}</span>}
          </li>
        );
      })}
    </ul>
  );
}

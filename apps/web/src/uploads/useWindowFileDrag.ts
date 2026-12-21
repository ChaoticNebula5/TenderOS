import { useEffect, useState } from "react";

// Files being dragged anywhere over the window. Every drop zone on the page
// reads it and shows its drop state at once, so a person sees where a file can
// go before reaching it; the drop itself goes to the zone under the pointer.
//
// It also keeps a file dropped anywhere else from being opened by the browser,
// which would leave the app and every file still on its way. A file input of
// today's screens is left to take its own drops.

export interface FileDrag {
  // How many files, when the browser says. Null when it does not.
  count: number | null;
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

const isFileInput = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && target.type === "file";

function countOf(event: DragEvent): number | null {
  const items = event.dataTransfer?.items;
  if (!items || items.length === 0) return null;
  const files = [...items].filter((item) => item.kind === "file").length;
  return files > 0 ? files : null;
}

// Leaving the window, a drag's last dragleave has no element to go to, and its
// point is at or past an edge.
function leftTheWindow(event: DragEvent): boolean {
  const { clientX: x, clientY: y } = event;
  return (
    event.relatedTarget === null &&
    (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight)
  );
}

export function useWindowFileDrag(): FileDrag | null {
  const [drag, setDrag] = useState<FileDrag | null>(null);

  useEffect(() => {
    // dragenter and dragleave come for every element crossed, in pairs.
    let depth = 0;
    const over = () => {
      depth = 0;
      setDrag(null);
    };
    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      if (depth === 1) setDrag({ count: countOf(event) });
    };
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0 || leftTheWindow(event)) over();
    };
    // A drop zone has said yes already (DropZone.tsx). Anywhere else: no, and
    // the cursor says so.
    const onOver = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented || isFileInput(event.target)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    const onDrop = (event: DragEvent) => {
      over();
      if (!hasFiles(event) || isFileInput(event.target)) return;
      event.preventDefault();
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", over);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", over);
    };
  }, []);

  return drag;
}

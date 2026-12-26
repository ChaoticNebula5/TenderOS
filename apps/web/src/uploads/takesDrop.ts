import type { DragEvent } from "react";

// What makes an element a place to drop files: Home's, New bid's and the Bid
// page's box (home/DropZone.tsx), and the Documents page's one-line places
// (documents/page/DropPlace.tsx). It says yes to the drop here; the window says
// no everywhere else (useWindowFileDrag.ts), so a file dropped beside a place
// never opens over the app.

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

export const takesDrop = (onFiles: (files: File[]) => void) => ({
  onDragOver: (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  },
  onDrop: (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    onFiles([...event.dataTransfer.files]);
  },
});

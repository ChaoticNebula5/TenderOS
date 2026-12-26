import type { FileList } from "../../uploads/uploadStore";

// The words of the Documents page's two places to drop a file. Whose file it is
// decides what TenderOS does with it, so each place says it, at rest and while
// files are dragged.
export const DROP_WORDS: Readonly<
  Record<FileList, { first: string; lead: string; drop: string; over: string }>
> = {
  client: {
    // On an empty bid the client's place is the large box (home/DropZone.tsx).
    first: "Something new from the client?",
    lead: "Something new from the client?",
    drop: "Drop the corrigendum here,",
    over: "Drop here if the client sent it.",
  },
  ours: {
    first: "A price workbook, or a signed form?",
    lead: "A file of ours, like a signed form?",
    drop: "Drop it here,",
    over: "Drop here if it is ours.",
  },
};

// A list with nothing in it, for a person who cannot add to it.
export const nothingHere = (list: FileList, closed: boolean) =>
  `${list === "client" ? "Nothing from the client" : "No files of ours"}${closed ? "" : " yet"}.`;

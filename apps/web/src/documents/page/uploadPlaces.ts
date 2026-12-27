import type { FileList, UploadFile } from "../../uploads/uploadStore";
import { isFinished } from "../../uploads/uploadWords";
import type { PageFile } from "./versions";

// Where each of this tab's files to the bid is shown while it is on its way: at
// the end of the list it was given to, under the row of the file it replaces,
// or in the question of the paper it was added for.
//
// Once the bid's files have been read with it in them, its own row takes the
// line's place. The line stays only when it has something left to say: the file
// was on the bid already, or it went to the other list, so that it does not
// seem to vanish.

export const LIST_NAME: Readonly<Record<FileList, string>> = {
  client: "What the client sent",
  ours: "What is ours",
};

export interface UploadLine {
  file: UploadFile;
  // What came of it, when the line stays to say so.
  ended: string | null;
}

export interface UploadPlaces {
  client: UploadLine[];
  ours: UploadLine[];
  // By the row's own id (PageFile.firstId).
  under: Map<string, UploadLine[]>;
  // The last file added for the paper whose question is open.
  forItem: UploadFile | null;
  // Shown by their own rows now, with nothing left to say: put away.
  over: string[];
  // Not on the page yet: on their way, or arrived and the bid's files not read
  // since.
  coming: number;
}

const has = ({ doc, older }: PageFile, documentId: string) =>
  doc.id === documentId || older.some((one) => one.id === documentId);

function endedWords(file: UploadFile, list: FileList): string | null {
  if (file.replaces !== undefined || file.forItem !== undefined) return null;
  const elsewhere = file.list !== undefined && file.list !== list;
  if (file.at.step === "already") {
    return elsewhere ? `Already on this bid, under ${LIST_NAME[list]}` : "Already on this bid";
  }
  return elsewhere ? `Added, under ${LIST_NAME[list]}` : null;
}

export function placeUploads(
  uploads: readonly UploadFile[],
  files: readonly PageFile[],
  openItem: string | null,
): UploadPlaces {
  const places: UploadPlaces = {
    client: [],
    ours: [],
    under: new Map(),
    forItem: null,
    over: [],
    coming: 0,
  };
  const forItem =
    openItem === null ? undefined : uploads.filter((file) => file.forItem === openItem).at(-1);
  places.forItem = forItem ?? null;

  for (const file of uploads) {
    const became =
      file.documentId === undefined ? undefined : files.find((one) => has(one, file.documentId!));
    if (!isFinished(file) || (file.at.step !== "failed" && became === undefined)) {
      places.coming += 1;
    }
    const ended = became === undefined ? null : endedWords(file, became.list);
    if (became !== undefined && ended === null) {
      places.over.push(file.id);
      continue;
    }
    if (file === forItem) continue;
    const line = { file, ended };
    const replaced =
      file.replaces === undefined
        ? undefined
        : files.find((one) => has(one, file.replaces!.documentId));
    if (replaced !== undefined) {
      const lines = places.under.get(replaced.firstId) ?? [];
      places.under.set(replaced.firstId, [...lines, line]);
    } else {
      places[file.list ?? "client"].push(line);
    }
  }
  return places;
}

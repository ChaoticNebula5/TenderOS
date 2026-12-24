import { checkHeldFile } from "../uploads/checkFile";

// The files New bid holds in the tab until its bid exists. Nothing is sent
// from here: once the bid is created, the files that can go are given to the
// upload store's add() (uploads/uploadStore.ts), which sends them.
//
// Each file is checked as it is added, with the store's own checks
// (uploads/checkFile.ts), so the count on the button is the count that goes.
// A file that will not be sent stays in the list with its reason, so the
// person sees what became of it; it is not counted and not given to the store.

export interface HeldFile {
  // The list's key, and what a Remove button removes. Made here, never shown.
  id: string;
  file: File;
  // Why it will not be sent, or null when it will.
  refused: string | null;
}

let made = 0;

// One file twice is one file: the same name, size and time last changed.
const sameFile = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

// The list with these files added, in the order they came. A file already
// held is not added again, so dropping a folder twice does not double it.
export function holdFiles(held: readonly HeldFile[], incoming: readonly File[]): HeldFile[] {
  const next = [...held];
  for (const file of incoming) {
    if (next.some((one) => sameFile(one.file, file))) continue;
    made += 1;
    next.push({ id: `held-${made}`, file, refused: checkHeldFile(file) });
  }
  return next;
}

export function removeHeld(held: readonly HeldFile[], id: string): HeldFile[] {
  return held.filter((one) => one.id !== id);
}

// The files that go once the bid exists: what the button counts, what the
// preview counts as the bid's documents, and what the store is given.
export function filesToSend(held: readonly HeldFile[]): File[] {
  return held.filter((one) => one.refused === null).map((one) => one.file);
}

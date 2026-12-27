import { createContext, useContext } from "react";
import type { BidDocumentKind } from "../api/client";
import { isFinished } from "./uploadWords";
import type { Batch, GivenAs, UploadTarget } from "./uploadStore";
import type { FileDrag } from "./useWindowFileDrag";

// What a page reads of the tab's uploads (UploadsProvider.tsx holds them).

export interface Uploads {
  batches: readonly Batch[];
  // The bids whose files a card on the page shows (show below). The line
  // under the header leaves them out.
  onCard: ReadonlySet<string>;
  // `as`: where on the Documents page they were given (uploadStore.ts).
  add: (target: UploadTarget, files: readonly File[], as?: GivenAs) => void;
  // A newer version of one of the bid's documents, sent as a file is. `kind`:
  // somebody has said what it is.
  replace: (
    target: UploadTarget,
    document: { id: string; filename: string },
    file: File,
    kind?: BidDocumentKind,
  ) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
  // A card shows a bid's files until the function it gets back is called.
  show: (tenderId: string) => () => void;
  // Files are being dragged over the window.
  drag: FileDrag | null;
}

// Null outside the shell (a screen's own test): Home's card then has no drop
// zone to offer.
export const UploadsContext = createContext<Uploads | null>(null);

export function useUploads(): Uploads | null {
  return useContext(UploadsContext);
}

// A file is on its way, or waiting for its turn.
export const onTheirWay = (batches: readonly Batch[]) =>
  batches.some((batch) => batch.files.some((file) => !isFinished(file)));

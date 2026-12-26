import { useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { UploadsContext } from "../../uploads/uploadsContext";
import type { Uploads } from "../../uploads/uploadsContext";
import type { UploadStore } from "../../uploads/uploadStore";
import type { FileDrag } from "../../uploads/useWindowFileDrag";

// Tests only: gives a page the upload store a test made, and files being
// dragged when the test says so. The app's own is uploads/UploadsProvider.tsx,
// which makes its store itself.
export function TestUploads({
  store,
  drag,
  children,
}: {
  store: UploadStore;
  drag: FileDrag | null;
  children: ReactNode;
}) {
  const { batches, onCard } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const value = useMemo<Uploads>(
    () => ({
      batches,
      onCard,
      add: store.add,
      replace: store.replace,
      retry: store.retry,
      dismiss: store.dismiss,
      show: store.show,
      drag,
    }),
    [batches, onCard, store, drag],
  );
  return <UploadsContext.Provider value={value}>{children}</UploadsContext.Provider>;
}

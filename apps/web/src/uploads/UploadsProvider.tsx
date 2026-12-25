import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { AuthContext } from "../auth/authContextValue";
import { useAnnounce } from "../shell/announce";
import { forgetLeftBehind, keepLeftBehind } from "./leftBehind";
import { UploadsContext, onTheirWay } from "./uploadsContext";
import type { Uploads } from "./uploadsContext";
import { UploadStore } from "./uploadStore";
import { useWindowFileDrag } from "./useWindowFileDrag";

// The files this tab is adding, for every page in the shell (AppShell.tsx), as
// GateDecisions holds the decisions: Home's card shows a bid's files, the line
// under the header shows them wherever no card does, and moving between pages
// stops nothing.
//
// All of it is one person's. When their session ends (sign out, somebody else
// signing in, a refresh refused) the files stop, and what had not arrived is
// kept for the login page (leftBehind.ts).
export function UploadsProvider({ children }: { children: ReactNode }) {
  const myId = useContext(AuthContext)?.meResponse?.user.id ?? null;
  const announce = useAnnounce();
  // One store for each person, and a new one if the shell ever outlives one.
  const [mine, setMine] = useState(() => ({ myId, store: new UploadStore(announce) }));
  if (mine.myId !== myId) setMine({ myId, store: new UploadStore(announce) });
  const { store } = mine;

  // A layout effect, so the next person never sees these files, not even for a
  // moment. It runs twice in development (StrictMode); start() makes the second
  // run a fresh start.
  useLayoutEffect(() => {
    forgetLeftBehind();
    store.start();
    return () => keepLeftBehind(store.stopAll());
  }, [store]);

  const { batches, onCard } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const drag = useWindowFileDrag();

  // Leaving the page stops a file on its way: the browser asks first, in its
  // own words.
  const asking = onTheirWay(batches);
  useEffect(() => {
    if (!asking) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Still needed by some browsers, though its words are never shown.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [asking]);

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

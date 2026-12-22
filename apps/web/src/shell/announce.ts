import { createContext, useContext } from "react";

// Says something to a screen reader without moving focus: useAnnounce() gives
// the function, and the shell's one status region (StatusRegion.tsx) speaks
// it. Something a sighted person also has to know still has to be on screen.

export type Announce = (message: string) => void;

// Outside the shell (the sign-in pages, a screen's own test) nothing is said.
export const AnnounceContext = createContext<Announce>(() => {});

export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}

import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { AnnounceContext } from "./announce";

// The shell's one status region. It is on the page from the start, because a
// screen reader only speaks a change to a region it has already seen. Each
// message is a new element, so the same words said twice are spoken twice.
export function StatusRegion({ children }: { children: ReactNode }) {
  const [said, setSaid] = useState({ message: "", count: 0 });
  const announce = useCallback(
    (message: string) => setSaid((last) => ({ message, count: last.count + 1 })),
    [],
  );
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div role="status" className="visually-hidden">
        {said.message && <span key={said.count}>{said.message}</span>}
      </div>
    </AnnounceContext.Provider>
  );
}

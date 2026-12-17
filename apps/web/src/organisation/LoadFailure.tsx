import { useState } from "react";
import type { RefObject } from "react";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { useAnnounce } from "../shell/announce";

// Something on the page that could not be read, with a way to try again. Once
// it is read this goes, and the button the person pressed with it, so focus
// goes to the heading of what is now there.

interface LoadFailureProps {
  // What could not be read, in a sentence.
  words: string;
  // failed: nothing is there to show. warning: what is there may be out of date.
  variant?: "failed" | "warning";
  // True once it was read.
  onRetry: () => Promise<boolean>;
  focusAfter: RefObject<HTMLElement | null>;
}

export function LoadFailure({ words, variant = "failed", onRetry, focusAfter }: LoadFailureProps) {
  const [busy, setBusy] = useState(false);
  const announce = useAnnounce();

  async function retry() {
    setBusy(true);
    const read = await onRetry();
    setBusy(false);
    if (read) focusAfter.current?.focus();
    // The same words stay on the page, so nothing else says that it failed again.
    else announce(words);
  }

  return (
    <div className="load-failure">
      <Notice variant={variant} status>
        {words}
      </Notice>
      <Button busy={busy} busyLabel="Trying..." onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}

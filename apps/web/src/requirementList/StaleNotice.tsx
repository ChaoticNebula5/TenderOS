import { useState } from "react";
import { CHECK_AGAIN, POLL_STOPPED, STALE } from "../bid/bidWords";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";

// Over the list, when what is shown may be old: the last read failed, or the
// page stopped asking after a long time with no change. One button reads again.
// Nothing at all while neither is so.

interface StaleNoticeProps {
  stale: boolean;
  stopped: boolean;
  onCheckAgain: () => Promise<void>;
}

export function StaleNotice({ stale, stopped, onCheckAgain }: StaleNoticeProps) {
  const [checking, setChecking] = useState(false);
  if (!stale && !stopped) return null;
  return (
    <div className="reqs__notice">
      <Notice variant={stale ? "warning" : "info"} status>
        {stale ? STALE : POLL_STOPPED}
      </Notice>
      <Button
        variant="text"
        busy={checking}
        busyLabel="Checking"
        onClick={async () => {
          setChecking(true);
          await onCheckAgain();
          setChecking(false);
        }}
      >
        {CHECK_AGAIN}
      </Button>
    </div>
  );
}

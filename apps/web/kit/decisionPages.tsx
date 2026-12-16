import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { Button } from "../src/components/ui/Button";
import { OutcomeLine, OutcomeLines } from "../src/components/ui/OutcomeLine";

// The gallery's page for the line a person sees who has left a review.
// Everything on it is made up.

// What a screen does when an answer comes back.
const SOON_MS = 700;

const LINES: readonly {
  id: string;
  tone: "done" | "failed";
  text: string;
  open?: true;
}[] = [
  { id: "saved", tone: "done", text: "Compliance review approved on Kaveri Metro signalling." },
  {
    id: "late",
    tone: "failed",
    text: "Final readiness on Port operations platform: Asha Rao had already approved this review, 16 Dec, 08:25. Your decision was not saved.",
  },
  {
    id: "unknown",
    tone: "failed",
    text: "Resource selection on Depot works: Could not reach the server, so it is not known whether your decision was saved.",
    open: true,
  },
];

// The lines stay at the top of the window, so the page is long enough to scroll.
export function OutcomeLinePage() {
  const [shown, setShown] = useState(LINES);
  const [checking, setChecking] = useState(false);
  return (
    <MemoryRouter>
      {shown.length > 0 && (
        <OutcomeLines>
          {shown.map(({ id, tone, text, open }) => (
            <OutcomeLine
              key={id}
              tone={tone}
              to="/"
              onDismiss={() => setShown((was) => was.filter((one) => one.id !== id))}
              onCheckAgain={
                open &&
                (() => {
                  setChecking(true);
                  setTimeout(() => setChecking(false), SOON_MS);
                })
              }
              checking={checking}
            >
              {text}
            </OutcomeLine>
          ))}
        </OutcomeLines>
      )}
      <div className="kit__under-line">
        <Button onClick={() => setTimeout(() => setShown(LINES), SOON_MS)}>
          Say them again in a moment
        </Button>
        {Array.from({ length: 14 }, (_, i) => (
          <Button key={i}>Item {i + 1} on the page</Button>
        ))}
      </div>
    </MemoryRouter>
  );
}

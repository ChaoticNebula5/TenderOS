import { useRef } from "react";
import type { ReactNode } from "react";
import type { HeldStillHandlers } from "../../hooks/useHeldStill";
import { useStickyEdge } from "./useStickyEdge";
import "./FinishBar.css";

// The bar that ends a page of work: what is left, and the actions that move on
// (DESIGN.md, "Finish bar"). It goes last on the page, after the layout. The
// words and buttons in it are the caller's; a review's are ReviewBar's.
//
// It stays at the foot of the window, over the page, and never hides the
// control that has focus (useStickyEdge.ts).

// Its line runs across the window, and what is in it starts and ends with the
// page over it: "review" for a review's three columns, "page" for the rest.
export type FinishBarWidth = "page" | "review";

interface FinishBarProps {
  label?: string;
  width?: FinishBarWidth;
  // What is left, or a question and its field. It takes the room there is.
  children: ReactNode;
  actions?: ReactNode;
  // For a bar whose words and buttons change under the hand.
  still?: HeldStillHandlers;
}

export function FinishBar({
  label = "Finish the review",
  width = "review",
  children,
  actions,
  still,
}: FinishBarProps) {
  const bar = useRef<HTMLElement>(null);
  useStickyEdge(bar, "--finish-bar-height");

  return (
    <section ref={bar} className={`finish-bar finish-bar--${width}`} aria-label={label} {...still}>
      <div className="finish-bar__inner">
        <div className="finish-bar__words">{children}</div>
        {actions && <div className="finish-bar__actions">{actions}</div>}
      </div>
    </section>
  );
}

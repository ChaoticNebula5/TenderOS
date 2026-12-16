import type { ReactNode } from "react";
import "./ReviewLayout.css";

// The columns of a review page: the queue, the work, and the rail with the
// decision (DESIGN.md, "Review layout"). Tab goes through them in that order at
// every width, because the rail is moved by being after the work, not by CSS.
//
// It brings the page's gutters and its 1360px, so it does not go inside .frame.
// A FinishBar goes after it, not in it.

interface ReviewLayoutProps {
  queue?: ReactNode;
  // What the column is, for a screen reader: "Items to review".
  queueLabel?: string;
  rail?: ReactNode;
  // "Your decision".
  railLabel?: string;
  // The work.
  children: ReactNode;
}

export function ReviewLayout({ queue, queueLabel, rail, railLabel, children }: ReviewLayoutProps) {
  const className = [
    "review",
    queue !== undefined && "review--queue",
    rail !== undefined && "review--rail",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={className}>
      {queue !== undefined && (
        <aside className="review__queue" aria-label={queueLabel}>
          {queue}
        </aside>
      )}
      <div className="review__work">{children}</div>
      {rail !== undefined && (
        <aside className="review__rail" aria-label={railLabel}>
          {rail}
        </aside>
      )}
    </div>
  );
}

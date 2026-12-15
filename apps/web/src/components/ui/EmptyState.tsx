import type { ReactNode } from "react";
import "./EmptyState.css";

// The one empty state (DESIGN.md, "Empty, loading and error states"): what
// will be here, in a dashed box where it will be, and the action that puts it
// there, if there is one.
//
// The title is a <p> styled as a heading, not an <h2>: the list's own heading
// is above it already, and specs on the old screens find parts by heading.

interface EmptyStateProps {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ title, children, action }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <p className="empty-state__title">{title}</p>
      <p className="empty-state__body">{children}</p>
      {action && <div className="empty-state__action">{action}</div>}
    </div>
  );
}

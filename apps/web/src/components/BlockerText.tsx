import type { ReactNode } from "react";
import type { ReadinessBlocker } from "../api/client";
import "./BlockerText.css";

// One readiness blocker in the server's words (PR 55, decision 0151): its
// title, its sentence, then who decided and who added the file, each on its
// own line when the server sent one. Nothing here is built from a category,
// a reason or a fact: a title the server did not send is not shown, and no
// code is turned into words on this side. The Readiness page and the final
// gate's panel show the same blocker, so both render it through this.
//
// `children` goes straight after the sentence (the Readiness page's
// "(3 blockers)" count).
type BlockerWords = Pick<ReadinessBlocker, "title" | "message" | "decided_line" | "added_line">;

interface BlockerTextProps {
  blocker: BlockerWords;
  children?: ReactNode;
}

export function BlockerText({ blocker, children }: BlockerTextProps) {
  return (
    <span className="blocker-text">
      {blocker.title && <span className="blocker-text__title">{blocker.title}</span>}
      {blocker.title && " "}
      {blocker.message}
      {children}
      {blocker.decided_line && <span className="blocker-text__line">{blocker.decided_line}</span>}
      {blocker.added_line && <span className="blocker-text__line">{blocker.added_line}</span>}
    </span>
  );
}

import type { ReactNode } from "react";
import { InfoIcon, StatusIcon } from "./icons";
import "./Notice.css";

// The one notice (DESIGN.md, "Notices"): an icon and a message on a soft fill.
//   failed   alarm: it went wrong, or it blocks the bid
//   warning  slate: worth knowing, and nothing is lost
//   done     amber: the action worked
//   info     no hue
//
// Whether a screen reader is told is the caller's to say, and silent is the
// default: `alert` for an error that appears after an action, `status` for
// anything else that appears while the page is open. A notice that was there
// when the page loaded is neither.
//
// A <p>, with the prose measure of index.css.

type NoticeVariant = "failed" | "warning" | "done" | "info";

type NoticeProps = {
  variant: NoticeVariant;
  children: ReactNode;
} & ({ alert?: boolean; status?: never } | { alert?: never; status?: boolean });

const ICONS: Record<NoticeVariant, ReactNode> = {
  failed: <StatusIcon tone="warning" className="notice__icon" />,
  warning: <InfoIcon className="notice__icon" />,
  done: <StatusIcon tone="ready" className="notice__icon" />,
  info: <InfoIcon className="notice__icon" />,
};

export function Notice({ variant, alert, status, children }: NoticeProps) {
  const role = alert ? "alert" : status ? "status" : undefined;
  return (
    <p className={`notice notice--${variant}`} role={role}>
      {ICONS[variant]}
      <span>{children}</span>
    </p>
  );
}

import type { ReactElement, ReactNode } from "react";
import type { StatusTone } from "../../status/statusMap";

// Authored inline SVG icons (DESIGN.md: "icons are authored inline SVG,
// not an icon package"). 16-unit grid, drawn with currentColor so each icon
// takes the hue of the text beside it. Always aria-hidden: the visible
// label next to the icon carries the meaning (Three Signals Rule), so a
// screen reader reads "Approved", not "check icon, Approved".

interface IconProps {
  className?: string;
}

function Svg({
  className,
  grid = 16,
  strokeWidth = 1.6,
  children,
}: IconProps & { grid?: number; strokeWidth?: number; children: ReactNode }) {
  return (
    <svg
      className={className}
      viewBox={`0 0 ${grid} ${grid}`}
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon=""
    >
      {children}
    </svg>
  );
}

// Ready: check in circle.
function ReadyIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M5.2 8.2 7.2 10.2 10.9 6" />
    </Svg>
  );
}

// Running: half-filled circle.
function RunningIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 1.5a6.5 6.5 0 0 1 0 13Z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

// Warning: triangle with bar.
function WarningIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 1.8 14.6 13.6H1.4Z" />
      <path d="M8 6.2v3.4" />
      <path d="M8 11.7v.1" />
    </Svg>
  );
}

// Blocked: circle with bar (no-entry).
function BlockedIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M4.8 8h6.4" />
    </Svg>
  );
}

// Failed: x in circle.
function FailedIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M5.8 5.8 10.2 10.2M10.2 5.8 5.8 10.2" />
    </Svg>
  );
}

// Neutral: hollow circle (plan item 10).
function NeutralIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.5" />
    </Svg>
  );
}

// Info (notices only, not a status): i in circle.
export function InfoIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 7.2v4" />
      <path d="M8 4.8v.1" />
    </Svg>
  );
}

// For a button's words, not a status: New bid, and Review. Drawn on a 24-unit
// grid, as on the design.
export function PlusIcon(props: IconProps) {
  return (
    <Svg {...props} grid={24} strokeWidth={2}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function ArrowIcon(props: IconProps) {
  return (
    <Svg {...props} grid={24} strokeWidth={2}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Svg>
  );
}

// Before the name of the page a link goes back to.
export function BackIcon(props: IconProps) {
  return (
    <Svg {...props} grid={14} strokeWidth={1.8}>
      <path d="M12 7H2M6 3 2 7l4 4" />
    </Svg>
  );
}

// Done, beside the words that say what.
export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props} grid={24} strokeWidth={2.4}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </Svg>
  );
}

// Files to add: a tray with an arrow going up into it, as the design draws it
// above a drop zone's words.
export function UploadIcon(props: IconProps) {
  return (
    <Svg {...props} grid={24} strokeWidth={2}>
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      <path d="M7 9l5-5 5 5" />
      <path d="M12 4v12" />
    </Svg>
  );
}

// Something a person can read and not change.
export function LockIcon(props: IconProps) {
  return (
    <Svg {...props} grid={24} strokeWidth={2}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Svg>
  );
}

// In a box that searches, before what is typed.
export function SearchIcon(props: IconProps) {
  return (
    <Svg {...props} grid={18} strokeWidth={1.8}>
      <circle cx="7.8" cy="7.8" r="5.3" />
      <path d="M11.8 11.8 16 16" />
    </Svg>
  );
}

// Takes away what is typed.
export function ClearIcon(props: IconProps) {
  return (
    <Svg {...props} grid={14} strokeWidth={1.8}>
      <path d="M2 2l10 10M12 2 2 12" />
    </Svg>
  );
}

// After the words of a button that opens a panel under it.
export function DownIcon(props: IconProps) {
  return (
    <Svg {...props} grid={12} strokeWidth={1.8}>
      <path d="M2 4l4 4 4-4" />
    </Svg>
  );
}

const STATUS_ICONS: Record<StatusTone, (props: IconProps) => ReactElement> = {
  ready: ReadyIcon,
  running: RunningIcon,
  warning: WarningIcon,
  blocked: BlockedIcon,
  failed: FailedIcon,
  neutral: NeutralIcon,
};

export function StatusIcon({ tone, className }: IconProps & { tone: StatusTone }) {
  const Icon = STATUS_ICONS[tone];
  return <Icon className={className} />;
}

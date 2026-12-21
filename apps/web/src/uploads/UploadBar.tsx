import "./UploadBar.css";

// How much of a file, or of a bid's files, has gone: an ink line on a faint
// one, 3px under a file on Home's card and 2px along the foot of the line under
// the header. It is a progressbar with its value, for a screen reader to ask
// for; it is never a live region, and the status region says only when a file
// starts and ends. The width is an SVG attribute (the Content Security Policy
// forbids inline styles), and it changes with no transition.

interface UploadBarProps {
  // From 0 to 1.
  share: number;
  height: 2 | 3;
  // "Sending rfp.pdf", "Sending to Port operations platform".
  label: string;
}

export function UploadBar({ share, height, label }: UploadBarProps) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div
      className="upload-bar"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <svg width="100%" height={height} aria-hidden="true" focusable="false">
        <rect className="upload-bar__all" width="100%" height={height} />
        <rect className="upload-bar__done" width={`${percent}%`} height={height} />
      </svg>
    </div>
  );
}

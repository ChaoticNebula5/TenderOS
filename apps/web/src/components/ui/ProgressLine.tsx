import "./ProgressLine.css";

// "1 of 4 reviewed" over a thin line (DESIGN.md, "Progress line"). The line is
// hidden from a screen reader, because the words say it. Its width is an SVG
// attribute: the Content Security Policy forbids inline styles.

interface ProgressLineProps {
  done: number;
  total: number;
  // "reviewed", "roles confirmed".
  word: string;
}

export function ProgressLine({ done, total, word }: ProgressLineProps) {
  return (
    <div className="progress-line">
      <p className="progress-line__words">
        <b>
          {done} of {total}
        </b>{" "}
        {word}
      </p>
      {total > 0 && (
        <svg
          className="progress-line__bar"
          width="100%"
          height="4"
          aria-hidden="true"
          focusable="false"
        >
          <rect className="progress-line__all" width="100%" height="4" />
          <rect className="progress-line__done" width={`${(done / total) * 100}%`} height="4" />
        </svg>
      )}
    </div>
  );
}

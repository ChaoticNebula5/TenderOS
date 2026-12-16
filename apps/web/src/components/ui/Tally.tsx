import "./Tally.css";

// How a list divides up: a bar with one segment for each part, and the same
// counts as text under it (DESIGN.md, "Tally and phase bar"). The bar is hidden
// from a screen reader, because the text says all of it.
//
// Widths are SVG attributes: the Content Security Policy forbids inline styles.

export interface TallyPart {
  label: string;
  count: number;
  tone: "amber" | "slate" | "alarm" | "neutral";
}

export function Tally({ parts }: { parts: readonly TallyPart[] }) {
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  const percent = (count: number) => `${(count / total) * 100}%`;
  const segments = parts
    .map((part, i) => ({
      ...part,
      before: parts.slice(0, i).reduce((sum, earlier) => sum + earlier.count, 0),
    }))
    .filter((part) => part.count > 0);

  return (
    <div className="tally">
      {total > 0 && (
        <svg className="tally__bar" width="100%" height="8" aria-hidden="true" focusable="false">
          {segments.map((part) => (
            // A box of the part's share; the rect in it leaves the 2px gap
            // (Tally.css), which an attribute cannot say. Its own width is for
            // a browser that takes none from the stylesheet: no gap there, but
            // a bar.
            <svg key={part.label} x={percent(part.before)} width={percent(part.count)} height="8">
              <rect
                className={`tally__segment tally__segment--${part.tone}`}
                width="100%"
                height="8"
              />
            </svg>
          ))}
        </svg>
      )}
      <p className="tally__counts">
        {parts.map((part) => (
          <span key={part.label}>
            <b className={`tally__count tally__count--${part.tone}`}>{part.count}</b> {part.label}
          </span>
        ))}
      </p>
    </div>
  );
}

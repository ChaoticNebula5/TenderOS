import "./PageStrip.css";

// A file's pages as a line: page 1 at the left end, the last at the right, and
// a mark on each page something came from (DESIGN.md, "Paper figure"). A band
// lies on a run of pages that gave nothing, and the page that is shown is
// taller.
//
// It is a picture of facts that are said in words beside it, so a screen reader
// is not told of it. The marks are one path however many pages there are, and
// 2px wide at every width: neighbours in a long file touch, and make a block.

interface PageStripProps {
  // Two pages or more; a file of one has nothing to show.
  count: number;
  marked: readonly number[];
  runs?: readonly { from: number; to: number }[];
  here?: number | null;
  // On the paper it has the paper's inks, which no theme changes.
  on?: "page" | "paper";
}

const NONE: readonly never[] = [];
// The box, in px. The page shown takes all of it, and a mark the lower part.
const HIGH = 17;
const MARK = 10;

export function PageStrip({
  count,
  marked,
  runs = NONE,
  here = null,
  on = "page",
}: PageStripProps) {
  if (count < 2) return null;
  const last = count - 1;
  const line = (page: number, high: number) => `M${page - 1} ${HIGH}V${HIGH - high}`;
  return (
    <span className={`page-strip page-strip--${on}`} aria-hidden="true">
      <svg viewBox={`0 0 ${last} ${HIGH}`} preserveAspectRatio="none" focusable="false">
        {runs.map(({ from, to }) => (
          <rect
            key={from}
            className="page-strip__run"
            x={from - 1}
            y={HIGH - MARK}
            width={to - from}
            height={MARK}
          />
        ))}
        <path className="page-strip__line" d={`M0 ${HIGH}H${last}`} />
        {marked.length > 0 && (
          <path className="page-strip__marks" d={marked.map((page) => line(page, MARK)).join("")} />
        )}
        {here !== null && <path className="page-strip__here" d={line(here, HIGH)} />}
      </svg>
    </span>
  );
}

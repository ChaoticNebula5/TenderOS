import "./FileBlock.css";

// A file drawn as a block of paper: one more sheet behind for every 25 pages,
// eight at most, so a 212-page tender looks heavier than a 4-page corrigendum
// (DESIGN.md, "Paper"). It stands beside the page count and never in place of
// it, so it is hidden from a screen reader. A file with no page count has one
// sheet.
//
// "workbook" has a grid in place of lines of text. "locked" is a file nobody
// can read yet: a dashed outline, a padlock, and no paper.

export type BlockLook = "text" | "workbook" | "locked";

// How far each sheet sits below and right of the one before it.
const STEP = 1.5;

function sheetsPath(behind: number): { outline: string; edges: string } {
  const far = behind * STEP;
  const outline = `M2 2H28L${28 + far} ${2 + far}V${36 + far}H${2 + far}L2 36Z`;
  if (behind === 0) return { outline, edges: "" };
  // The front sheet's own edge, then one for each sheet but the last, whose
  // edge is the outline.
  const edges = Array.from({ length: behind }, (_, at) => {
    if (at === 0) return "M28 2V36H2";
    const by = at * STEP;
    return `M${28 + by} ${2 + by}V${36 + by}H${2 + by}`;
  }).join("");
  return { outline, edges };
}

export function FileBlock({ behind, look }: { behind: number; look: BlockLook }) {
  const { outline, edges } = sheetsPath(behind);
  return (
    <svg
      className={`file-block file-block--${look}`}
      width="46"
      height="50"
      viewBox="0 0 46 50"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path className="file-block__sheets" d={outline} />
      {edges !== "" && look !== "locked" && <path className="file-block__edges" d={edges} />}
      {look === "text" && <path className="file-block__lines" d="M7 9h9M7 15h16M7 20h16M7 25h12" />}
      {look === "workbook" && (
        <path className="file-block__grid" d="M7 10h16M7 17h16M7 24h16M12.5 10v18M18 10v18" />
      )}
      {look === "locked" && (
        <path className="file-block__lock" d="M10 19h10v9H10zM12 19v-3a3 3 0 0 1 6 0v3" />
      )}
    </svg>
  );
}

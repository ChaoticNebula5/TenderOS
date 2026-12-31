import { useId } from "react";
import type { ReactNode } from "react";
import type { RequirementResponse } from "../api/client";
import { useArrowRows } from "../components/ui/useArrowRows";
import type { ArrowRows } from "../components/ui/useArrowRows";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import { headingId } from "../requirementList/rowIds";
import { isLive, nothingChecked } from "./rowWords";
import { ASIDE, sectionTitle } from "./sections";
import type { Section } from "./sections";
import "../requirementList/RequirementList.css";

// The requirements in their sections, as one Tab stop: the arrow keys run
// through every row on the page, across the headings, so 200 of them cost one
// press to get past.
//
// The page says what a row holds (`row`); this puts the headings over them and
// carries the keys.

interface RequirementListProps {
  sections: readonly Section[];
  openId: string | null;
  // The review still waits for somebody.
  open: boolean;
  myId: string | null;
  row: (
    one: RequirementResponse,
    keys: ReturnType<ArrowRows["propsOf"]>,
    underAside: boolean,
  ) => ReactNode;
  // After a press that brought other rows under the hand.
  held: HeldStillHandlers;
}

export function RequirementList({ sections, openId, open, myId, row, held }: RequirementListProps) {
  const id = useId();
  const ids = sections.flatMap(({ rows }) => rows.map((one) => one.id));
  const arrows = useArrowRows(ids, openId);
  return (
    <div
      role="group"
      aria-label="Requirements"
      aria-describedby={`${id}-keys`}
      // The harness checks that the list is one Tab stop (e2e/support/checks.ts).
      data-arrow-keys=""
      className="requirement-list"
      {...held}
      // Enter in the search brings focus to a row. Held a little long, it would
      // open that row too.
      onKeyDown={(event) => {
        const isRow = (event.target as Element).hasAttribute("data-arrow-row");
        if (isRow && event.key === "Enter" && event.repeat) event.preventDefault();
      }}
    >
      <p id={`${id}-keys`} className="visually-hidden">
        Use the up and down arrow keys to move between requirements.
      </p>
      {sections.map((section) => {
        const underAside = section.key === ASIDE;
        // One brought back stays here until the page is opened again.
        const aside = underAside ? section.rows.filter((one) => !isLive(one)).length : 0;
        return (
          <section key={section.key} aria-labelledby={headingId(section.key)}>
            {/* "Jump to" and "See all" put focus here. */}
            <h2 id={headingId(section.key)} tabIndex={-1}>
              {sectionTitle(section, { open, myId })}
            </h2>
            {aside > 0 && <p className="requirement-list__says">{nothingChecked(aside)}</p>}
            {/* "list" said again: Safari drops it from a list with no markers. */}
            <ul role="list">
              {section.rows.map((one) =>
                row(one, arrows.propsOf(one.id, ids.indexOf(one.id)), underAside),
              )}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

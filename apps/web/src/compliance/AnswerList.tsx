import { useId } from "react";
import type { ReactNode } from "react";
import { useArrowRows } from "../components/ui/useArrowRows";
import type { ArrowRows } from "../components/ui/useArrowRows";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import { headingId } from "../requirementList/rowIds";
import type { AnswerRow } from "./answers";
import { MET, isMetSection, metSays, metTitle, sectionTitle } from "./sections";
import type { Section, TitleOf } from "./sections";
import "../requirementList/RequirementList.css";
import "./AnswerList.css";

// The answers in their groups (sections.ts), as one Tab stop: the arrow keys run
// through every row on the page, across the headings. The met ones stand
// together under one heading, with a group for each thing they are about.
//
// The page says what a row holds (`row`); this puts the headings over them and
// carries the keys, as requirements/RequirementList.tsx does for the other page.

interface AnswerListProps {
  sections: readonly Section[];
  openId: string | null;
  titles: Omit<TitleOf, "isFirst">;
  // They search: the rows are those found.
  isFinding: boolean;
  row: (one: AnswerRow, keys: ReturnType<ArrowRows["propsOf"]>) => ReactNode;
  // Under the heading of the met ones: "Confirm all 34" (ConfirmAll.tsx).
  confirmAll: ReactNode;
  // After a press that brought other rows under the hand.
  held: HeldStillHandlers;
}

export function AnswerList({
  sections,
  openId,
  titles,
  isFinding,
  row,
  confirmAll,
  held,
}: AnswerListProps) {
  const id = useId();
  const ids = sections.flatMap(({ rows }) => rows.map((one) => one.id));
  const arrows = useArrowRows(ids, openId);
  const met = sections.filter(isMetSection);
  const metRows = met.flatMap(({ rows }) => rows);
  const says = metSays(metRows, { ...titles, isFinding });
  // "list" said again: Safari drops it from a list with no markers.
  const list = (rows: readonly AnswerRow[]) => (
    <ul role="list">{rows.map((one) => row(one, arrows.propsOf(one.id, ids.indexOf(one.id))))}</ul>
  );
  return (
    <div
      role="group"
      aria-label="Requirements and their answers"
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
      {sections
        .filter((section) => !isMetSection(section))
        .map((section, at) => (
          <section key={section.key} aria-labelledby={headingId(section.key)}>
            {/* "Jump to" and "See all" put focus here. */}
            <h2 id={headingId(section.key)} tabIndex={-1}>
              {sectionTitle(section, { ...titles, isFirst: at === 0 })}
            </h2>
            {list(section.rows)}
          </section>
        ))}
      {met.length > 0 && (
        <section aria-labelledby={headingId(MET)}>
          <h2 id={headingId(MET)} tabIndex={-1}>
            {metTitle(metRows, { ...titles, isFinding })}
          </h2>
          {says !== null && <p className="requirement-list__says">{says}</p>}
          {confirmAll}
          <div className="answers__met">
            {met.map((section) => (
              <section key={section.key} aria-labelledby={headingId(section.key)}>
                <h3 id={headingId(section.key)} tabIndex={-1}>
                  {sectionTitle(section, { ...titles, isFirst: false })}
                </h3>
                {list(section.rows)}
              </section>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

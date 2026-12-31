import { capital, countWord } from "../home/homeWords";
import { groupName, groupOf, groupRank } from "../requirementList/groups";
import type { JumpLine } from "../requirementList/JumpTo";
import { headingId } from "../requirementList/rowIds";
import { placeRows, sectionsOf, useStillPlaces } from "../requirementList/stillSections";
import type { Section as SectionOf } from "../requirementList/stillSections";
import { blocksSignOff, isAgain, isMetIn, needsPerson } from "./answers";
import type { AnswerMode, AnswerRow } from "./answers";
import { isMine } from "./answerWords";
import type { Reader } from "./answerWords";

// The list in its groups, by what an answer costs the bid: those that need a
// person again, those not checked, those that block the sign-off, those that
// need a look and block nothing, then the met ones by what they are about. It is
// put in order once and keeps still (requirementList/stillSections.ts), so a
// group can hold a row that has been settled since: its heading then counts
// only those it is still true of.

export type Section = SectionOf<AnswerRow>;

const AGAIN = "again";
const UNCHECKED = "unchecked";
const BLOCKS = "blocks";
const OTHER = "other";
// On a list that is kept: whatever is not met with proof.
const NOT_MET = "not_met";
const ORDER = [AGAIN, UNCHECKED, BLOCKS, OTHER, NOT_MET];

// The met ones stand together under one heading, "met", and each of their
// groups is a section: "met-security".
export const MET = "met";
const metKey = (category: string) => `${MET}-${category}`;
export const isMetSection = ({ key }: { key: string }) => key.startsWith(`${MET}-`);
const categoryOf = (key: string) => key.slice(MET.length + 1);

export function sectionOf(row: AnswerRow, mode: AnswerMode): string {
  if (isMetIn(row, mode)) return metKey(groupOf(row.one.category));
  if (mode === "kept") return NOT_MET;
  if (row.entry === null) return UNCHECKED;
  if (isAgain(row)) return AGAIN;
  return blocksSignOff(row) ? BLOCKS : OTHER;
}

const sectionRank = (key: string): number =>
  isMetSection({ key }) ? ORDER.length + groupRank(categoryOf(key)) : ORDER.indexOf(key);

// `order` is another number when the list is another list: TenderOS has checked
// it again (useCompliancePage.ts).
export function useSections(
  all: readonly AnswerRow[],
  { mode, order }: { mode: AnswerMode; order: number },
): Section[] {
  const places = useStillPlaces(`${order} ${mode === "kept"}`, (before) =>
    placeRows(before, all, {
      sectionOf: (row) => sectionOf(row, mode),
      sectionRank,
      // In every group the order of the Requirements page.
      rankWithin: (row) => groupRank(row.one.category),
    }),
  );
  return sectionsOf(places, all, sectionRank);
}

// Those that block stand at the top of the page.
export const isBlocksFirst = (sections: readonly Section[]) => sections[0]?.key === BLOCKS;

// ------------------------------------------------------------ their headings

export interface TitleOf {
  mode: AnswerMode;
  // The review waits for somebody.
  isOpen: boolean;
  // It is the first group on the page.
  isFirst: boolean;
  reader: Reader;
}

const Word = (count: number) => capital(countWord(count));

export function sectionTitle({ key, rows }: Section, facts: TitleOf): string {
  if (isMetSection({ key })) return groupName(categoryOf(key));
  const one = rows.length === 1;
  const say = (single: string, several: string) => (one ? single : several);
  switch (key) {
    case NOT_MET:
      return say("This one is not met with proof", "These are not met with proof");
    case UNCHECKED:
      return rows.some(({ entry }) => entry === null)
        ? "Not checked yet"
        : say("TenderOS has checked this one", "TenderOS has checked these");
    case BLOCKS:
      return blocksTitle(rows);
    case AGAIN:
      if (!rows.some(isAgain)) return settledTitle(rows, facts.reader);
      return say("Look at this one again", "Look at these again");
    default: {
      if (!rows.some(needsPerson)) return settledTitle(rows, facts.reader);
      if (!facts.isOpen) return say("This one still needs a look", "These still need a look");
      const too = facts.isFirst ? "" : " too";
      return say(`Look at this one${too}`, `Look at these${too}`);
    }
  }
}

function blocksTitle(rows: readonly AnswerRow[]): string {
  const one = rows.length === 1;
  const left = rows.filter(blocksSignOff);
  if (left.length === 0) return one ? "This one blocks nothing now" : "These block nothing now";
  // Somebody has said yes to one, and nobody has to look at any.
  const isStill = !rows.some(needsPerson) && left.some(({ entry }) => entry?.human_approved);
  const still = isStill ? "still " : "";
  if (one) return `This one ${still}blocks the sign-off`;
  if (left.length === rows.length) return `These ${still}block the sign-off`;
  return `${Word(left.length)} of these ${still}${left.length === 1 ? "blocks" : "block"} the sign-off`;
}

function settledTitle(rows: readonly AnswerRow[], reader: Reader): string {
  const one = rows.length === 1;
  if (rows.every(({ entry }) => isMine(entry?.last_decision ?? null, reader))) {
    return one ? "You settled this one" : "You settled these";
  }
  return one ? "This one is settled" : "These are settled";
}

// ------------------------------------------------------------ the met ones

// Over all of their groups. While they search, the rows there are those found,
// and their number would be read as how many are met.
export function metTitle(
  rows: readonly AnswerRow[],
  { mode, isFinding }: { mode: AnswerMode; isFinding: boolean },
): string {
  if (isFinding) return "Met, each with proof";
  const count = rows.filter((row) => isMetIn(row, mode)).length;
  if (count === 0) return rows.length === 1 ? "This one was met" : "These were met";
  return count === 1 ? "One met, with proof" : `${Word(count)} met, each with proof`;
}

// ------------------------------------------------------------ "Jump to"

// The headings as they stand on the page: each group, then the met ones as one,
// and what they are about.
export function jumpLines(
  sections: readonly Section[],
  titles: Omit<TitleOf, "isFirst">,
): JumpLine[] {
  const line = (section: Section, at: number): JumpLine => ({
    id: headingId(section.key),
    words: sectionTitle(section, { ...titles, isFirst: at === 0 }),
    count: section.rows.length,
  });
  const met = sections.filter(isMetSection);
  const lines = sections.filter((section) => !isMetSection(section)).map(line);
  if (met.length === 0) return lines;
  const count = met.reduce((sum, { rows }) => sum + rows.length, 0);
  // Its heading says how many, and here the number stands at the line's end.
  return [...lines, { id: headingId(MET), words: "Met, each with proof", count }, ...met.map(line)];
}

// ------------------------------------------------------------ who confirmed them

// Whether anybody has said yes to them. Nothing while they search, and nothing
// on a list that nobody can confirm any more.
export function metSays(
  rows: readonly AnswerRow[],
  { mode, isFinding, reader }: { mode: AnswerMode; isFinding: boolean; reader: Reader },
): string | null {
  const met = rows.filter((row) => isMetIn(row, mode));
  if (mode === "kept" || isFinding || met.length === 0) return null;
  const left = met.filter(({ entry }) => !entry!.human_approved);
  const one = met.length === 1;
  if (left.length === 0) {
    const byMe = met.every(({ entry }) => isMine(entry!.last_decision, reader));
    if (byMe) return one ? "You confirmed this one." : "You confirmed all of these.";
    return one ? "This one is confirmed." : "All of these are confirmed.";
  }
  if (left.length === met.length) {
    return one
      ? "Nobody has confirmed this one yet. Open it to see its proof."
      : "Nobody has confirmed these yet. Open one to see its proof.";
  }
  return left.length === 1
    ? "One of these is not confirmed yet. Open it to see its proof."
    : `${Word(left.length)} of these are not confirmed yet. Open one to see its proof.`;
}

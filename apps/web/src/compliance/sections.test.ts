import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { AnswerMode } from "./answers";
import {
  isBlocksFirst,
  isMetSection,
  jumpLines,
  metSays,
  metTitle,
  sectionTitle,
  useSections,
} from "./sections";
import type { Section } from "./sections";
import {
  ACCOUNTS,
  LATEST_ONLY,
  READER,
  VIKRAM,
  answered,
  closed,
  confirmed,
  met,
  openedAgain,
  paper,
  reworded,
  rowsFrom,
  unchecked,
  withoutProof,
} from "./testCompliance";
import type { Pair } from "./testCompliance";

// Which group each answer stands in, in which order, that a row keeps its place
// when it is settled, and what the headings say then.

const OPTIONAL = { mandatory: false };
const notMet = (code: string, one = {}) => answered(code, "non_compliant", {}, one);
const partly = (code: string) => answered(code, "partially_compliant");
const again = (code: string) => openedAgain(code, "fully_compliant");

const sectionsOf = (pairs: Pair[], mode: AnswerMode = "change") =>
  renderHook(() => useSections(rowsFrom(pairs, mode), { mode, order: 0 })).result.current;

const facts = { mode: "change" as AnswerMode, isOpen: true, reader: READER };
const titlesOf = (sections: readonly Section[], more: Partial<typeof facts> = {}) =>
  sections.map((section, at) => sectionTitle(section, { ...facts, ...more, isFirst: at === 0 }));
const list = (sections: readonly Section[]) =>
  sections.map(({ rows }, at) => [
    titlesOf(sections)[at],
    ...rows.map(({ display_code }) => display_code),
  ]);

describe("the groups", () => {
  it("goes by what an answer costs the bid, then the met ones by what they are about", () => {
    const pairs = [
      answered("SEC-001"),
      answered("ELIG-001"),
      partly("EXP-001"),
      notMet("SEC-002"),
      notMet("ELIG-002"),
      unchecked("TECH-001"),
      again("COM-001"),
      withoutProof(answered("STAFF-001")),
    ];
    expect(list(sectionsOf(pairs))).toEqual([
      ["Look at this one again", "COM-001"],
      ["Not checked yet", "TECH-001"],
      // The Requirements page's order, and a met one whose proof ran out.
      ["These block the sign-off", "ELIG-002", "STAFF-001", "SEC-002"],
      ["Look at this one too", "EXP-001"],
      ["Who may bid", "ELIG-001"],
      ["Security", "SEC-001"],
    ]);
  });

  it("has two of them where nobody can answer any more", () => {
    const pairs = [answered("SEC-001"), notMet("ELIG-002"), unchecked("TECH-001"), again("EXP-1")];
    const sections = sectionsOf(pairs, "kept");
    expect(titlesOf(sections, { mode: "kept" })).toEqual([
      "These are not met with proof",
      "What you have done before",
      "Security",
    ]);
    expect(sections[0].rows.map(({ display_code }) => display_code)).toEqual([
      "ELIG-002",
      "TECH-001",
    ]);
  });

  it("knows whether those that block are the first on the page", () => {
    expect(isBlocksFirst(sectionsOf([notMet("A-1"), partly("A-2")]))).toBe(true);
    expect(isBlocksFirst(sectionsOf([notMet("A-1"), again("A-2")]))).toBe(false);
    expect(isBlocksFirst(sectionsOf([]))).toBe(false);
  });
});

describe("a list that keeps still", () => {
  const start = [notMet("ELIG-001"), notMet("SEC-001"), partly("EXP-001"), ...met(2)];

  function still(pairs: Pair[], order = 0) {
    return renderHook(
      (props: { pairs: Pair[]; order: number }) =>
        useSections(rowsFrom(props.pairs), { mode: "change", order: props.order }),
      { initialProps: { pairs, order } },
    );
  }

  it("leaves a settled row where it was, and changes only the headings", () => {
    const { result, rerender } = still(start);
    const before = list(result.current).map(([, ...codes]) => codes);
    // One is met now, one is confirmed as it was.
    rerender({
      pairs: [
        confirmed(answered("ELIG-001")),
        confirmed(notMet("SEC-001")),
        confirmed(partly("EXP-001")),
        ...met(2),
      ],
      order: 0,
    });
    expect(list(result.current).map(([, ...codes]) => codes)).toEqual(before);
    expect(titlesOf(result.current)).toEqual([
      "One of these still blocks the sign-off",
      "You settled this one",
      "The work itself",
    ]);
  });

  it("leaves a met one that a person changed to 'not met' in its group too", () => {
    const { result, rerender } = still(start);
    rerender({
      pairs: [...start.slice(0, 3), confirmed(notMet("TECH-001")), ...met(2).slice(1)],
      order: 0,
    });
    const last = result.current.at(-1)!;
    expect(last.rows.map(({ display_code }) => display_code)).toEqual(["TECH-001", "TECH-002"]);
    expect(metTitle(last.rows, { mode: "change", isFinding: false })).toBe("One met, with proof");
  });

  it("is put in order again when TenderOS has checked every requirement again", () => {
    const { result, rerender } = still(start);
    rerender({ pairs: [answered("ELIG-001"), ...start.slice(1)], order: 1 });
    expect(list(result.current)[0]).toEqual(["This one blocks the sign-off", "SEC-001"]);
  });
});

// Those that are closed to this person, and need one: somebody else's to answer.
describe("those that wait for somebody else", () => {
  const pairs = [
    answered("SEC-001"),
    closed(answered("ELIG-001")),
    closed(partly("EXP-001")),
    closed(notMet("SEC-002")),
    notMet("ELIG-002"),
    partly("EXP-002"),
    closed(again("COM-001"), paper(ACCOUNTS, LATEST_ONLY)),
    unchecked("TECH-001"),
  ];

  it("have a group of their own, after the reader's and before the met ones", () => {
    expect(list(sectionsOf(pairs))).toEqual([
      ["Not checked yet", "TECH-001"],
      ["This one blocks the sign-off", "ELIG-002"],
      ["Look at this one too", "EXP-002"],
      // Whatever each of them costs the bid, and whatever it needs a person for.
      ["These wait for somebody else", "EXP-001", "COM-001", "SEC-002"],
      // Met, and nobody has to look at it.
      ["Who may bid", "ELIG-001"],
      ["Security", "SEC-001"],
    ]);
  });

  it("stand with the others for somebody who answers none of them, and on a list that is kept", () => {
    const keys = (mode: AnswerMode) => sectionsOf(pairs, mode).map(({ key }) => key);
    expect(keys("look")).not.toContain("waits");
    expect(keys("look")[0]).toBe("again");
    expect(keys("kept")[0]).toBe("not_met");
    expect(keys("kept")).not.toContain("waits");
  });

  // The api closes an answer as soon as a paper's kind is corrected, and the list does
  // not jump for it.
  it("a row that is closed while it is open stays where it is, and the heading is true of it", () => {
    const start = [notMet("ELIG-001"), again("COM-001"), partly("EXP-001"), ...met(1)];
    const { result, rerender } = renderHook(
      (props: { pairs: Pair[] }) =>
        useSections(rowsFrom(props.pairs), { mode: "change", order: 0 }),
      { initialProps: { pairs: start } },
    );
    const codes = () => list(result.current).map(([, ...each]) => each);
    const before = codes();
    expect(before).toEqual([["COM-001"], ["ELIG-001"], ["EXP-001"], ["TECH-001"]]);
    rerender({ pairs: start.map((pair) => closed(pair)) });
    expect(codes()).toEqual(before);
    expect(titlesOf(result.current)).toEqual([
      "This one waits for somebody else",
      // What it costs the bid is as true as it was.
      "This one blocks the sign-off",
      "This one waits for somebody else",
      "The work itself",
    ]);
  });
});

describe("a heading is true of every row under it", () => {
  const section = (key: string, pairs: Pair[]): Section => ({ key, rows: rowsFrom(pairs) });
  const title = (
    key: string,
    pairs: Pair[],
    more: Partial<typeof facts> & { isFirst?: boolean } = {},
  ) => sectionTitle(section(key, pairs), { ...facts, isFirst: false, ...more });

  it("of those that wait for somebody else", () => {
    const shut = (code: string) => closed(notMet(code));
    const settled = (code: string) => closed(confirmed(notMet(code), VIKRAM));
    expect(title("waits", [shut("A-1")])).toBe("This one waits for somebody else");
    expect(title("waits", [shut("A-1"), shut("A-2")])).toBe("These wait for somebody else");
    expect(title("waits", [shut("A-1"), settled("A-2")])).toBe(
      "One of these waits for somebody else",
    );
    expect(title("waits", [shut("A-1"), shut("A-2"), settled("A-3")])).toBe(
      "Two of these wait for somebody else",
    );
    expect(title("waits", [settled("A-1"), settled("A-2")])).toBe("These are settled");
    expect(title("waits", [settled("A-1")])).toBe("This one is settled");
    // A paper's kind was corrected the other way, and they can answer it now.
    expect(title("waits", [notMet("A-1")])).toBe("Look at this one too");
    expect(title("waits", [notMet("A-1")], { isOpen: false })).toBe("This one still needs a look");
  });

  it("of a group of theirs in which some were closed since", () => {
    expect(title("other", [partly("A-1"), closed(partly("A-2"))])).toBe("Look at these too");
    expect(title("other", [confirmed(partly("A-1")), closed(partly("A-2"))])).toBe(
      "One of these waits for somebody else",
    );
    expect(title("again", [again("A-1"), closed(again("A-2"))])).toBe("Look at these again");
    expect(title("again", [closed(again("A-1")), closed(again("A-2"))])).toBe(
      "These wait for somebody else",
    );
    // To somebody who only looks, each of them waits for a person, as before.
    expect(title("other", [closed(partly("A-1"))], { mode: "look" })).toBe("Look at this one too");
    expect(title("again", [closed(again("A-1"))], { mode: "look" })).toBe("Look at this one again");
  });

  it("of those that block", () => {
    const settled = (code: string) => confirmed(notMet(code));
    const free = (code: string) => confirmed(answered(code));
    expect(title("blocks", [notMet("A-1")])).toBe("This one blocks the sign-off");
    expect(title("blocks", [notMet("A-1"), settled("A-2")])).toBe("These block the sign-off");
    expect(title("blocks", [settled("A-1"), settled("A-2")])).toBe(
      "These still block the sign-off",
    );
    expect(title("blocks", [settled("A-1")])).toBe("This one still blocks the sign-off");
    expect(title("blocks", [settled("A-1"), settled("A-2"), free("A-3")])).toBe(
      "Two of these still block the sign-off",
    );
    expect(title("blocks", [notMet("A-1"), notMet("A-2"), free("A-3")])).toBe(
      "Two of these block the sign-off",
    );
    expect(title("blocks", [free("A-1")])).toBe("This one blocks nothing now");
    expect(title("blocks", [free("A-1"), free("A-2")])).toBe("These block nothing now");
    // Nobody has said yes to it: its proof ran out by itself.
    expect(title("blocks", [withoutProof(answered("A-1"))])).toBe("This one blocks the sign-off");
  });

  it("of those that need a look and block nothing", () => {
    expect(title("other", [partly("A-1")], { isFirst: true })).toBe("Look at this one");
    expect(title("other", [partly("A-1"), notMet("A-2", OPTIONAL)])).toBe("Look at these too");
    expect(title("other", [confirmed(partly("A-1")), confirmed(partly("A-2"))])).toBe(
      "You settled these",
    );
    expect(title("other", [confirmed(partly("A-1"), VIKRAM)])).toBe("This one is settled");
    expect(title("other", [confirmed(partly("A-1"), VIKRAM), confirmed(partly("A-2"))])).toBe(
      "These are settled",
    );
    // The review is over.
    expect(title("other", [partly("A-1")], { isOpen: false })).toBe("This one still needs a look");
    expect(title("other", [partly("A-1"), partly("A-2")], { isOpen: false })).toBe(
      "These still need a look",
    );
  });

  it("of those to look at again, and those not checked", () => {
    expect(title("again", [again("A-1"), reworded(answered("A-2"))])).toBe("Look at these again");
    expect(title("again", [confirmed(answered("A-1"))])).toBe("You settled this one");
    expect(title("unchecked", [unchecked("A-1"), answered("A-2")])).toBe("Not checked yet");
    expect(title("unchecked", [answered("A-1")])).toBe("TenderOS has checked this one");
    expect(title("unchecked", [answered("A-1"), notMet("A-2")])).toBe("TenderOS has checked these");
  });
});

describe("the met ones", () => {
  const says = (pairs: Pair[], more: { mode?: AnswerMode; isFinding?: boolean } = {}) =>
    metSays(rowsFrom(pairs), { mode: "change", isFinding: false, reader: READER, ...more });
  const heading = (pairs: Pair[], isFinding = false) =>
    metTitle(rowsFrom(pairs), { mode: "change", isFinding });

  it("counts only those that are met now", () => {
    expect(heading(met(34))).toBe("34 met, each with proof");
    expect(heading(met(1))).toBe("One met, with proof");
    expect(heading([...met(3), confirmed(notMet("A-1"))])).toBe("Three met, each with proof");
    expect(heading([withoutProof(answered("A-1"))])).toBe("This one was met");
    expect(heading([notMet("A-1"), notMet("A-2")])).toBe("These were met");
    // The rows are those found then, and not all of them.
    expect(heading(met(3), true)).toBe("Met, each with proof");
  });

  it("says whether anybody has confirmed them", () => {
    const yes = (count: number, by?: typeof VIKRAM) =>
      met(count, "ELIG").map((one) => confirmed(one, by));
    expect(says(met(3))).toBe("Nobody has confirmed these yet. Open one to see its proof.");
    expect(says(met(1))).toBe("Nobody has confirmed this one yet. Open it to see its proof.");
    expect(says([...met(12), ...yes(2)])).toBe(
      "12 of these are not confirmed yet. Open one to see its proof.",
    );
    expect(says([...met(1), ...yes(2)])).toBe(
      "One of these is not confirmed yet. Open it to see its proof.",
    );
    expect(says(yes(3))).toBe("You confirmed all of these.");
    expect(says(yes(1))).toBe("You confirmed this one.");
    // From the answers themselves, and never from the review.
    expect(says([...yes(2), ...met(1, "SEC").map((one) => confirmed(one, VIKRAM))])).toBe(
      "All of these are confirmed.",
    );
    expect(says(yes(1, VIKRAM))).toBe("This one is confirmed.");
  });

  it("says how many of them somebody else has to confirm, and why", () => {
    const shut = (code: string, ...papers: Parameters<typeof closed>[1][]) =>
      closed(answered(code), ...papers);
    const READ = "TenderOS read a paper for";
    const CANNOT = "that your role cannot open.";
    expect(says([...met(12), shut("A-1"), shut("A-2")])).toBe(
      `Nobody has confirmed these yet. Open one to see its proof. Two of them wait for somebody else: ${READ} them ${CANNOT}`,
    );
    expect(says([...met(12), shut("A-1")])).toBe(
      `Nobody has confirmed these yet. Open one to see its proof. One of them waits for somebody else: ${READ} it ${CANNOT}`,
    );
    expect(says([shut("A-1"), shut("A-2", paper("Tax return"))])).toBe(
      `Nobody has confirmed these yet. Open one to see its proof. They wait for somebody else: TenderOS read papers for them ${CANNOT}`,
    );
    expect(says([shut("A-1")])).toBe(
      `Nobody has confirmed this one yet. Open it to see its proof. It waits for somebody else: ${READ} it ${CANNOT}`,
    );
    expect(says([confirmed(answered("A-1")), confirmed(answered("A-2")), shut("A-3")])).toBe(
      `One of these is not confirmed yet. Open it to see its proof. It waits for somebody else: ${READ} it ${CANNOT}`,
    );
    // One that somebody has confirmed waits for nobody.
    expect(says([...met(2), closed(confirmed(answered("A-1"), VIKRAM))])).toBe(
      "Two of these are not confirmed yet. Open one to see its proof.",
    );
    // Somebody who only looks confirms none of them.
    expect(says([...met(2), shut("A-1")], { mode: "look" })).toBe(
      "Nobody has confirmed these yet. Open one to see its proof.",
    );
  });

  it("says nothing of it while they search, nor where nobody can confirm any more", () => {
    expect(says(met(3), { isFinding: true })).toBeNull();
    expect(says(met(3), { mode: "kept" })).toBeNull();
    expect(says([notMet("A-1")])).toBeNull();
  });
});

describe("the lines of 'Jump to'", () => {
  it("has the headings of the page, the met ones as one line and under it their groups", () => {
    const sections = sectionsOf([
      notMet("ELIG-001"),
      partly("EXP-001"),
      ...met(3),
      answered("SEC-1"),
    ]);
    expect(jumpLines(sections, facts).map(({ words, count }) => `${words}: ${count}`)).toEqual([
      "This one blocks the sign-off: 1",
      "Look at this one too: 1",
      "Met, each with proof: 4",
      "The work itself: 3",
      "Security: 1",
    ]);
    const ids = jumpLines(sections, facts).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has none of the met ones when there is none", () => {
    const sections = sectionsOf([notMet("ELIG-001")]);
    expect(sections.some(isMetSection)).toBe(false);
    expect(jumpLines(sections, facts)).toHaveLength(1);
  });
});

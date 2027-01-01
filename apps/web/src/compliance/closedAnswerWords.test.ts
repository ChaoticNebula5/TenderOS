import { describe, expect, it } from "vitest";

import type { RolePermissionsResponse } from "../api/client";
import { answerButtons } from "./answerButtons";
import type { AnswerMode } from "./answers";
import {
  closedLatest,
  closedOwn,
  closedReason,
  closedToStart,
  readForThem,
  whoAnswers,
  whoCan,
  whoCannot,
  whoInstead,
} from "./closedAnswerWords";
import {
  ACCOUNTS,
  CITED,
  GUARANTEE,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  READER,
  ROLES,
  VIKRAM,
  WHO_ANSWERS,
  WHO_READS,
  answered,
  changed,
  closed,
  confirmed,
  openedAgain,
  paper,
  reworded,
  rowOf,
  rowsFrom,
  unchecked,
  withoutProof,
  wroteAfter,
} from "./testCompliance";
import type { Pair } from "./testCompliance";

// The sentences that stand in place of a closed reason, for one paper and for
// several, for one answer and for several, and who is named in them. Where each of
// them goes in a row is in rowWords.test.ts, and in the title in titleWords.test.ts.

const notMet = (code: string) => answered(code, "non_compliant");
const TWO = [paper(ACCOUNTS), paper(GUARANTEE)];
const BOTH = `${ACCOUNTS} and ${GUARANTEE}`;

describe("why an answer is closed", () => {
  const reason = (pair: Pair) => closedReason(pair.entry!, READER);

  it.each<[string, Pair, string]>([
    [
      "a paper is among its proof",
      closed(notMet("A-1"), paper(ACCOUNTS, CITED)),
      `This answer rests on ${ACCOUNTS}, which your role cannot open.`,
    ],
    // What it rests on is said of the cited ones alone.
    [
      "one is among its proof, and one was only read",
      closed(notMet("A-1"), paper(ACCOUNTS, CITED), paper(GUARANTEE)),
      `This answer rests on ${ACCOUNTS}, which your role cannot open.`,
    ],
    [
      "one was only read",
      closed(notMet("A-1")),
      `TenderOS read ${ACCOUNTS} for this answer, and your role cannot open it.`,
    ],
    [
      "two were only read",
      closed(notMet("A-1"), ...TWO),
      `TenderOS read ${BOTH} for this answer, and your role cannot open them.`,
    ],
    [
      "a person's",
      closed(changed("A-1", "fully_compliant", { by: VIKRAM }), paper(ACCOUNTS, CITED)),
      `Vikram Menon's reason may mention ${ACCOUNTS}, which your role cannot open.`,
    ],
    [
      "their own, from before the paper's kind was corrected",
      closed(changed("A-1", "fully_compliant"), ...TWO),
      `Your reason may mention ${BOTH}, which your role cannot open.`,
    ],
  ])("%s", (_name, pair, words) => {
    expect(reason(pair)).toBe(words);
  });

  it("names for each side the papers of that side", () => {
    const { entry } = closed(
      openedAgain("A-1", "fully_compliant", { by: VIKRAM }),
      paper(ACCOUNTS, LATEST_ONLY),
      paper(GUARANTEE, IN_EFFECT_ONLY),
    );
    expect(closedReason(entry!, READER)).toContain(`may mention ${GUARANTEE}, which`);
    expect(closedLatest(entry!)).toBe(
      `It read ${ACCOUNTS} for that, and your role cannot open it.`,
    );
    expect(closedOwn(entry!)).toBe(
      `TenderOS read ${ACCOUNTS} for its own answer, and your role cannot open it.`,
    );
    const two = closed(openedAgain("A-1", "fully_compliant"), ...TWO).entry!;
    expect(closedLatest(two)).toBe(`It read ${BOTH} for that, and your role cannot open them.`);
    expect(closedOwn(two)).toMatch(/and your role cannot open them\.$/);
  });
});

describe("who can do what this person cannot", () => {
  const instead = (
    pair: Pair,
    mode: AnswerMode = "change",
    roles: RolePermissionsResponse[] | null = ROLES,
  ) => {
    const row = rowOf(pair, mode);
    const facts = { mayAdd: true, trace: null, failed: false, reader: READER };
    const offered = mode === "change" ? answerButtons(row, facts).map(({ act }) => act) : [];
    return whoInstead(row, mode, { roles, reader: READER, offered });
  };

  it("an answer that needs a person: who can answer it", () => {
    expect(instead(closed(notMet("A-1")))).toBe(
      `Somebody else has to answer this one. ${WHO_ANSWERS} can.`,
    );
    expect(instead(closed(reworded(answered("A-1"))))).toBe(
      `Somebody else has to answer this one. ${WHO_ANSWERS} can.`,
    );
  });

  it("one that is met and nobody has confirmed: who can confirm it", () => {
    expect(instead(closed(answered("A-1")))).toBe(
      `Somebody else has to confirm this one. ${WHO_ANSWERS} can.`,
    );
    // It is settled, and only why is not theirs to read.
    expect(instead(closed(confirmed(answered("A-1"), VIKRAM)))).toBe(`${WHO_READS} can read why.`);
  });

  // Of two answers they can read one, and the api lets them keep or take that one.
  it("one with a side they can read says what they can do with that", () => {
    const both = "Anything else takes somebody who can read both: a bid manager, an approver or";
    const again = (by?: typeof VIKRAM) => openedAgain("A-1", "fully_compliant", { by });
    expect(instead(closed(again(), paper(ACCOUNTS, LATEST_ONLY)))).toBe(
      `You can keep your answer. ${both} an admin.`,
    );
    expect(instead(closed(again(VIKRAM), paper(ACCOUNTS, LATEST_ONLY)))).toBe(
      `You can keep this answer. ${both} an admin.`,
    );
    expect(instead(closed(again(VIKRAM), paper(ACCOUNTS, IN_EFFECT_ONLY)))).toBe(
      `You can take TenderOS's answer. ${both} an admin.`,
    );
    expect(instead(closed(again(VIKRAM)))).toBe(
      `Somebody else has to answer this one. ${WHO_ANSWERS} can.`,
    );
  });

  // A commercial reviewer opens the accounts, and may not answer: two lists.
  it("somebody who only looks: who can read why", () => {
    for (const mode of ["look", "kept"] as const) {
      expect(instead(closed(notMet("A-1")), mode)).toBe(`${WHO_READS} can read why.`);
    }
    // The page has its own words for why, and everybody reads the same.
    expect(instead(closed(withoutProof(answered("A-1"))), "look")).toBeNull();
  });

  it("nothing of an answer they can read, nor of one that is not there", () => {
    expect(instead(notMet("A-1"))).toBeNull();
    expect(instead(wroteAfter(notMet("A-1")))).toBeNull();
    expect(instead(unchecked("A-1"))).toBeNull();
  });

  // TenderOS answered the older words, and that answer is on nobody's page. So there
  // is no reason that somebody else can read.
  it("nor where the side that is closed is one that nobody is shown", () => {
    const after = (answers: boolean) =>
      closed(
        reworded(changed("A-1", "fully_compliant"), { answers }),
        paper(ACCOUNTS, LATEST_ONLY),
      );
    expect(instead(after(false), "look")).toBeNull();
    expect(instead(after(true), "look")).toBe(`${WHO_READS} can read why.`);
  });

  it("names nobody while the role table is not to hand", () => {
    expect(instead(closed(notMet("A-1")), "change", null)).toBe(
      "Somebody else has to answer this one.",
    );
    expect(instead(closed(answered("A-1")), "change", null)).toBe(
      "Somebody else has to confirm this one.",
    );
    const half = closed(openedAgain("A-1", "fully_compliant"), paper(ACCOUNTS, LATEST_ONLY));
    expect(instead(half, "change", null)).toBe(
      "You can keep your answer. Anything else takes somebody who can read both.",
    );
    expect(instead(closed(notMet("A-1")), "look", null)).toBeNull();
    expect(whoAnswers(null)).toBeNull();
    expect(whoCan(null, "answer")).toBe("");
  });

  // The day a company's admin gives another role the papers, the words follow.
  it("goes by the api's role table and by no list of its own", () => {
    const more = ROLES.map((one) =>
      one.role === "solution_architect"
        ? { ...one, actions: [...one.actions, "view_money_papers" as const] }
        : one,
    );
    expect(whoAnswers(more)).toBe("A bid manager, a solution architect, an approver or an admin");
  });
});

describe("to somebody who can read it: who cannot", () => {
  const says = (
    pair: Pair,
    mode: AnswerMode = "change",
    roles: RolePermissionsResponse[] | null = ROLES,
  ) => whoCannot(rowOf(pair, mode), mode, roles);

  it("on an answer that nobody has confirmed", () => {
    expect(says(wroteAfter(notMet("A-1")))).toBe(
      `TenderOS read ${ACCOUNTS} for this answer. A solution architect cannot open it, and so cannot confirm this.`,
    );
    expect(says(wroteAfter(answered("A-1"), ...TWO))).toBe(
      `TenderOS read ${BOTH} for this answer. A solution architect cannot open them, and so cannot confirm this.`,
    );
  });

  it("and on no other", () => {
    expect(says(notMet("A-1"))).toBeNull();
    expect(says(wroteAfter(confirmed(notMet("A-1"))))).toBeNull();
    expect(says(wroteAfter(notMet("A-1")), "kept")).toBeNull();
    expect(says(unchecked("A-1"))).toBeNull();
    // To somebody who cannot open them it is said the other way round.
    expect(says(closed(notMet("A-1")))).toBeNull();
  });

  it("nor where there is no such role, or the table is not to hand", () => {
    const all = ROLES.filter(({ role }) => role !== "solution_architect");
    expect(says(wroteAfter(notMet("A-1")), "change", all)).toBeNull();
    expect(says(wroteAfter(notMet("A-1")), "change", null)).toBeNull();
  });
});

describe("of several answers together", () => {
  const two = (...papers: Parameters<typeof closed>[1][]) => [
    closed(notMet("A-1"), papers[0]),
    closed(notMet("A-2"), papers[1]),
  ];

  // The papers are counted, and not the answers: one paper can be behind both.
  it.each<[string, Pair[], string]>([
    ["one answer, one paper", [closed(notMet("A-1"))], "a paper for it"],
    ["one answer, two papers", [closed(notMet("A-1"), ...TWO)], "papers for it"],
    ["two answers, one paper", two(paper(), paper()), "a paper for them"],
    ["two answers, two papers", two(paper(ACCOUNTS), paper(GUARANTEE)), "papers for them"],
  ])("%s", (_name, pairs, words) => {
    expect(readForThem(rowsFrom(pairs))).toBe(`TenderOS read ${words} that your role cannot open`);
  });
});

describe("on the Bid page", () => {
  it("of the one to start with", () => {
    expect(closedToStart(closed(notMet("A-1")).entry!)).toBe(
      `TenderOS read ${ACCOUNTS} for it, and your role cannot open it.`,
    );
    expect(closedToStart(closed(notMet("A-1"), ...TWO).entry!)).toBe(
      `TenderOS read ${BOTH} for it, and your role cannot open them.`,
    );
    expect(whoCan(ROLES, "answer")).toBe(` ${WHO_ANSWERS} can answer it.`);
    expect(whoCan(ROLES, "change")).toBe(` ${WHO_ANSWERS} can change it.`);
  });
});

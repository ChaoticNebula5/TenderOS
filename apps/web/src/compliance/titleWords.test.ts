import { describe, expect, it } from "vitest";

import type { BidListItemResponse, GateResponse, RunStep } from "../api/client";
import { said } from "../bid/wordParts";
import type { Rich } from "../bid/wordParts";
import { bid, outcome, run } from "../home/testBids";
import { openReview, otherReview, signOffSentBack } from "../requirements/testRequirements";
import { chipCounts } from "./answers";
import { hasList, pageMoment } from "./pageMoment";
import {
  ASHA,
  LATEST_ONLY,
  ROLES,
  VIEW,
  VIKRAM,
  WHO_ANSWERS,
  answered,
  can,
  changed,
  closed,
  confirmed,
  decidedCompliance,
  met,
  openCompliance,
  openedAgain,
  paper,
  reworded,
  rowsFrom,
  signOffBackToCompliance,
  unchecked,
  withoutProof,
  wroteAfter,
} from "./testCompliance";
import type { Pair } from "./testCompliance";
import { countsOf, titleWords } from "./titleWords";

// Every title, lead and button of the page. First the sentences one by one, then
// every combination of moment, list and role, for the rules that hold in all
// of them. Asha reads the page.

const plain = (words: Rich) =>
  words
    .map((part) => (typeof part === "string" ? part : part.b))
    .join("")
    .replace(/\s+/g, " ")
    .trim();

const WAITS = run({ status: "waiting_for_human", step: "awaiting_compliance_review" });
const at = (step: RunStep | null, status = "running") => run({ status, step } as never);

interface Case {
  role?: string;
  name?: string | null;
  all?: Pair[];
  gates?: GateResponse[];
  more?: Partial<BidListItemResponse>;
  blocksFirst?: boolean;
  roles?: typeof ROLES | null;
  myId?: string;
}

function page({
  myId = ASHA.id,
  role = "bid_manager",
  name = "Asha",
  all = met(3),
  gates = [openCompliance()],
  more = {},
  blocksFirst = true,
  roles = ROLES,
}: Case = {}) {
  const its = bid({ id: "b1", run: WAITS, ...more });
  const rows = rowsFrom(all);
  const moment = pageMoment({
    bid: its,
    gates,
    hasAnswers: all.some(({ entry }) => entry !== null),
  });
  const words = titleWords({
    bid: its,
    moment,
    rows,
    gates,
    actions: can(role),
    name,
    myId,
    roles,
    blocksFirst,
    view: VIEW,
  });
  return {
    moment: moment.is,
    title: said(words.line),
    band: words.line.marked,
    lead: plain(words.lead),
    bold: words.lead.flatMap((part) => (typeof part === "string" ? [] : [part.b])),
    before: words.before,
    note: words.note,
    button: words.button?.words ?? null,
    to: words.button?.to ?? null,
    primary: words.button?.primary ?? null,
    saysWho: words.saysWho,
  };
}

// Dev, who may only look.
const LOOKER = { role: "talent_reviewer", myId: "u-dev" };
const OPTIONAL = { mandatory: false };
const notMet = (code: string) => answered(code, "non_compliant");
const partly = (code: string) => answered(code, "partially_compliant");
const noProof = (code: string) => answered(code, "evidence_unavailable");
const ran = (code: string) => withoutProof(answered(code));

describe("some answers need a person", () => {
  it("says how many, and what the others cost the bid", () => {
    const four = [...met(34), notMet("SEC-001"), noProof("ELIG-005"), notMet("A-3"), partly("A-4")];
    expect(page({ all: four })).toMatchObject({
      title: "Asha, four answers need you.",
      band: "four answers need you",
      lead: "34 of the 38 requirements are met, each with proof from your library. Three of the other four block the sign-off.",
      bold: ["Three of the other four block the sign-off."],
      button: null,
    });
    expect(page({ all: four, name: null }).title).toBe("Four answers need you.");
    expect(page({ all: four, ...LOOKER })).toMatchObject({
      title: "Four answers still need a person.",
      band: null,
      lead: "34 of the 38 requirements are met, each with proof from your library. Asha Rao or Vikram Menon confirms them.",
      bold: [],
    });
  });

  it.each<[string, Pair[], string]>([
    ["one of one", [notMet("A-1")], "This bid has one requirement. It blocks the sign-off."],
    [
      "one of one, which blocks nothing",
      [partly("A-1")],
      "This bid has one requirement. It does not block the sign-off.",
    ],
    [
      "none is met",
      [notMet("A-1"), partly("A-2"), notMet("A-3")],
      "This bid has three requirements. Two of them block the sign-off.",
    ],
    [
      "none is met, one blocks",
      [notMet("A-1"), partly("A-2")],
      "This bid has two requirements. One of them blocks the sign-off.",
    ],
    [
      "none is met, both block",
      [notMet("A-1"), notMet("A-2")],
      "This bid has two requirements. Both of them block the sign-off.",
    ],
    [
      "none is met, all block",
      [notMet("A-1"), notMet("A-2"), notMet("A-3")],
      "This bid has three requirements. All of them block the sign-off.",
    ],
    [
      "none is met, none blocks",
      [partly("A-1"), partly("A-2")],
      "This bid has two requirements. None of them blocks the sign-off.",
    ],
    [
      "one is met, the other blocks",
      [...met(1), notMet("A-1")],
      "One of the two requirements is met, with proof from your library. The other one blocks the sign-off.",
    ],
    [
      "the other one does not block",
      [...met(2), partly("A-1")],
      "Two of the three requirements are met, each with proof from your library. The other one does not block the sign-off.",
    ],
    [
      "both of the others",
      [...met(2), notMet("A-1"), notMet("A-2")],
      "Two of the four requirements are met, each with proof from your library. Both of the other two block the sign-off.",
    ],
    [
      "one of the other two",
      [...met(2), notMet("A-1"), partly("A-2")],
      "Two of the four requirements are met, each with proof from your library. One of the other two blocks the sign-off.",
    ],
    [
      "neither of the other two",
      [...met(2), partly("A-1"), partly("A-2")],
      "Two of the four requirements are met, each with proof from your library. Neither of the other two blocks the sign-off.",
    ],
    [
      "one of the other three",
      [...met(2), notMet("A-1"), partly("A-2"), partly("A-3")],
      "Two of the five requirements are met, each with proof from your library. One of the other three blocks the sign-off.",
    ],
    [
      "all of the others",
      [...met(2), notMet("A-1"), notMet("A-2"), notMet("A-3")],
      "Two of the five requirements are met, each with proof from your library. All of the other three block the sign-off.",
    ],
    [
      "none of the others",
      [...met(2), partly("A-1"), partly("A-2"), partly("A-3")],
      "Two of the five requirements are met, each with proof from your library. None of the other three blocks the sign-off.",
    ],
    // It says met, and is not counted as met: its proof ran out.
    [
      "a met one without valid proof is one of the others",
      [...met(2), ran("A-1"), partly("A-2")],
      "Two of the four requirements are met, each with proof from your library. One of the other two blocks the sign-off.",
    ],
  ])("%s", (_name, all, lead) => {
    expect(page({ all }).lead).toBe(lead);
  });

  it("puts what blocks in heavy type, and does not when nothing does", () => {
    expect(page({ all: [...met(2), partly("A-1")] }).bold).toEqual([]);
    expect(page({ all: [...met(2), notMet("A-1")] }).title).toBe("Asha, one answer needs you.");
    // The other kinds of lead.
    const bold = (all: Pair[], facts: Case = {}) => page({ all, ...facts }).bold;
    expect(bold([...met(2), unchecked("A-1")])).toEqual([
      "This one is mandatory, so it blocks the sign-off.",
    ]);
    expect(bold([...met(2), unchecked("A-1", OPTIONAL)])).toEqual([]);
    expect(bold([...met(2), openedAgain("A-1", "fully_compliant")])).toEqual([
      "It blocks the sign-off until you look.",
    ]);
    const settled = [...met(2), confirmed(notMet("A-1")), confirmed(partly("A-2"))];
    expect(bold(settled)).toEqual(["One still blocks the sign-off."]);
    expect(bold(settled, { gates: [decidedCompliance()] })).toEqual(["One blocks the sign-off."]);
  });

  it("counts requirements, and not answers, when one of them has no answer", () => {
    const all = [...met(3), notMet("A-1"), unchecked("A-2")];
    expect(page({ all }).title).toBe("Asha, two requirements need you.");
    expect(page({ all, ...LOOKER }).title).toBe("Two requirements still need a person.");
  });

  it("names those who can decide by their role when the review names nobody", () => {
    const gates = [openCompliance({ deciders: [] })];
    const all = [...met(2), notMet("A-1")];
    const says = page({ all, gates, ...LOOKER }).lead;
    expect(says).toMatch(/A bid manager, .*or an admin confirms it\.$/);
    expect(page({ all, gates, roles: null, ...LOOKER }).lead).toBe(
      "Two of the three requirements are met, each with proof from your library.",
    );
  });
});

describe("some were not checked", () => {
  it.each<[string, Pair[], string, string]>([
    [
      "one, mandatory",
      [...met(37), unchecked("A-1")],
      "Asha, one requirement was not checked.",
      "TenderOS checked the other 37. This one is mandatory, so it blocks the sign-off.",
    ],
    [
      "one, optional",
      [...met(1), unchecked("A-1", OPTIONAL)],
      "Asha, one requirement was not checked.",
      "TenderOS checked the other one. This one is optional, so it does not block the sign-off.",
    ],
    [
      "two, mandatory",
      [...met(3), unchecked("A-1"), unchecked("A-2")],
      "Asha, two requirements were not checked.",
      "TenderOS checked the other three. Both are mandatory, so they block the sign-off.",
    ],
    [
      "three, optional",
      [...met(3), ...["A-1", "A-2", "A-3"].map((code) => unchecked(code, OPTIONAL))],
      "Asha, three requirements were not checked.",
      "TenderOS checked the other three. All three are optional, so they do not block the sign-off.",
    ],
    [
      "some of each",
      [...met(3), unchecked("A-1"), unchecked("A-2", OPTIONAL), unchecked("A-3", OPTIONAL)],
      "Asha, three requirements were not checked.",
      "TenderOS checked the other three. One of these three is mandatory, and blocks the sign-off.",
    ],
    [
      "all of them",
      [unchecked("A-1"), unchecked("A-2")],
      "Asha, two requirements were not checked.",
      "TenderOS has not checked any requirement of this bid. Both are mandatory, so they block the sign-off.",
    ],
  ])("%s", (_name, all, title, lead) => {
    expect(page({ all })).toMatchObject({ title, lead });
  });
});

describe("some have to be looked at again", () => {
  const E = (code: string, tenderos: "partially_compliant" | "fully_compliant") =>
    openedAgain(code, "fully_compliant", { tenderos });

  it.each<[string, Pair[], string, string]>([
    [
      "opened again",
      [...met(3), E("A-1", "partially_compliant")],
      "Asha, one answer needs you again.",
      "TenderOS checked it again since and says something else now. It blocks the sign-off until you look.",
    ],
    // Both say met, so it does not say something else.
    [
      "opened again, and TenderOS says the same",
      [...met(3), E("A-1", "fully_compliant")],
      "Asha, one answer needs you again.",
      "TenderOS checked it again since, and says met now too. It blocks the sign-off until you look.",
    ],
    [
      "two, with other answers",
      [E("A-1", "partially_compliant"), E("A-2", "partially_compliant")],
      "Asha, two answers need you again.",
      "TenderOS checked them again since and says something else about each now. Both block the sign-off until you look.",
    ],
    [
      "two, with the same",
      [E("A-1", "fully_compliant"), E("A-2", "fully_compliant")],
      "Asha, two answers need you again.",
      "TenderOS checked them again since, and says the same about each now. Both block the sign-off until you look.",
    ],
    [
      "three, some of each",
      [E("A-1", "fully_compliant"), E("A-2", "partially_compliant"), E("A-3", "fully_compliant")],
      "Asha, three answers need you again.",
      "TenderOS checked them again since, and its answers have changed. They block the sign-off until you look.",
    ],
    [
      "its words changed",
      [...met(3), reworded(answered("A-1"), { by: VIKRAM })],
      "Asha, one answer needs you again.",
      "Vikram Menon changed the words of a requirement today, after it was answered. It blocks the sign-off until you look.",
    ],
    [
      "its words changed, and nobody knows by whom",
      [reworded(answered("A-1"), { by: null })],
      "Asha, one answer needs you again.",
      "The words of a requirement changed today, after it was answered. It blocks the sign-off until you look.",
    ],
    [
      "the words of several",
      [reworded(answered("A-1")), reworded(answered("A-2")), reworded(answered("A-3"))],
      "Asha, three answers need you again.",
      "The words of three requirements changed after they were answered. They block the sign-off until you look.",
    ],
    [
      "one of each",
      [E("A-1", "partially_compliant"), reworded(answered("A-2"))],
      "Asha, two answers need you again.",
      "TenderOS says something else about one of them now, and the words of the other changed. Both block the sign-off until you look.",
    ],
    [
      "one of each, and TenderOS says the same",
      [E("A-1", "fully_compliant"), reworded(answered("A-2")), reworded(answered("A-3"))],
      "Asha, three answers need you again.",
      "TenderOS checked one of them again since, and the words of the other two changed. They block the sign-off until you look.",
    ],
  ])("%s", (_name, all, title, lead) => {
    expect(page({ all })).toMatchObject({ title, lead });
  });

  it("does not ask somebody who may only look to look", () => {
    expect(page({ all: [...met(3), E("A-1", "partially_compliant")], ...LOOKER })).toMatchObject({
      title: "One answer needs a person again.",
      band: null,
      lead: "TenderOS checked it again since and says something else now. It blocks the sign-off until somebody has looked. Asha Rao or Vikram Menon confirms it.",
    });
  });
});

describe("nothing needs a person", () => {
  it("says so to the one who has been through all of them", () => {
    const all = [...met(3), confirmed(notMet("A-1")), confirmed(notMet("A-2"))];
    expect(page({ all })).toMatchObject({
      title: "Asha, you have been through all of them.",
      band: "you have been through all of them",
      lead: "Two still block the sign-off. Finish the review when you are ready, and come back to them later.",
    });
    expect(page({ all: [...met(3), confirmed(notMet("A-1"))] }).lead).toBe(
      "One still blocks the sign-off. Finish the review when you are ready, and come back to it later.",
    );
    expect(page({ all: [...met(3), confirmed(partly("A-1"))] }).lead).toBe(
      "None of them blocks the sign-off. Finish the review when you are ready.",
    );
  });

  // The lead goes by the real reason, and never says that there was proof once.
  it.each<[string, Pair, string]>([
    ["its proof does not count", ran("ELIG-004"), "There is no proof that counts behind ELIG-004."],
    [
      "a colleague confirmed that it is not met",
      confirmed(notMet("ELIG-004"), VIKRAM),
      "Vikram Menon confirmed that ELIG-004 is not met.",
    ],
    [
      "a colleague answered that it is not met",
      changed("ELIG-004", "non_compliant", { by: VIKRAM }),
      "Vikram Menon answered that ELIG-004 is not met.",
    ],
    [
      "a colleague confirmed that there is no proof",
      confirmed(noProof("ELIG-004"), VIKRAM),
      "Vikram Menon confirmed that there is no proof for ELIG-004.",
    ],
    [
      "a colleague confirmed that the client has to be asked",
      confirmed(answered("ELIG-004", "clarification_required"), VIKRAM),
      "Vikram Menon confirmed that the client has to be asked about ELIG-004.",
    ],
    [
      "somebody who has no account any more",
      confirmed(notMet("ELIG-004"), { id: "u-gone", name: null } as never),
      "Somebody confirmed that ELIG-004 is not met.",
    ],
  ])("one still blocks: %s", (_name, pair, why) => {
    const all = [...met(3), pair];
    expect(page({ all })).toMatchObject({
      title: "Asha, nothing needs you, but one still blocks the sign-off.",
      band: "one still blocks the sign-off",
      lead: `${why} Finish the review when you are ready, and come back to it later.`,
    });
    expect(page({ all, ...LOOKER })).toMatchObject({
      title: "Nothing is left to answer, but one still blocks the sign-off.",
      band: null,
      lead: why,
    });
  });

  it("points at several where they stand first on the page, and nowhere else", () => {
    const all = [...met(3), ran("A-1"), confirmed(notMet("A-2"), VIKRAM)];
    expect(page({ all })).toMatchObject({
      title: "Asha, nothing needs you, but two still block the sign-off.",
      lead: "They are the first on the list. Finish the review when you are ready, and come back to them later.",
    });
    expect(page({ all, blocksFirst: false }).lead).toBe(
      "Press “Block the sign-off” to see them. Finish the review when you are ready, and come back to them later.",
    );
    expect(page({ all, blocksFirst: false, ...LOOKER }).lead).toBe(
      "Press “Block the sign-off” to see them.",
    );
  });

  it("does not ask somebody to finish whose role has changed since they answered", () => {
    const all = [...met(3), confirmed(notMet("A-1"), { id: LOOKER.myId, name: "Dev" })];
    expect(page({ all, ...LOOKER })).toMatchObject({
      title: "Nothing is left to answer, but one still blocks the sign-off.",
      band: null,
      lead: "You confirmed that A-1 is not met.",
    });
  });

  it("asks for a yes when what is left is partly met or optional", () => {
    const others = [confirmed(partly("A-1"), VIKRAM), confirmed(partly("A-2"))];
    expect(page({ all: [...met(3), ...others] })).toMatchObject({
      title: "Asha, the review needs your yes.",
      band: "the review needs your yes",
      lead: "Three of the five are met, each with proof. Neither of the other two blocks the sign-off.",
    });
    expect(page({ all: [...met(3), ...others], ...LOOKER })).toMatchObject({
      title: "The review is waiting for a yes.",
      band: null,
    });
    expect(page({ all: others }).lead).toBe(
      "This bid has two requirements. None of them blocks the sign-off.",
    );
  });

  it("is met: all of them, and how many nobody has confirmed", () => {
    expect(page({ all: met(38) })).toMatchObject({
      title: "Asha, all 38 are met.",
      band: "all 38 are met",
      lead: "Each has proof from your library. Confirm them below, or finish the review.",
    });
    expect(page({ all: met(38), ...LOOKER })).toMatchObject({
      title: "All 38 are met.",
      band: null,
      lead: "Each has proof from your library.",
    });
    const some = (left: number) => [...met(left), ...met(4, "ELIG").map((one) => confirmed(one))];
    expect(page({ all: some(12) }).lead).toBe(
      "Each has proof from your library. Confirm the other 12 below, or finish the review.",
    );
    expect(page({ all: some(1) }).lead).toBe(
      "Each has proof from your library. Confirm the other one below, or finish the review.",
    );
    expect(page({ all: met(1) })).toMatchObject({
      title: "Asha, the one requirement is met.",
      lead: "It has proof from your library. Confirm it below, or finish the review.",
    });
  });

  it("is met and confirmed", () => {
    const all = met(38).map((one) => confirmed(one));
    expect(page({ all })).toMatchObject({
      title: "Asha, the review needs your yes.",
      lead: "All 38 are met and confirmed.",
    });
    expect(page({ all: all.slice(0, 2) }).lead).toBe("Both are met and confirmed.");
    expect(page({ all: all.slice(0, 1) }).lead).toBe("The one requirement is met and confirmed.");
    expect(page({ all, ...LOOKER }).title).toBe("The review is waiting for a yes.");
  });

  it("has nothing to check on a bid with no requirements", () => {
    expect(page({ all: [] })).toMatchObject({
      title: "This bid has no requirements.",
      band: null,
      lead: "There is nothing to check. Finish the review when you are ready.",
      button: "Go to the requirements",
      to: "/tenders/b1/requirements",
    });
    expect(page({ all: [], ...LOOKER }).lead).toBe("There is nothing to check.");
  });
});

// Asha is a solution architect here: she answers, and may not open money papers.
describe("some answers are closed to this person", () => {
  const SA: Case = { role: "solution_architect" };
  const shut = (code: string) => closed(notMet(code));
  const shutMet = (code: string) => closed(answered(code));
  const CAN = `${WHO_ANSWERS} can answer`;

  describe("some need her, and others wait", () => {
    it("counts her own in the title, and says beside them whom the rest wait for", () => {
      const all = [...met(3), notMet("A-1"), partly("A-2"), shut("A-3"), shut("A-4")];
      expect(page({ all, ...SA })).toMatchObject({
        title: "Asha, two answers need you.",
        band: "two answers need you",
        lead: `Three of the seven requirements are met, each with proof from your library. Three of the other four block the sign-off. Two more wait for somebody else: TenderOS read a paper for them that your role cannot open. ${CAN} them.`,
        bold: ["Three of the other four block the sign-off."],
      });
      // With no role table the sentence that names them is left out.
      expect(page({ all, ...SA, roles: null }).lead).toMatch(
        /wait for somebody else: TenderOS read a paper for them that your role cannot open\.$/,
      );
    });

    it("reads right for one of each, and for several papers", () => {
      const all = [...met(1), notMet("A-1"), closed(notMet("A-2"), paper("A"), paper("B"))];
      expect(page({ all, ...SA })).toMatchObject({
        title: "Asha, one answer needs you.",
        lead: `One of the three requirements is met, with proof from your library. Both of the other two block the sign-off. One more waits for somebody else: TenderOS read papers for it that your role cannot open. ${CAN} it.`,
      });
    });

    it("says the same beside those not checked, and those to look at again", () => {
      const first = page({ all: [...met(1), unchecked("A-1"), shut("A-2")], ...SA });
      expect(first.title).toBe("Asha, one requirement was not checked.");
      expect(first.lead).toBe(
        `TenderOS checked the other two. This one is mandatory, so it blocks the sign-off. One more waits for somebody else: TenderOS read a paper for it that your role cannot open. ${CAN} it.`,
      );
      const again = [openedAgain("A-1", "fully_compliant"), shut("A-2")];
      expect(page({ all: again, ...SA })).toMatchObject({
        title: "Asha, one answer needs you again.",
        lead: `TenderOS checked it again since and says something else now. It blocks the sign-off until you look. One more waits for somebody else: TenderOS read a paper for it that your role cannot open. ${CAN} it.`,
      });
      // One that is closed has to be looked at again, and it is not hers to look.
      const theirs = [notMet("A-1"), closed(openedAgain("A-2", "fully_compliant"))];
      expect(page({ all: theirs, ...SA }).title).toBe("Asha, one answer needs you.");
      // Why they need a look is said of hers alone, and so is what they cost.
      const both = [openedAgain("A-1", "fully_compliant"), closed(reworded(answered("A-2")))];
      expect(page({ all: both, ...SA })).toMatchObject(page({ all: again, ...SA }));
    });
  });

  describe("nothing needs her, and some wait", () => {
    it("says so, marks nothing, and that she can still finish the review", () => {
      const all = [...met(3), shut("A-1"), closed(partly("A-2"), paper("Another"))];
      expect(page({ all, ...SA })).toMatchObject({
        title: "Asha, two answers wait for somebody else.",
        band: null,
        lead: `TenderOS read papers for them that your role cannot open. ${CAN} them. One of them blocks the sign-off. You can still finish the review.`,
        bold: ["One of them blocks the sign-off."],
      });
      expect(page({ all, ...SA, name: null }).title).toBe("Two answers wait for somebody else.");
    });

    it.each<[string, Pair[], string, string]>([
      [
        "one that blocks",
        [shut("A-1")],
        "Asha, one answer waits for somebody else.",
        `TenderOS read a paper for it that your role cannot open. ${CAN} it. It blocks the sign-off. You can still finish the review.`,
      ],
      [
        "one that does not",
        [...met(1), closed(partly("A-1"))],
        "Asha, one answer waits for somebody else.",
        `TenderOS read a paper for it that your role cannot open. ${CAN} it. You can still finish the review.`,
      ],
      [
        "both block",
        [shut("A-1"), shut("A-2")],
        "Asha, two answers wait for somebody else.",
        `TenderOS read a paper for them that your role cannot open. ${CAN} them. Both block the sign-off. You can still finish the review.`,
      ],
      [
        "all of three block",
        [shut("A-1"), shut("A-2"), shut("A-3")],
        "Asha, three answers wait for somebody else.",
        `TenderOS read a paper for them that your role cannot open. ${CAN} them. All of them block the sign-off. You can still finish the review.`,
      ],
      // One that nobody has to look at blocks as well, and the number is of all of them.
      [
        "and another one blocks too",
        [shut("A-1"), confirmed(notMet("A-2"))],
        "Asha, one answer waits for somebody else.",
        `TenderOS read a paper for it that your role cannot open. ${CAN} it. Two answers still block the sign-off. You can still finish the review.`,
      ],
    ])("%s", (_name, all, title, lead) => {
      expect(page({ all, ...SA })).toMatchObject({ title, lead, band: null });
    });
  });

  describe("all of them are met", () => {
    const WAITS_FOR_THEM = "TenderOS read a paper for them that your role cannot open.";
    const some = (own: number, others: number, done = 0) => [
      ...met(own),
      ...Array.from({ length: others }, (_, n) => shutMet(`ELIG-${n}`)),
      ...met(done, "SEC").map((one) => confirmed(one)),
    ];

    it("says how many she can confirm, and whom the others wait for", () => {
      expect(page({ all: some(36, 2), ...SA })).toMatchObject({
        title: "Asha, all 38 are met.",
        band: "all 38 are met",
        lead: `Each has proof from your library. Confirm 36 of them below, or finish the review. The other two wait for somebody else: ${WAITS_FOR_THEM}`,
      });
      expect(page({ all: some(1, 1), ...SA }).lead).toBe(
        "Each has proof from your library. Confirm one of them below, or finish the review. The other one waits for somebody else: TenderOS read a paper for it that your role cannot open.",
      );
    });

    it("where others are confirmed already", () => {
      expect(page({ all: some(12, 2, 4), ...SA }).lead).toBe(
        `Each has proof from your library. Confirm 12 of the other 14 below, or finish the review. Two wait for somebody else: ${WAITS_FOR_THEM}`,
      );
    });

    it("asks for her yes when the closed ones are all that is left", () => {
      expect(page({ all: some(0, 2, 36), ...SA })).toMatchObject({
        title: "Asha, the review needs your yes.",
        band: "the review needs your yes",
        lead: `All 38 are met. Two that nobody has confirmed wait for somebody else: ${WAITS_FOR_THEM}`,
      });
      expect(page({ all: some(0, 1, 37), ...SA }).lead).toBe(
        "All 38 are met. One that nobody has confirmed waits for somebody else: TenderOS read a paper for it that your role cannot open.",
      );
      expect(page({ all: some(0, 2), ...SA }).lead).toBe(
        `Both are met. Nobody has confirmed them, and they wait for somebody else: ${WAITS_FOR_THEM}`,
      );
      expect(page({ all: some(0, 1), ...SA }).lead).toBe(
        "The one requirement is met. Nobody has confirmed it, and it waits for somebody else: TenderOS read a paper for it that your role cannot open.",
      );
    });

    it("says nothing of them once they are confirmed", () => {
      const all = [...some(0, 0, 3), closed(confirmed(answered("A-1")))];
      expect(page({ all, ...SA }).lead).toBe("All four are met and confirmed.");
    });
  });

  it("does not tell her to come back to one that she cannot answer", () => {
    const all = [...met(3), closed(confirmed(notMet("A-1"), VIKRAM))];
    expect(page({ all, ...SA }).lead).toBe(
      "Vikram Menon confirmed that A-1 is not met. Finish the review when you are ready.",
    );
    const own = [...met(3), closed(confirmed(notMet("A-1")))];
    expect(page({ all: own, ...SA }).lead).toBe(
      "One still blocks the sign-off. Finish the review when you are ready.",
    );
  });

  describe("for somebody who may only look", () => {
    // The review names Asha Rao and Vikram Menon, and one of them can be an architect.
    it("names the roles that can answer them, and not those who finish the review", () => {
      const all = [...met(3), shut("A-1"), shut("A-2")];
      expect(page({ all, ...LOOKER })).toMatchObject({
        title: "Two answers still need a person.",
        lead: `Three of the five requirements are met, each with proof from your library. ${WHO_ANSWERS} has to answer them.`,
      });
      expect(page({ all: [...met(1), shut("A-1")], ...LOOKER }).lead).toMatch(
        /An admin has to answer it\.$|an admin has to answer it\.$/,
      );
    });

    it("names both where only some of them are closed", () => {
      const all = [...met(3), notMet("A-1"), shut("A-2"), shut("A-3")];
      expect(page({ all, ...LOOKER }).lead).toBe(
        `Three of the six requirements are met, each with proof from your library. Asha Rao or Vikram Menon confirms them. ${WHO_ANSWERS} has to answer two of them.`,
      );
    });

    it("says what it always did where the two lists of roles are one, or not to hand", () => {
      const all = [...met(3), shut("A-1")];
      const AS_BEFORE =
        "Three of the four requirements are met, each with proof from your library. Asha Rao or Vikram Menon confirms it.";
      const one = ROLES.filter(({ role }) => role !== "solution_architect");
      expect(page({ all, ...LOOKER, roles: one }).lead).toBe(AS_BEFORE);
      expect(page({ all, ...LOOKER, roles: null }).lead).toBe(AS_BEFORE);
    });
  });

  describe("after the review", () => {
    const over = { gates: [decidedCompliance()], more: { run: at("drafting") } };

    it("does not say that she can change one that is closed to her", () => {
      const all = [...met(3), closed(confirmed(notMet("A-1"), VIKRAM))];
      expect(page({ all, ...over, ...SA }).lead).toBe(
        "You finished it today. One blocks the sign-off. It can still be changed here, or an approver waives it at the sign-off.",
      );
      const two = [...all, confirmed(notMet("A-2"), VIKRAM)];
      expect(page({ all: two, ...over, ...SA }).lead).toBe(
        "You finished it today. Two block the sign-off. They can still be changed here, or an approver waives them at the sign-off.",
      );
    });

    it("says whom one waits for that has to be looked at again", () => {
      const all = [...met(3), closed(openedAgain("A-1", "fully_compliant", { by: VIKRAM }))];
      const TEAM = otherReview("resource_selection", { status: "pending" });
      expect(page({ all, ...over, gates: [...over.gates, TEAM], ...SA })).toMatchObject({
        title: "Asha, one answer waits for somebody else.",
        band: null,
        lead: `TenderOS read a paper for it that your role cannot open. ${CAN} it. It blocks the sign-off. The review is finished, and that stands.`,
        button: "Go to the team",
        primary: true,
      });
    });
  });

  it("somebody who may open the papers reads every title as before", () => {
    const list = [...met(3), notMet("A-1"), partly("A-2"), openedAgain("A-3", "fully_compliant")];
    const after = list.map((one) => wroteAfter(one));
    for (const gates of [[openCompliance()], [decidedCompliance()]]) {
      expect(page({ all: after, gates })).toEqual(page({ all: list, gates }));
    }
    expect(page({ all: met(3).map((one) => wroteAfter(one)) })).toEqual(page({ all: met(3) }));
  });
});

describe("before the review, and while TenderOS checks", () => {
  it("has nothing yet, and leads to the requirements once they wait", () => {
    const asked = { more: { run: at("awaiting_requirement_review", "waiting_for_human") } };
    expect(page({ all: [], gates: [openReview()], ...asked })).toMatchObject({
      moment: "before",
      title: "Asha, nothing is checked yet.",
      band: null,
      lead: "Once the requirements are confirmed, TenderOS looks through your library for proof of each one and shows you what is missing.",
      button: "Go to the requirements",
      primary: true,
    });
    expect(page({ all: [], gates: [openReview()], ...asked, ...LOOKER })).toMatchObject({
      title: "Nothing is checked yet.",
      primary: false,
    });
    expect(page({ all: [], gates: [], more: { run: null } })).toMatchObject({
      moment: "before",
      button: "Go to the bid",
      to: "/tenders/b1",
    });
  });

  it("says that the answers on the page are from before", () => {
    const redo = { gates: [decidedCompliance(), signOffSentBack()] };
    const reads = page({ ...redo, more: { run: at("extracting_requirements") } });
    expect(reads).toMatchObject({
      moment: "before_again",
      title: "These answers are from before.",
      lead: "TenderOS is reading the tender again. Once the requirements are confirmed, it checks every one of them again.",
      button: "Go to the bid",
    });
    const asks = page({
      gates: [...redo.gates, openReview()],
      more: { run: at("awaiting_requirement_review", "waiting_for_human") },
    });
    expect(asks).toMatchObject({
      moment: "before_again",
      lead: "The requirements are open again. Once they are confirmed, TenderOS checks every one of them again.",
      button: "Go to the requirements",
    });
  });

  it("looks for the proof, with no number that the api does not give", () => {
    const working = { all: [], gates: [], more: { run: at("running_specialists") } };
    expect(page(working)).toMatchObject({
      moment: "checking",
      title: "TenderOS is looking for your proof, Asha.",
      band: null,
      lead: "It checks each requirement against your library. You can close this page. Home will say when it is your move.",
      button: null,
    });
    expect(page({ ...working, ...LOOKER }).title).toBe("TenderOS is looking for your proof.");
  });

  it("checks all of them again with the note of the one who sent it back", () => {
    const back = (by: typeof ASHA, notes: string | null = "Look again.") => ({
      all: met(38),
      gates: [decidedCompliance("request_changes", { by, notes })],
      more: { run: at("running_specialists") },
    });
    expect(page(back(ASHA))).toMatchObject({
      moment: "checking",
      title: "TenderOS is checking all 38 again.",
      lead: "It checks them with your note. The answers you changed stay as you left them, and this review opens again when it is done.",
      // The note itself stands with what became of the review.
      note: null,
    });
    expect(page(back(VIKRAM)).lead).toBe(
      "It checks them with the note. The answers somebody changed stay as they were left, and this review opens again when it is done.",
    );
    expect(page(back(ASHA, null)).lead).toMatch(/^The answers you changed stay/);
    expect(page({ ...back(ASHA), all: [] }).title).toBe("TenderOS is checking again.");
    expect(page({ ...back(ASHA), all: met(2) }).title).toBe("TenderOS is checking both again.");
    const one = page({ ...back(ASHA), all: met(1) });
    expect(one.title).toBe("TenderOS is checking the one requirement again.");
    expect(one.lead).toMatch(/^It checks it with your note\./);
  });

  it("has the sign-off's note, when that is for this review", () => {
    const facts = { all: met(3), more: { run: at("running_specialists") } };
    const here = page({ ...facts, gates: [decidedCompliance(), signOffBackToCompliance()] });
    expect(here.note).toEqual({ label: "Vikram Menon's note:", text: "Look at the certificates." });
    expect(here.lead).toMatch(
      /^Vikram Menon sent this bid back from the sign-off .* It checks them with the note\./,
    );
    // Sent back to the requirements: the note was for those.
    const theirs = page({ ...facts, gates: [decidedCompliance(), signOffSentBack()] });
    expect(theirs.note).toBeNull();
    expect(theirs.lead).not.toMatch(/with the note/);
  });

  it("is held at the spend cap", () => {
    const held = { all: [], gates: [], more: { run: at("awaiting_cost_budget_review") } };
    expect(page(held)).toMatchObject({
      moment: "held",
      title: "This bid has reached its spend cap.",
      lead: "Somebody has to decide whether the run goes on. The bid's page says who.",
      button: "Go to the bid",
    });
  });

  it("says who opened the review again, and why", () => {
    const again = openCompliance({
      gate_id: "g-2",
      requested_at: "2026-12-21T06:20:00Z",
      send_back_number: 1,
      reopened_from_gate_id: "g-compliance",
    });
    expect(
      page({ gates: [decidedCompliance("request_changes", { notes: "Look again." }), again] })
        .before,
    ).toEqual({ words: "You sent this review back with this note:", note: "Look again." });
    const signOff = signOffBackToCompliance();
    const after = { ...again, reopened_from_gate_id: signOff.gate_id };
    expect(page({ gates: [decidedCompliance(), signOff, after] }).before).toEqual({
      words: "The sign-off was sent back to Compliance by Vikram Menon with this note:",
      note: "Look at the certificates.",
    });
    // Sent back further than here, this review opens again as well.
    const toRequirements = signOffSentBack("Clause 4.2 is missing.");
    const further = { ...again, reopened_from_gate_id: toRequirements.gate_id };
    expect(page({ gates: [decidedCompliance(), toRequirements, further] }).before).toEqual({
      words: "The sign-off was sent back to Requirements by Vikram Menon with this note:",
      note: "Clause 4.2 is missing.",
    });
  });
});

describe("the review is over", () => {
  const DRAFTS = { run: at("drafting") };
  const TEAM = otherReview("resource_selection", { status: "pending" });

  it("says who finished it, and that the answers are confirmed only when each one is", () => {
    const all = met(3).map((one) => confirmed(one));
    expect(page({ all, gates: [decidedCompliance()], more: DRAFTS })).toMatchObject({
      moment: "decided",
      title: "The answers are confirmed.",
      band: null,
      lead: "You finished it today. None of the answers blocks the sign-off.",
      saysWho: true,
      button: null,
    });
    const one = [...all, ...met(1, "ELIG")];
    expect(page({ all: one, gates: [decidedCompliance()], more: DRAFTS }).title).toBe(
      "The compliance review is finished.",
    );
  });

  it("says what still blocks, and that it can still be changed", () => {
    const blocking = (count: number) => [
      ...met(3),
      ...Array.from({ length: count }, (_, n) => confirmed(notMet(`A-${n}`), VIKRAM)),
    ];
    const facts = {
      gates: [decidedCompliance("approve", { at: "2026-12-19T06:00:00Z" }), TEAM],
      more: DRAFTS,
    };
    expect(page({ all: blocking(3), ...facts })).toMatchObject({
      title: "The compliance review is finished.",
      lead: "You finished it on 19 Dec. Three block the sign-off. You can still change them here, or an approver waives them at the sign-off.",
      button: "Go to the team",
      to: "/tenders/b1/team",
      primary: true,
    });
    expect(page({ all: blocking(1), ...facts }).lead).toBe(
      "You finished it on 19 Dec. One blocks the sign-off. You can still change it here, or an approver waives it at the sign-off.",
    );
    expect(page({ all: blocking(1), ...facts, ...LOOKER }).lead).toBe(
      "Asha Rao finished it on 19 Dec. One blocks the sign-off. It can still be changed here, or an approver waives it at the sign-off.",
    );
    const byVikram = { ...facts, gates: [decidedCompliance("approve", { by: VIKRAM })] };
    expect(page({ all: blocking(1), ...byVikram }).lead).toMatch(
      /^Vikram Menon finished it today\./,
    );
  });

  it("says in heavy type how many nobody has looked at", () => {
    const all = [...met(3), notMet("A-1"), notMet("A-2"), notMet("A-3"), partly("A-4")];
    const facts = { gates: [decidedCompliance(), TEAM], more: DRAFTS };
    expect(page({ all, ...facts })).toMatchObject({
      bold: ["Four still need a person."],
      primary: false,
    });
    expect(page({ all: [...met(3), notMet("A-1")], ...facts }).bold).toEqual([
      "One still needs a person.",
    ]);
  });

  it("asks again when an answer has to be looked at after it", () => {
    const all = [...met(3), openedAgain("A-1", "fully_compliant")];
    expect(page({ all, gates: [decidedCompliance(), TEAM], more: DRAFTS })).toMatchObject({
      title: "Asha, one answer needs you again.",
      band: "one answer needs you again",
      lead: "TenderOS checked it again since and says something else now. It blocks the sign-off until you look. The review is finished, and that stands.",
      button: "Go to the team",
      primary: false,
    });
  });

  it("says how the run stands when it does not go on", () => {
    const decided = { gates: [decidedCompliance()] };
    const ended = page({ ...decided, more: { run: at("drafting", "failed") } });
    expect(ended.lead).toMatch(/ The run has ended since, and the bid's page says how\.$/);
    expect(ended.button).toBe("Go to the bid");
    const cap = page({ ...decided, more: { run: at("awaiting_cost_budget_review") } });
    expect(cap.lead).toMatch(
      / This run has reached its spend cap, and somebody has to decide whether it goes on\. The bid's page says who\.$/,
    );
  });

  it("was stopped, sent back or closed with its run", () => {
    const over = { more: { run: at("running_specialists", "cancelled") } };
    expect(page({ gates: [decidedCompliance("reject", { by: VIKRAM })], ...over })).toMatchObject({
      title: "This bid is stopped.",
      lead: "Vikram Menon stopped it today. Everything TenderOS found is still here.",
      button: "Go to the bid",
    });
    expect(page({ gates: [decidedCompliance("request_changes")], ...over })).toMatchObject({
      title: "This review was sent back.",
      lead: "The run ended before TenderOS had checked again. The bid's page says how.",
    });
    const cancelled = decidedCompliance("reject", {
      decision_payload: { closed_by: "run_cancelled" },
    } as never);
    expect(page({ gates: [cancelled], ...over })).toMatchObject({
      title: "This review is closed.",
      lead: "Its run was cancelled today.",
    });
  });

  it("has its own words where the review never opened, or was still open at the end", () => {
    const over = { more: { run: at("running_specialists", "failed") } };
    expect(page({ gates: [], ...over })).toMatchObject({
      title: "The review did not open.",
      lead: "The last run ended before this review could open. The bid's page says what happened.",
      button: "Go to the bid",
    });
    expect(page({ ...over })).toMatchObject({
      title: "This review is closed.",
      lead: "The run ended before anybody had decided it. The bid's page says how.",
    });
    expect(page({ gates: [], more: DRAFTS })).toMatchObject({
      title: "TenderOS carries on with this bid.",
      button: "Back to Home",
      to: "/",
    });
  });
});

describe("the bid is over", () => {
  it.each([
    ["submitted", "This bid was submitted."],
    ["won", "Your team won this bid."],
    ["lost", "This bid was lost."],
    ["withdrawn", "This bid was withdrawn."],
  ] as const)("%s", (status, title) => {
    expect(page({ more: { status } })).toMatchObject({
      title,
      band: null,
      lead: "The bid is closed, so nothing here can be changed.",
      button: null,
    });
  });

  it("is signed off", () => {
    const more = {
      run: at("awaiting_final_approval", "completed"),
      outcome: outcome("signed_off", { gate_type: "final_readiness" }),
    };
    expect(page({ gates: [decidedCompliance()], more })).toMatchObject({
      title: "This bid is signed off.",
      band: null,
      lead: "These are its answers as they are now. They cannot be changed after the sign-off.",
    });
    expect(page({ all: [], gates: [decidedCompliance()], more }).lead).toBe(
      "No requirement is left on its list, so there are no answers to show.",
    );
  });
});

// ------------------------------------------------------------ in all of them

describe("the rules that hold in every one of them", () => {
  const LISTS: Record<string, Pair[]> = {
    none: [],
    met: met(3),
    confirmed: met(2).map((one) => confirmed(one)),
    need: [...met(2), notMet("A-1"), partly("A-2")],
    unchecked: [...met(1), unchecked("A-1"), notMet("A-2")],
    onlyUnchecked: [...met(1), unchecked("A-1")],
    again: [...met(1), openedAgain("A-1", "fully_compliant"), reworded(answered("A-2"))],
    settled: [...met(1), confirmed(notMet("A-1"))],
    theirs: [...met(1), confirmed(notMet("A-1"), VIKRAM), ran("A-2")],
    calm: [...met(1), confirmed(partly("A-1"), VIKRAM)],
    onlyRan: [ran("A-1")],
  };
  // Some of them are closed to whoever reads, as a solution architect is served them.
  const SHUT: Record<string, Pair[]> = {
    beside: [...met(2), notMet("A-1"), closed(notMet("A-2")), closed(partly("A-3"))],
    only: [...met(2), closed(notMet("A-1"))],
    alone: [closed(partly("A-1")), closed(partly("A-2"))],
    beforeMet: [unchecked("A-1"), closed(notMet("A-2")), closed(answered("A-3"))],
    metSome: [...met(2), closed(answered("A-1"))],
    metAll: [confirmed(answered("A-1")), closed(answered("A-2")), closed(answered("A-3"))],
    again: [
      openedAgain("A-1", "fully_compliant"),
      closed(openedAgain("A-2", "fully_compliant"), paper("Accounts", LATEST_ONLY)),
    ],
    againOnly: [...met(1), closed(reworded(answered("A-1")))],
    settled: [...met(1), closed(confirmed(notMet("A-1"), VIKRAM)), closed(ran("A-2"))],
  };
  const REVIEWS: Record<string, GateResponse[]> = {
    none: [],
    open: [openCompliance()],
    yes: [decidedCompliance()],
    back: [decidedCompliance("request_changes", { notes: "Look again." })],
    no: [decidedCompliance("reject")],
    signOffBack: [decidedCompliance(), signOffBackToCompliance()],
    toRequirements: [decidedCompliance(), signOffSentBack()],
  };
  const STEPS: (RunStep | null)[] = [
    null,
    "awaiting_compliance_review",
    "awaiting_cost_budget_review",
    "awaiting_final_approval",
    "awaiting_requirement_review",
    "awaiting_resource_selection",
    "drafting",
    "extracting_requirements",
    "running_specialists",
  ];
  const BIDS: Partial<BidListItemResponse>[] = [
    { run: null },
    ...STEPS.flatMap((step) => [{ run: at(step) }, { run: at(step, "failed") }]),
    {
      run: at("awaiting_final_approval", "completed"),
      outcome: outcome("signed_off", { gate_type: "final_readiness" }),
    },
    { status: "won", run: at("awaiting_final_approval", "completed") },
  ];
  const walk = (lists: Record<string, Pair[]>, answers: string) =>
    Object.values(lists).flatMap((list) =>
      Object.values(REVIEWS).flatMap((gates) =>
        BIDS.flatMap((more) =>
          [{ role: answers }, LOOKER].flatMap((who) =>
            ["Asha", null].map((name) => ({
              role: who.role,
              list,
              is: page({ all: list, gates, more, name, ...who }),
            })),
          ),
        ),
      ),
    );
  const shut = walk(SHUT, "solution_architect");
  const all = [...walk(LISTS, "bid_manager"), ...shut];

  it("walks all of them", () => {
    expect(shut).toHaveLength(9 * 7 * 21 * 4);
    expect(all).toHaveLength(11 * 7 * 21 * 4 + shut.length);
    expect(new Set(all.map(({ is }) => is.moment)).size).toBe(11);
  });

  it("has the band only when this person can do the thing now", () => {
    for (const { role, is } of all) {
      if (is.band === null) continue;
      expect(["bid_manager", "solution_architect"]).toContain(role);
      expect(["open", "decided"]).toContain(is.moment);
    }
    const withBand = all.filter(({ is }) => is.band !== null);
    expect(withBand.length).toBeGreaterThan(100);
  });

  it("never speaks by name to somebody who cannot answer", () => {
    for (const { role, is } of all) {
      if (role === "talent_reviewer") expect(is.title).not.toContain("Asha");
    }
  });

  it("writes whole sentences, with no hole and no word that can be false", () => {
    for (const { is } of all) {
      const parts = [is.title, is.lead, is.before?.words ?? "", is.button ?? ""];
      for (const words of parts) {
        expect(words).not.toMatch(/undefined|null|NaN|\[object|\.\.|,,| ,| \./);
        expect(words).not.toMatch(/—|any more|compliance entr|override|\bgate\b|_/i);
      }
      expect(is.title).toMatch(/^[A-Z].*\.$/);
      expect(is.lead).toMatch(/^[A-Z0-9].*\.$/);
      // A number as the page writes it, never "1 answers" or "zero". A code has one.
      const words = `${is.title} ${is.lead}`.replace(/\bA-\d\b/g, "CODE");
      expect(words).not.toMatch(/\bzero\b|\b[0-9]\b(?! Dec|:)/);
    }
  });

  it("says in heavy type what blocks, once in a lead, and nothing that does not", () => {
    const BLOCKS = /\bblocks?\b.* the sign-off\b/;
    const NOT = /\bnot block\b|\b(None|Neither)\b/;
    let heavy = 0;
    for (const { is } of all) {
      expect(is.bold.length).toBeLessThanOrEqual(1);
      const [bold = null] = is.bold;
      if (bold !== null) {
        heavy += 1;
        expect(bold).toMatch(/^[A-Z].*\.$/);
        expect(bold).not.toMatch(NOT);
      }
      // Where somebody still has to look after the review, that is the news.
      if (bold !== null && / a person\.$/.test(bold)) continue;
      const said = is.lead.split(/(?<=\.) /).filter((one) => BLOCKS.test(one) && !NOT.test(one));
      expect(said).toEqual(bold === null ? [] : [bold]);
    }
    expect(heavy).toBeGreaterThan(100);
  });

  it("counts as met exactly the rows that stand under Met", () => {
    for (const list of Object.values(LISTS)) {
      const rows = rowsFrom(list);
      const counts = countsOf(rows);
      const chips = chipCounts(rows, "change");
      expect([counts.met, counts.need, counts.blocks]).toEqual([
        chips.met,
        chips.need,
        chips.blocks,
      ]);
      expect([counts.mine, counts.waiting]).toEqual([counts.need, 0]);
    }
    for (const list of Object.values(SHUT)) {
      const rows = rowsFrom(list);
      const counts = countsOf(rows);
      const chips = chipCounts(rows, "change");
      expect([counts.met, counts.mine, counts.blocks]).toEqual([
        chips.met,
        chips.need,
        chips.blocks,
      ]);
      expect(counts.mine + counts.waiting).toBe(counts.need);
    }
  });

  // Nobody is sent to an answer that is closed to them, and it is not kept from them
  // that it is there.
  it("says “you” of their own alone, and whom the others wait for", () => {
    const ONE_TO_THREE = ["", "one", "two", "three"];
    let waited = 0;
    for (const { role, list, is } of shut) {
      if (role !== "solution_architect" || is.moment !== "open") continue;
      const { mine, waiting } = countsOf(rowsFrom(list));
      const needs = /(?<!nothing) (?:needs?|were|was) (?:you|not checked)\b/i.test(is.title);
      expect(needs, is.title).toBe(mine > 0);
      if (needs) expect(is.title.toLowerCase()).toContain(`${ONE_TO_THREE[mine]} `);
      if (waiting === 0) continue;
      waited += 1;
      expect(`${is.title} ${is.lead}`).toMatch(/\bwaits? for somebody else\b/);
      expect(is.lead).toContain(`${WHO_ANSWERS} can answer ${waiting === 1 ? "it" : "them"}.`);
    }
    expect(waited).toBeGreaterThan(5);
  });

  it("does not speak of a list that is not on the page", () => {
    for (const { is } of all) {
      if (hasList({ is: is.moment } as never)) continue;
      expect(`${is.title} ${is.lead}`).not.toMatch(/\bbelow\b|first on the list|here/);
    }
  });
});

import { describe, expect, it } from "vitest";
import type { RequirementDetailResponse, RequirementNeedsLook } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { CATEGORIES, groupName, groupRank } from "../requirementList/groups";
import { placeWords, shortName } from "../requirementList/places";
import {
  checkingWords,
  doneWords,
  hasNoAnswer,
  noAnswerWords,
  nothingChecked,
  openWords,
  rowButtons,
  rowMeta,
  rowState,
} from "./rowWords";
import type { RowMode } from "./rowWords";
import {
  ASHA,
  VIEW,
  VIKRAM,
  looked,
  marked,
  needing,
  place,
  requirement,
  review,
  setAside,
} from "./testRequirements";

const plain = (words: Rich | null) =>
  words === null ? null : words.map((part) => (typeof part === "string" ? part : part.b)).join("");
const says = (
  one: RequirementDetailResponse,
  mode: RowMode = "change",
  reasoning = one.check_reasoning,
  underAside = false,
) => plain(openWords(one, mode, ASHA.id, reasoning ?? null, { underAside, view: VIEW }));
const buttons = (one: RequirementDetailResponse, mode: RowMode = "change") =>
  rowButtons(one, mode).map(({ words }) => words);

// A Record, so that a reason the api adds fails to compile here first.
const NEEDS: Record<
  RequirementNeedsLook,
  {
    one: RequirementDetailResponse;
    state: string;
    tone: string;
    asked: string;
    told: string;
    acts: string[];
  }
> = {
  not_on_page: {
    one: needing("EXP-002"),
    state: "Does not match",
    tone: "alarm",
    asked: "The page says something else. It asks for two similar works, not three.",
    told: "The page says something else. It asks for two similar works, not three.",
    acts: ["Correct it", "It is right as it is", "Set it aside"],
  },
  did_not_match: {
    one: needing("EXP-002", "did_not_match"),
    state: "Does not match",
    tone: "alarm",
    asked:
      "TenderOS could not match it to its page. Read it against the page, or have TenderOS check it again.",
    told: "TenderOS could not match it to its page.",
    acts: ["Correct it", "It is right as it is", "Check it again", "Set it aside"],
  },
  not_mandatory_on_page: {
    one: needing("STAFF-003", "not_mandatory_on_page"),
    state: "May be optional",
    tone: "slate",
    asked: "The page does not say you must. The page says it is preferred.",
    told: "The page does not say you must. The page says it is preferred.",
    acts: ["Make it optional", "It is mandatory", "Change it"],
  },
  not_checked: {
    one: needing("COM-001", "not_checked"),
    state: "Not checked",
    tone: "slate",
    asked:
      "TenderOS could not check this one. Read it against the page yourself, or have TenderOS try again.",
    told: "TenderOS could not check this one.",
    acts: ["It is right as it is", "Check it again", "Change it", "Set it aside"],
  },
  source_changed: {
    one: marked("TECH-003"),
    state: "Look again",
    tone: "slate",
    asked: "Its file was replaced. Does it still hold in the new version?",
    told: "Its file was replaced.",
    acts: ["It still holds", "Change it", "Set it aside"],
  },
};

describe("a row that needs a look", () => {
  it.each(Object.entries(NEEDS))("%s", (_why, { one, state, tone, asked, told, acts }) => {
    expect(rowState(one, "change", ASHA.id)).toEqual({ words: state, tone });
    expect(says(one)).toBe(asked);
    expect(buttons(one)).toEqual(acts);
    expect(rowButtons(one, "change").filter(({ look }) => look === "primary")).toHaveLength(1);

    // To somebody who may only look: the same state, and nothing is asked.
    expect(rowState(one, "look", ASHA.id).words).toBe(state);
    expect(says(one, "look")).toBe(told);
    expect(buttons(one, "look")).toEqual([]);

    // Nobody knows while TenderOS reads, and nobody can look once it is over.
    expect(rowState(one, "reading", ASHA.id)).toEqual({ words: "Mandatory", tone: null });
    expect(says(one, "reading")).toBeNull();
    expect(rowState(one, "kept", ASHA.id)).toEqual({ words: "Mandatory", tone: null });
    for (const mode of ["reading", "kept"] as const) expect(buttons(one, mode)).toEqual([]);
  });

  it("reads well without the model's words", () => {
    expect(says(needing("A-1"), "change", null)).toBe("The page says something else.");
    expect(says(needing("A-1"), "change", "  ")).toBe("The page says something else.");
  });

  it("the other two things that become of a file", () => {
    const with_ = (source_mark_reason: "not_a_source" | "text_gone") =>
      says(marked("A-1", { source_mark_reason }));
    expect(with_("not_a_source")).toBe(
      "Its file is not read for requirements any more. Does it still hold?",
    );
    expect(with_("text_gone")).toBe(
      "The text it came from is gone from its file. Does it still hold?",
    );
  });

  it("takes needs_look and nothing behind it", () => {
    // Not verified, and the api asks for no look: a person has settled it.
    const settled = looked("A-1", "confirmed", ASHA, { verified: false });
    expect(rowState(settled, "change", ASHA.id).words).toBe("Confirmed by you");
    expect(says(settled)).toBe("Confirmed by you on 20 Dec.");
  });

  it("being checked: its state says so, and its buttons wait", () => {
    const one = needing("A-1", "not_checked");
    expect(rowState(one, "change", ASHA.id, { checking: "queued" })).toEqual({
      words: "Checking",
      tone: "slate",
      working: true,
    });
    expect(rowButtons(one, "change", { checking: "running" })).toEqual([]);
    expect(plain(checkingWords("queued", "page"))).toBe("This check is waiting its turn.");
    expect(plain(checkingWords("running", "page"))).toBe(
      "TenderOS is checking it against its page.",
    );
    expect(plain(checkingWords("running", "compliance"))).toBe(
      "TenderOS is checking its compliance.",
    );
  });
});

describe("a row that needs none", () => {
  it("is mandatory or optional, and can be confirmed once", () => {
    expect(rowState(requirement("A-1"), "change", ASHA.id)).toEqual({
      words: "Mandatory",
      tone: null,
    });
    expect(rowState(requirement("A-1", { mandatory: false }), "change", ASHA.id)).toEqual({
      words: "Optional",
      tone: null,
      light: true,
    });
    expect(says(requirement("A-1"))).toBeNull();
    expect(buttons(requirement("A-1"))).toEqual([
      "Change it",
      "It is right as it is",
      "Set it aside",
    ]);
    // A second yes is not recorded, so it is not offered.
    expect(buttons(looked("A-1"))).toEqual(["Change it", "Set it aside"]);
  });

  it("says what was done, by whom and when", () => {
    expect(says(looked("A-1", "changed", VIKRAM))).toBe("Changed by Vikram Menon on 20 Dec.");
    expect(says(looked("A-1"))).toBe("Confirmed by you on 20 Dec.");
    const did = (what: Parameters<typeof review>[0]) => doneWords(review(what, VIKRAM), ASHA.id);
    expect([did("joined"), did("split"), did("brought_back"), did("set_aside")]).toEqual([
      "Joined by Vikram Menon",
      "Split by Vikram Menon",
      "Brought back by Vikram Menon",
      "Set aside by Vikram Menon",
    ]);
    // Somebody whose account is gone.
    expect(doneWords(review("confirmed", { id: "u-x", name: null }), ASHA.id)).toBe("Confirmed");
  });

  it("set aside, in every mode, with its way back only for somebody who may", () => {
    for (const mode of ["change", "look", "reading", "kept"] as const) {
      expect(rowState(setAside("A-1"), mode, ASHA.id)).toEqual({ words: "Set aside", tone: null });
    }
    expect(says(setAside("A-1"))).toBe(
      "Set aside by you on 20 Dec. TenderOS checks nothing against this.",
    );
    expect(buttons(setAside("A-1"))).toEqual(["Bring it back"]);
    expect(buttons(setAside("A-1"), "look")).toEqual([]);
  });

  it("set aside, under the heading that says what it means: only who and when", () => {
    expect(says(setAside("A-1"), "change", null, true)).toBe("Set aside by you on 20 Dec.");
    // Nobody is known to have done it, so there is nothing left to say.
    expect(says(setAside("A-1", { last_review: null }), "change", null, true)).toBeNull();
    expect(nothingChecked(1)).toBe("TenderOS checks nothing against this.");
    expect(nothingChecked(2)).toBe("TenderOS checks nothing against these.");
  });

  it("marks what somebody did, which the open row says again with the day", () => {
    expect(rowState(looked("A-1"), "change", ASHA.id)).toEqual({
      words: "Confirmed by you",
      tone: null,
      did: true,
    });
    expect(rowState(looked("A-1", "changed", VIKRAM), "kept", ASHA.id).did).toBe(true);
    expect(rowState(requirement("A-1"), "change", ASHA.id).did).toBeUndefined();
    // Signed off: the open row says why it needed a look, not who had looked.
    const needed = needing("A-1", "not_on_page", { last_review: review("brought_back") });
    expect(rowState(needed, "kept", ASHA.id).did).toBeUndefined();
  });

  it("has no compliance answer only when the api says so", () => {
    expect(hasNoAnswer(requirement("A-1", { compliance_checked: false }))).toBe(true);
    expect(hasNoAnswer(requirement("A-1", { compliance_checked: true }))).toBe(false);
    expect(hasNoAnswer(setAside("A-1", { compliance_checked: false }))).toBe(false);
    expect(plain(noAnswerWords("A bid manager or an admin"))).toBe(
      "It has no compliance answer yet. A bid manager or an admin can have it checked.",
    );
    expect(plain(noAnswerWords(null))).toBe("It has no compliance answer yet.");
  });

  it("with no compliance answer has a pill of its own, unless it needs a look", () => {
    const pill = { words: "No compliance answer", tone: "slate" };
    const state = (one: RequirementDetailResponse) =>
      rowState(one, "change", ASHA.id, { unanswered: true });
    expect(state(looked("A-1", "brought_back"))).toEqual(pill);
    expect(state(requirement("A-1"))).toEqual(pill);
    expect(state(needing("A-1")).words).toBe("Does not match");
    // Whether it is a must is nowhere else in the row then.
    const back = looked("EXP-002", "brought_back");
    expect(rowMeta(back, state(back))).toEqual({
      words: "p. 17 · EXP-002 · Mandatory",
      narrow: null,
    });
  });

  it("the button that asks for one is a second button, before 'Change it'", () => {
    const acts = (one: RequirementDetailResponse, mode: RowMode = "change") =>
      rowButtons(one, mode, { asksCompliance: true }).map(({ words, look }) => [words, look]);
    const ASK = ["Check its compliance", "secondary"];
    expect(acts(looked("A-1", "brought_back"))).toEqual([
      ASK,
      ["Change it", "secondary"],
      ["Set it aside", "text"],
    ]);
    expect(acts(needing("A-1", "not_checked")).map(([words]) => words)).toEqual([
      "It is right as it is",
      "Check it again",
      "Check its compliance",
      "Change it",
      "Set it aside",
    ]);
    // "Correct it" stands first there, and there is no "Change it".
    expect(acts(needing("A-1")).map(([words]) => words)).toEqual([
      "Correct it",
      "It is right as it is",
      "Check its compliance",
      "Set it aside",
    ]);
    // An approver changes nothing here, and may ask for it.
    expect(acts(looked("A-1"), "look")).toEqual([ASK]);
  });

  it("splitting and joining stand before 'Set it aside', on a row with no doubt on it", () => {
    const acts = (
      one: RequirementDetailResponse,
      mode: RowMode = "change",
      shapes: ("split" | "join")[] = ["split", "join"],
    ) => rowButtons(one, mode, { shapes }).map(({ words }) => words);
    expect(acts(requirement("A-1"))).toEqual([
      "Change it",
      "It is right as it is",
      "Split it",
      "Join it",
      "Set it aside",
    ]);
    expect(acts(looked("A-1"))).toEqual(["Change it", "Split it", "Join it", "Set it aside"]);
    expect(acts(looked("A-1"), "change", ["split"])).toEqual([
      "Change it",
      "Split it",
      "Set it aside",
    ]);
    // Even when the page asks for them.
    expect(acts(needing("A-1", "not_checked"))).not.toContain("Split it");
    expect(acts(setAside("A-1"))).toEqual(["Bring it back"]);
    for (const mode of ["look", "reading", "kept"] as const) {
      expect(acts(looked("A-1"), mode)).toEqual([]);
    }
  });
});

describe("the line under the words", () => {
  const meta = (one: RequirementDetailResponse, mode: RowMode = "change") =>
    rowMeta(one, rowState(one, mode, ASHA.id));

  it("says the place and the code, and the kind where the state says something else", () => {
    expect(meta(requirement("EXP-002"))).toEqual({
      words: "p. 17 · EXP-002",
      narrow: "Mandatory",
    });
    expect(meta(looked("EXP-002"))).toEqual({
      words: "p. 17 · EXP-002 · Mandatory",
      narrow: null,
    });
    // The pill is there on a narrow window too.
    expect(meta(needing("EXP-002"))).toEqual({ words: "p. 17 · EXP-002", narrow: null });
    expect(meta(setAside("EXP-002")).narrow).toBe("Set aside");
  });

  it("counts the other places, and says less when there is none", () => {
    const three = [place(), place({ page_num: 41 }), place({ page_num: 42 })];
    expect(meta(requirement("A-1", { citations: three })).words).toBe("p. 17 and two more · A-1");
    expect(meta(requirement("A-1", { citations: [] })).words).toBe("A-1");
  });

  it("names a file that is not the tender", () => {
    const annexure = place({
      document_kind: "other",
      document_filename: "Annexure_A_technical.pdf",
      page_num: 4,
    });
    expect(placeWords(annexure)).toBe("Annexure A, p. 4");
    const word = place({
      document_kind: "other",
      document_filename: "Forms.docx",
      page_num: null,
      page_count: null,
      heading_path: ["Form 2", "Declaration"],
    });
    expect(placeWords(word)).toMatch(/^Forms\.docx, .*Declaration/);
    expect(placeWords({ ...word, heading_path: [] })).toBe("Forms.docx");
  });

  it.each([
    ["Annexure_A_technical.pdf", "Annexure A"],
    ["ANNEXURE-iv.docx", "Annexure IV"],
    ["Corrigendum_1.pdf", "Corrigendum 1"],
    ["Corrigendum No. 12 dated.pdf", "Corrigendum 12"],
    ["Schedule B.xlsx", "Schedule B"],
    // Not a letter or a number after it: said whole.
    ["Annexure_forms.docx", "Annexure_forms.docx"],
    ["Partnership_deed.pdf", "Partnership_deed.pdf"],
    ["Technical annexure A.pdf", "Technical annexure A.pdf"],
    ["निविदा.pdf", "निविदा.pdf"],
  ])("%s is %s", (file, name) => {
    expect(shortName(file)).toBe(name);
  });
});

describe("groups", () => {
  it("nine, in the page's order, and one the page does not know is 'Everything else'", () => {
    expect(CATEGORIES.map(({ words }) => words)).toEqual([
      "Who may bid",
      "What you have done before",
      "The work itself",
      "Your people",
      "Money",
      "Legal",
      "Security",
      "How to send it",
      "Everything else",
    ]);
    expect(groupName("a new one")).toBe("Everything else");
    expect(groupRank("a new one")).toBe(8);
  });
});

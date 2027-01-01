import { describe, expect, it } from "vitest";

import type { ComplianceLoweredBecause } from "../api/client";
import type { AnswerMode } from "./answers";
import { decidedBy, saidWords, tenderosReason, whoOf } from "./answerWords";
import { answerState, openWords, questionOf, rowMeta, rowSentence } from "./rowWords";
import {
  ACCOUNTS,
  CITED,
  GUARANTEE,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  READER,
  VIKRAM,
  answered,
  changed,
  closed,
  confirmed,
  decision,
  openedAgain,
  paper,
  reworded,
  rowOf,
  unchecked,
  withoutProof,
  wroteAfter,
} from "./testCompliance";
import type { Pair } from "./testCompliance";
import { place } from "../requirements/testRequirements";

// Each state of an answer in words. A is Asha, who reads the page, unless a test
// says otherwise.

const GONE = { id: "u-gone", name: null };

const sentence = (pair: Pair, mode: AnswerMode = "change") => {
  const { before, reason } = rowSentence(rowOf(pair, mode), mode, READER);
  return [before, reason].filter(Boolean).join(" ");
};
const open = (pair: Pair, mode: AnswerMode = "change") =>
  openWords(rowOf(pair, mode), mode, READER).map((words) => words.join(""));
const pill = (pair: Pair, mode: AnswerMode = "change") => {
  const { words, tone } = answerState(rowOf(pair, mode), mode);
  return tone === null ? words : `${words} (${tone})`;
};

const WHY = "TenderOS says why of A-1.";
const THEIRS = "A person says why of A-1.";

describe("a row's state and its sentence", () => {
  it.each<[string, Pair, string, string]>([
    ["A: not checked", unchecked("A-1"), "Not checked (slate)", "TenderOS has not checked it yet."],
    [
      "B: its words changed",
      reworded(answered("A-1")),
      "Look again (slate)",
      `Its words changed after it was answered. ${WHY}`,
    ],
    [
      "C: and TenderOS has answered the new ones",
      reworded(answered("A-1"), { answers: true }),
      "Look again (slate)",
      `TenderOS has answered the new words: ${WHY}`,
    ],
    [
      "D: against a person's answer",
      reworded(changed("A-1", "fully_compliant", { tenderos: "partially_compliant" }), {
        answers: true,
      }),
      "Look again (slate)",
      `You said met on 19 Dec, before its words changed. TenderOS says partly met for the new words: ${WHY}`,
    ],
    [
      "D: and says the same",
      reworded(changed("A-1", "fully_compliant", { tenderos: "fully_compliant" }), {
        answers: true,
      }),
      "Look again (slate)",
      `You said met on 19 Dec. TenderOS says met now too: ${WHY}`,
    ],
    [
      "E: opened again",
      openedAgain("A-1", "fully_compliant"),
      "Look again (slate)",
      `You said met on 19 Dec. TenderOS now says partly met: ${WHY}`,
    ],
    [
      "E: a colleague's, and TenderOS says the same",
      openedAgain("A-1", "fully_compliant", {
        by: VIKRAM,
        tenderos: "fully_compliant",
        noProof: true,
      }),
      "Look again (slate)",
      `Vikram Menon said met on 19 Dec. TenderOS says met now too: ${WHY}`,
    ],
    [
      "E: of somebody who has no account any more",
      openedAgain("A-1", "non_compliant", { by: GONE }),
      "Look again (slate)",
      `Somebody said not met on 19 Dec. TenderOS now says partly met: ${WHY}`,
    ],
    ["F: not met", answered("A-1", "non_compliant"), "Not met (alarm)", WHY],
    ["G: partly met", answered("A-1", "partially_compliant"), "Partly met (slate)", WHY],
    ["H: no proof", answered("A-1", "evidence_unavailable"), "No proof (alarm)", WHY],
    ["I: ask", answered("A-1", "clarification_required"), "Ask the client (slate)", WHY],
    ["J: a person's own", changed("A-1", "non_compliant"), "Not met (alarm)", THEIRS],
    [
      "K: met, and nothing counts",
      withoutProof(answered("A-1")),
      "No valid proof (alarm)",
      "This is answered met, but no proof that counts stands behind it.",
    ],
    [
      "K: partly met",
      withoutProof(confirmed(answered("A-1", "partially_compliant"))),
      "No valid proof (alarm)",
      "This is answered partly met, but no proof that counts stands behind it.",
    ],
    ["L: met", answered("A-1"), "Met", WHY],
    ["M: a person's own met", changed("A-1", "fully_compliant"), "Met", THEIRS],
  ])("%s", (_name, pair, state, words) => {
    expect(pill(pair)).toBe(state);
    expect(sentence(pair)).toBe(words);
  });

  it("ends in a full stop where there is no reason to give", () => {
    const silent = { automated_reasoning_summary: null };
    const { one, entry } = openedAgain("A-1", "fully_compliant");
    expect(sentence({ one, entry: { ...entry!, ...silent } })).toBe(
      "You said met on 19 Dec. TenderOS now says partly met.",
    );
    expect(sentence(answered("A-1", "non_compliant", silent))).toBe("");
  });

  it("says no more than the answer on a list that nobody can answer any more", () => {
    const again = openedAgain("A-1", "fully_compliant");
    expect(pill(again, "kept")).toBe("Met");
    expect(sentence(again, "kept")).toBe(THEIRS);
    expect(open(again, "kept")).toEqual([`TenderOS says partly met: ${WHY}`]);
    expect(pill(reworded(answered("A-1", "non_compliant")), "kept")).toBe("Not met (alarm)");
    expect(open(unchecked("A-1"), "kept")).toEqual([]);
    // It is a fact, and not something to do.
    expect(pill(withoutProof(answered("A-1")), "kept")).toBe("No valid proof (alarm)");
  });

  it("says the status of an answer it does not know as the api has it", () => {
    expect(saidWords("met_with_conditions")).toBe("met with conditions");
  });
});

describe("TenderOS lowered its answer", () => {
  it.each<[ComplianceLoweredBecause, string]>([
    ["none_cited", "TenderOS could not name any proof for this."],
    ["expired", "What TenderOS found as proof has run out."],
    ["unverified", "What TenderOS found as proof has not been verified yet."],
    ["withdrawn", "What TenderOS found as proof has been archived."],
    ["none_valid", "None of the proof TenderOS found for this counts."],
    ["only_part_valid", "Only part of the proof TenderOS found for this counts."],
  ])("%s takes the place of its stored sentence, which still says met", (because, words) => {
    const lowered = answered("A-1", "evidence_unavailable", {
      automated_lowered_because: because,
      reasoning_summary: "Your certificate covers this.",
      automated_reasoning_summary: "Your certificate covers this.",
    });
    expect(sentence(lowered)).toBe(words);
    expect(tenderosReason(lowered.entry!)).toBe(words);
  });

  it("says it after 'TenderOS now says' too, and never in place of a person's own words", () => {
    const { one, entry } = openedAgain("A-1", "fully_compliant", {
      tenderos: "evidence_unavailable",
    });
    const again = { one, entry: { ...entry!, automated_lowered_because: "expired" as const } };
    expect(sentence(again)).toBe(
      "You said met on 19 Dec. TenderOS now says no proof: What TenderOS found as proof has run out.",
    );
    const kept = changed("A-1", "fully_compliant");
    expect(
      sentence({ one: kept.one, entry: { ...kept.entry!, automated_lowered_because: "expired" } }),
    ).toBe(THEIRS);
  });
});

describe("the line under it", () => {
  it("has the page, the code, whether it is mandatory, and who said yes", () => {
    expect(rowMeta(rowOf(answered("SEC-001")), READER)).toBe("p. 17 · SEC-001 · Mandatory");
    expect(rowMeta(rowOf(confirmed(answered("SEC-001"))), READER)).toBe(
      "p. 17 · SEC-001 · Mandatory · confirmed by you",
    );
    expect(
      rowMeta(
        rowOf(changed("SEC-001", "non_compliant", { by: VIKRAM }, { mandatory: false })),
        READER,
      ),
    ).toBe("p. 17 · SEC-001 · Optional · changed by Vikram Menon");
  });

  it("does not say it of an answer that has to be looked at again", () => {
    expect(rowMeta(rowOf(openedAgain("SEC-001", "fully_compliant")), READER)).toBe(
      "p. 17 · SEC-001 · Mandatory",
    );
  });

  it("names the file of another document, and nothing where no place is known", () => {
    const annexure = place({
      document_filename: "Annexure_A_technical.pdf",
      document_kind: "other",
      page_num: 4,
    });
    expect(
      rowMeta(rowOf(answered("SEC-001", undefined, {}, { citations: [annexure] })), READER),
    ).toBe("Annexure A, p. 4 · SEC-001 · Mandatory");
    expect(rowMeta(rowOf(answered("SEC-001", undefined, {}, { citations: [] })), READER)).toBe(
      "SEC-001 · Mandatory",
    );
  });

  it("takes TenderOS's answer as a yes to it, and gives nobody a name that is not known", () => {
    expect(decidedBy(decision("took_tenderos_answer"), READER)).toBe("confirmed by you");
    expect(decidedBy(decision("confirmed_with_others", VIKRAM), READER)).toBe(
      "confirmed by Vikram Menon",
    );
    expect(decidedBy(decision("changed", GONE), READER)).toBe("changed by somebody");
    // With nobody signed in no decision is "yours".
    expect(whoOf(decision("confirmed", { id: "u", name: "Dev Kapoor" }), { myId: null })).toBe(
      "Dev Kapoor",
    );
  });
});

describe("what the open row adds", () => {
  it("says of one that is not checked that nobody can answer it yet", () => {
    expect(open(unchecked("A-1"))).toEqual(["Nobody can answer it until it is checked."]);
  });

  it("adds nothing to TenderOS's own answer", () => {
    expect(open(answered("A-1", "non_compliant"))).toEqual([]);
    expect(open(confirmed(answered("A-1")))).toEqual([]);
    expect(open(withoutProof(answered("A-1")))).toEqual([]);
  });

  it("shows TenderOS's answer beside a person's own", () => {
    expect(open(changed("A-1", "fully_compliant"))).toEqual([`TenderOS says not met: ${WHY}`]);
    expect(open(changed("A-1", "non_compliant"))).toEqual([`TenderOS says the same: ${WHY}`]);
    const { one, entry } = changed("A-1", "fully_compliant");
    expect(open({ one, entry: { ...entry!, analysis_for_current_wording: false } })).toEqual([
      "TenderOS has not checked the new words yet.",
    ]);
  });

  it("says whose answer it is and why when no proof counts behind a person's", () => {
    const words = (by?: typeof VIKRAM) =>
      open(
        changed("A-1", "fully_compliant", {
          by,
          noProof: true,
          tenderos: "evidence_unavailable",
          why: "The client accepts the old certificate.",
        }),
      );
    expect(words()).toEqual([
      "You said met on 19 Dec: The client accepts the old certificate.",
      `TenderOS says no proof: ${WHY}`,
    ]);
    expect(words(VIKRAM)[0]).toBe(
      "Vikram Menon said met on 19 Dec: The client accepts the old certificate.",
    );
  });

  it("gives the person's reason beside TenderOS's where the two differ", () => {
    expect(open(openedAgain("A-1", "fully_compliant"))).toEqual([`Your reason: ${THEIRS}`]);
    expect(open(openedAgain("A-1", "fully_compliant", { by: VIKRAM }))).toEqual([
      `Vikram Menon's reason: ${THEIRS}`,
    ]);
    expect(open(openedAgain("A-1", "fully_compliant", { by: GONE }))).toEqual([
      `Their reason: ${THEIRS}`,
    ]);
  });

  it("says who changed the words, and when", () => {
    expect(open(reworded(answered("A-1"), { by: VIKRAM }))).toEqual([
      "Vikram Menon changed its words today.",
      "TenderOS has not checked the new words yet.",
    ]);
    expect(open(reworded(answered("A-1"), { answers: true }))).toEqual([
      "You changed its words today.",
    ]);
  });

  it("names nobody when the requirement's last change is not that one", () => {
    const nobody = "Its words changed today.";
    expect(open(reworded(answered("A-1"), { by: null }))[0]).toBe(nobody);
    const { one, entry } = reworded(answered("A-1"), { by: VIKRAM });
    const later = { ...one.last_review!, at: "2026-12-21T05:00:00Z" };
    expect(open({ one: { ...one, last_review: later }, entry })[0]).toBe(nobody);
    // A yes to the requirement changes no word of it.
    const yes = { ...one.last_review!, what: "confirmed" as const };
    expect(open({ one: { ...one, last_review: yes }, entry })[0]).toBe(nobody);
  });
});

// What stands in place of a reason that this person may not read. Asha is a solution
// architect here.
describe("an answer that is closed to whoever reads it", () => {
  const both = [paper(ACCOUNTS, CITED), paper(GUARANTEE)];
  const READ = `TenderOS read ${ACCOUNTS} for this answer, and your role cannot open it.`;
  const FOR_THAT = `It read ${ACCOUNTS} for that, and your role cannot open it.`;

  it.each<[string, Pair, string]>([
    ["a paper was read for it", closed(answered("A-1", "non_compliant")), READ],
    [
      "several were",
      closed(answered("A-1", "non_compliant"), paper(ACCOUNTS), paper(GUARANTEE)),
      `TenderOS read ${ACCOUNTS} and ${GUARANTEE} for this answer, and your role cannot open them.`,
    ],
    [
      "one is among its proof: then it is that one",
      closed(answered("A-1", "non_compliant"), ...both),
      `This answer rests on ${ACCOUNTS}, which your role cannot open.`,
    ],
    ["met", closed(confirmed(answered("A-1"))), READ],
    [
      "a colleague's reason: nobody knows that it speaks of them",
      closed(changed("A-1", "fully_compliant", { by: VIKRAM })),
      `Vikram Menon's reason may mention ${ACCOUNTS}, which your role cannot open.`,
    ],
    [
      "one's own, in another role now",
      closed(changed("A-1", "fully_compliant")),
      `Your reason may mention ${ACCOUNTS}, which your role cannot open.`,
    ],
    [
      "of somebody who has no account any more",
      closed(changed("A-1", "fully_compliant", { by: GONE })),
      `Their reason may mention ${ACCOUNTS}, which your role cannot open.`,
    ],
    [
      "its words changed",
      closed(reworded(answered("A-1"))),
      `Its words changed after it was answered. ${READ}`,
    ],
    [
      "and TenderOS has answered the new ones",
      closed(reworded(answered("A-1"), { answers: true })),
      `TenderOS has answered the new words. ${FOR_THAT}`,
    ],
    [
      "TenderOS's newer one alone",
      closed(openedAgain("A-1", "fully_compliant", { by: VIKRAM }), paper(ACCOUNTS, LATEST_ONLY)),
      `Vikram Menon said met on 19 Dec. TenderOS now says partly met. ${FOR_THAT}`,
    ],
    [
      "and it says the same",
      closed(
        openedAgain("A-1", "fully_compliant", { tenderos: "fully_compliant" }),
        paper(ACCOUNTS, LATEST_ONLY),
        paper(GUARANTEE, LATEST_ONLY),
      ),
      `You said met on 19 Dec. TenderOS says met now too. It read ${ACCOUNTS} and ${GUARANTEE} for that, and your role cannot open them.`,
    ],
    [
      "TenderOS's for the new words, against a person's",
      closed(
        reworded(changed("A-1", "fully_compliant"), { answers: true }),
        paper(ACCOUNTS, LATEST_ONLY),
      ),
      `You said met on 19 Dec, before its words changed. TenderOS says not met for the new words. ${FOR_THAT}`,
    ],
    [
      "the person's alone: TenderOS's newer one is read",
      closed(openedAgain("A-1", "fully_compliant"), paper(ACCOUNTS, IN_EFFECT_ONLY)),
      `You said met on 19 Dec. TenderOS now says partly met: ${WHY}`,
    ],
    // Everybody reads the same of these two: nothing is missing.
    [
      "no proof counts behind it",
      closed(withoutProof(answered("A-1"))),
      "This is answered met, but no proof that counts stands behind it.",
    ],
    [
      "TenderOS had to lower it",
      closed(
        answered("A-1", "evidence_unavailable", { automated_lowered_because: "expired" }),
        paper(ACCOUNTS, CITED),
      ),
      "What TenderOS found as proof has run out.",
    ],
  ])("%s", (_name, pair, words) => {
    expect(sentence(pair)).toBe(words);
  });

  it("names only the papers that were read for that side of it", () => {
    const pair = closed(
      openedAgain("A-1", "fully_compliant"),
      paper(ACCOUNTS, LATEST_ONLY),
      paper(GUARANTEE, IN_EFFECT_ONLY),
    );
    expect(sentence(pair)).toBe(
      `You said met on 19 Dec. TenderOS now says partly met. ${FOR_THAT}`,
    );
    expect(open(pair)).toEqual([
      `Your reason may mention ${GUARANTEE}, which your role cannot open.`,
    ]);
  });

  it("names three papers at most, and how many more there are", () => {
    const five = ["A", "B", "C", "D", "E"].map((name) => paper(name));
    expect(sentence(closed(answered("A-1", "non_compliant"), ...five))).toBe(
      "TenderOS read A, B, C and two more for this answer, and your role cannot open them.",
    );
  });

  it("is said of the answer alone on a list that nobody can answer any more", () => {
    expect(sentence(closed(reworded(answered("A-1"))), "kept")).toBe(READ);
    const pair = closed(openedAgain("A-1", "fully_compliant"), paper(ACCOUNTS, LATEST_ONLY));
    expect(sentence(pair, "kept")).toBe(THEIRS);
    expect(open(pair, "kept")).toEqual([`TenderOS says partly met. ${FOR_THAT}`]);
  });

  describe("open", () => {
    it("says nothing twice", () => {
      expect(open(closed(answered("A-1", "non_compliant")))).toEqual([]);
    });

    it("what TenderOS says beside a person's own", () => {
      expect(open(closed(changed("A-1", "fully_compliant", { by: VIKRAM })))).toEqual([
        `TenderOS says not met. ${FOR_THAT}`,
      ]);
      expect(open(closed(changed("A-1", "non_compliant"), paper(ACCOUNTS, LATEST_ONLY)))).toEqual([
        `TenderOS says the same. ${FOR_THAT}`,
      ]);
    });

    it("a person's own behind which no proof counts", () => {
      const pair = withoutProof(changed("A-1", "fully_compliant", { by: VIKRAM }));
      expect(open(closed(pair))).toEqual([
        `Vikram Menon said met on 19 Dec. Vikram Menon's reason may mention ${ACCOUNTS}, which your role cannot open.`,
        `TenderOS says not met. ${FOR_THAT}`,
      ]);
    });

    // They read all there is to read, and find fewer buttons under it.
    it("that it is closed, to somebody who answers, where the page has its own words for why", () => {
      const noProof = closed(withoutProof(answered("A-1")));
      expect(open(noProof)).toEqual([READ]);
      const lowered = closed(
        answered("A-1", "evidence_unavailable", { automated_lowered_because: "expired" }),
        paper(ACCOUNTS, CITED),
      );
      expect(open(lowered)).toEqual([
        `This answer rests on ${ACCOUNTS}, which your role cannot open.`,
      ]);
      const { one, entry } = openedAgain("A-1", "fully_compliant", {
        tenderos: "evidence_unavailable",
      });
      const again = closed(
        { one, entry: { ...entry!, automated_lowered_because: "expired" } },
        paper(ACCOUNTS, LATEST_ONLY),
      );
      expect(open(again)).toEqual([
        `Your reason: ${THEIRS}`,
        `TenderOS read ${ACCOUNTS} for its own answer, and your role cannot open it.`,
      ]);
      // Its answer to the older words is on nobody's page, closed or not.
      const older = reworded({ one, entry: again.entry! });
      expect(open(older)).toEqual([
        "You changed its words today.",
        "TenderOS has not checked the new words yet.",
      ]);
      for (const mode of ["look", "kept"] as const) {
        expect(open(noProof, mode)).toEqual([]);
        expect(open(lowered, mode)).toEqual([]);
      }
      // What everybody reads is not said to be closed to somebody who can open it.
      expect(open(withoutProof(answered("A-1")))).toEqual([]);
    });

    it("that there is a question for the client, where there is one", () => {
      const ask = answered("A-1", "clarification_required", { question: "Which turnover?" });
      const CLOSED = "There is a question for the client. It is closed for the same reason.";
      expect(open(closed(ask))).toEqual([CLOSED]);
      expect(open(closed(ask), "kept")).toEqual([CLOSED]);
      expect(questionOf(rowOf(closed(ask)))).toBeNull();
      expect(open(closed(answered("A-1", "clarification_required")))).toEqual([]);
      // Somebody has answered otherwise: it is not something to do.
      const { one, entry } = changed("A-1", "fully_compliant", {
        tenderos: "clarification_required",
      });
      expect(
        open(closed({ one, entry: { ...entry!, question: "Which turnover?" } })),
      ).not.toContain(CLOSED);
    });
  });

  it("to somebody who may open the papers it reads as any other", () => {
    for (const pair of [
      answered("A-1", "non_compliant"),
      changed("A-1", "fully_compliant"),
      openedAgain("A-1", "fully_compliant"),
      withoutProof(answered("A-1")),
    ]) {
      expect(sentence(wroteAfter(pair))).toBe(sentence(pair));
      expect(open(wroteAfter(pair))).toEqual(open(pair));
    }
  });
});

describe("the question for the client", () => {
  const QUESTION = "Does the 180 days run from the opening of the bids?";

  it("is there when that is the answer, whoever has said yes to it", () => {
    const ask = answered("A-1", "clarification_required", { question: QUESTION });
    expect(questionOf(rowOf(ask))).toBe(QUESTION);
    expect(questionOf(rowOf(confirmed(ask)))).toBe(QUESTION);
    expect(questionOf(rowOf(answered("A-1", "clarification_required")))).toBeNull();
  });

  it("is not something to do once a person has answered otherwise", () => {
    const { one, entry } = changed("A-1", "fully_compliant", {
      tenderos: "clarification_required",
    });
    expect(questionOf(rowOf({ one, entry: { ...entry!, question: QUESTION } }))).toBeNull();
    expect(questionOf(rowOf(unchecked("A-1")))).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import type { ComplianceLoweredBecause } from "../api/client";
import type { AnswerMode } from "./answers";
import { decidedBy, saidWords, tenderosReason, whoOf } from "./answerWords";
import { answerState, openWords, questionOf, rowMeta, rowSentence } from "./rowWords";
import {
  READER,
  VIKRAM,
  answered,
  changed,
  confirmed,
  decision,
  openedAgain,
  reworded,
  rowOf,
  unchecked,
  withoutProof,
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

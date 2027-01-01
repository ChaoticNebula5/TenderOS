import { describe, expect, it } from "vitest";

import { ApiError } from "../api/client";
import { answerRefused, asideWords, didWords, goneWords, movedWords } from "./actWords";
import {
  READER,
  VIKRAM,
  answered,
  changed,
  confirmed,
  decision,
  openedAgain,
  reworded,
  withoutProof,
} from "./testCompliance";

// What comes of an act, in words.

const refused = (status: number, code?: string, details: object = {}) =>
  new ApiError(status, { error: { code, message: "no", details } });

describe("why it did not go through", () => {
  const notOffered = (reason: string) => refused(409, "COMPLIANCE_ANSWER_NOT_OFFERED", { reason });

  it.each<[string, ApiError, string, string | null]>([
    ["the role", refused(403), "Your role cannot answer these any more.", "roles"],
    [
      "the requirement has gone",
      refused(404),
      "This was checked again or changed while you were looking. Read it again before you decide.",
      "list",
    ],
    [
      "too many requests",
      refused(429),
      "TenderOS is busy. Try again in a minute. Nothing was saved.",
      null,
    ],
    ["anything else", refused(500), "TenderOS could not save it. Try again.", null],
    [
      "TenderOS's answer is in effect already",
      notOffered("already_tenderos_answer"),
      "This is TenderOS's answer already.",
      "one",
    ],
    [
      "TenderOS's answer is for the old words",
      notOffered("for_older_words"),
      "TenderOS has not checked the new words yet. Check it again first.",
      "one",
    ],
  ])("%s", (_name, err, words, behind) => {
    expect(answerRefused(err, "take")).toEqual({ words, behind });
  });

  // A paper's kind was corrected after the page was read. The role is as it was, and
  // the answer has closed: it is the one that is read again.
  describe("the answer is closed to them now", () => {
    const closes = (...papers: string[]) =>
      answerRefused(
        refused(403, "ANSWER_RESTRICTED", { restricted_to: "money_papers", papers }),
        "keep",
      );

    it.each([
      [["Audited accounts 2025-26"], "Audited accounts 2025-26"],
      [["Accounts", "Bank guarantee"], "Accounts and Bank guarantee"],
      [["A", "B", "C", "D", "E"], "A, B, C and two more"],
      // An answer of the api's that names none is still said.
      [[], "a paper"],
    ])("%j", (papers, names) => {
      expect(closes(...papers)).toEqual({
        words: `Your role cannot open ${names}, which TenderOS read for this answer. So somebody else has to answer it. Nothing was saved.`,
        behind: "one",
      });
    });
  });

  it("says that what was written is still there only where something was", () => {
    expect(answerRefused(refused(500), "change").words).toBe(
      "TenderOS could not save it. What you wrote is still here. Try again.",
    );
    expect(answerRefused(refused(500), "keep").words).not.toContain("wrote");
  });

  it("says at the box what is missing in it", () => {
    expect(answerRefused(refused(422, "COMPLIANCE_REASON_REQUIRED"), "change")).toEqual({
      words: "Say why.",
      behind: null,
      isAboutWhy: true,
    });
    expect(answerRefused(refused(422, "COMPLIANCE_NOTHING_TO_CHANGE"), "change")).toEqual({
      words: "Say why, or leave it as it was.",
      behind: null,
      isAboutWhy: true,
    });
  });
});

describe("another answer is there now", () => {
  const before = answered("A-1", "non_compliant").entry!;
  const moved = (now: typeof before, was = before, isWriting = false) =>
    movedWords(was, now, READER, isWriting);
  const LATER = "2026-12-22T05:00:00.000001Z";

  it("says first that the words changed, whoever decided since", () => {
    const now = reworded(changed("A-1", "fully_compliant", { by: VIKRAM })).entry!;
    expect(moved(now)).toBe("The words of this requirement changed just now.");
    expect(moved(now, before, true)).toBe(
      "The words of this requirement changed while you were writing.",
    );
    // They had changed before, so that is not the news.
    const was = reworded(answered("A-1", "non_compliant")).entry!;
    const since = { ...was, last_decision: decision("confirmed", VIKRAM) };
    expect(moved(since, was)).toBe("Vikram Menon confirmed this just now.");
  });

  it("says who did what", () => {
    const by = (what: Parameters<typeof decision>[0], more = {}) => ({
      ...before,
      last_decision: decision(what, VIKRAM),
      ...more,
    });
    expect(moved(by("confirmed"))).toBe("Vikram Menon confirmed this just now.");
    expect(moved(by("confirmed_with_others"))).toBe("Vikram Menon confirmed this just now.");
    expect(moved(by("changed", { status: "partially_compliant" }))).toBe(
      "Vikram Menon changed this to partly met just now.",
    );
    expect(moved(by("changed"))).toBe("Vikram Menon gave another reason for this just now.");
    expect(moved(by("took_tenderos_answer", { status: "fully_compliant" }))).toBe(
      "Vikram Menon took TenderOS's answer, met, just now.",
    );
    expect(moved(by("changed", { status: "fully_compliant" }), before, true)).toBe(
      "Vikram Menon changed this to met while you were writing.",
    );
  });

  it("their own hand was in another window, and one without an account is somebody", () => {
    expect(moved(confirmed(answered("A-1", "non_compliant")).entry!)).toBe(
      "You confirmed this in another window.",
    );
    const nobody = decision("confirmed", { id: "u-gone", name: null });
    expect(moved({ ...before, last_decision: nobody })).toBe("Somebody confirmed this just now.");
  });

  it("does not put an old decision forward as the news", () => {
    // Theirs from before, and TenderOS has checked since.
    const was = openedAgain("A-1", "fully_compliant").entry!;
    expect(moved({ ...was, last_evaluated_at: LATER, updated_at: LATER }, was)).toBe(
      "TenderOS checked this again and says the same. Read it once more before you decide.",
    );
  });

  it("says whether TenderOS says the same", () => {
    const checked = { ...before, last_evaluated_at: LATER, updated_at: LATER };
    expect(moved(checked)).toBe(
      "TenderOS checked this again and says the same. Read it once more before you decide.",
    );
    expect(moved({ ...checked, automated_status: "fully_compliant" })).toBe(
      "TenderOS checked this again and says something else now.",
    );
  });

  it("says what is true of all of them when nothing tells which it was", () => {
    expect(moved({ ...before, updated_at: LATER })).toBe(
      "This was checked again or changed while you were looking. Read it again before you decide.",
    );
  });
});

describe("it is done", () => {
  const LEFT = "Three still need you.";
  const partly = answered("A-1", "partially_compliant");

  it("says what was done, and what is left", () => {
    expect(didWords("keep", partly.entry!, LEFT)).toBe("Confirmed. Three still need you.");
    expect(didWords("change", partly.entry!, LEFT)).toBe("Saved. Three still need you.");
    expect(didWords("take", partly.entry!, LEFT)).toBe(
      "TenderOS's answer, partly met, stands. Three still need you.",
    );
  });

  it("says that the proof ran out between the look and the press", () => {
    expect(didWords("keep", withoutProof(partly).entry!, LEFT)).toBe(
      "Confirmed. No proof that counts stands behind it. Three still need you.",
    );
  });
});

it("names a row that has left the list by its code", () => {
  expect(goneWords("ELIG-002")).toBe("ELIG-002 is not on this bid's list any more.");
  expect(asideWords("ELIG-002")).toBe("Somebody set ELIG-002 aside, so it needs no answer.");
});

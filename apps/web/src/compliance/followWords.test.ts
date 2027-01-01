import { describe, expect, it } from "vitest";

import { REQUIREMENT_GONE, REQUIREMENT_TEXT_CHANGED } from "../api/client";
import type { OperationResponse } from "../api/client";
import { operation } from "../requirements/testRequirements";
import { checkEnded, checkingWords } from "./followWords";
import {
  ACCOUNTS,
  LATEST_ONLY,
  READER,
  VIKRAM,
  answered,
  changed,
  closed,
  confirmed,
  openedAgain,
  paper,
  withoutProof,
} from "./testCompliance";
import type { Pair } from "./testCompliance";

// What is said of a check while it goes, and of what came of it.

const done = (overrides: Partial<OperationResponse> = {}) =>
  operation("r-A-1", { kind: "compliance_check", status: "succeeded", ...overrides });
const ended = (before: Pair | null, now: Pair | null) =>
  checkEnded(done(), { before: before?.entry ?? null, now: now?.entry ?? null }, READER);

const NOT_MET = answered("A-1", "non_compliant");
const MET = answered("A-1");

describe("while it goes", () => {
  it("says whether it waits or has begun", () => {
    expect(checkingWords("queued")).toEqual([{ b: "TenderOS is waiting to check it." }]);
    expect(checkingWords("running")).toEqual([
      { b: "TenderOS is checking it." },
      " What it says shows here when it is done.",
    ]);
  });
});

describe("what came of it", () => {
  it.each<[string, Pair | null, Pair | null, string]>([
    ["the same", NOT_MET, NOT_MET, "TenderOS checked it again and says the same: not met."],
    ["another answer", NOT_MET, MET, "TenderOS checked it again and says met now."],
    ["the first answer", null, NOT_MET, "TenderOS has checked it and says not met."],
    [
      "against this person's answer",
      changed("A-1", "fully_compliant"),
      openedAgain("A-1", "fully_compliant"),
      "TenderOS checked it again and says something else than you did. It needs you.",
    ],
    [
      "against a colleague's",
      changed("A-1", "fully_compliant", { by: VIKRAM }),
      openedAgain("A-1", "fully_compliant", { by: VIKRAM }),
      "TenderOS checked it again and says something else than Vikram Menon did. It needs you.",
    ],
    // TenderOS read a money paper this time. They asked for the check, and may not
    // choose between the two.
    [
      "against this person's answer, and closed to them",
      changed("A-1", "fully_compliant"),
      closed(openedAgain("A-1", "fully_compliant"), paper(ACCOUNTS, LATEST_ONLY)),
      "TenderOS checked it again and says something else than you did. It waits for somebody else.",
    ],
    [
      "the same as this person, and closed to them",
      changed("A-1", "fully_compliant", { tenderos: "evidence_unavailable", noProof: true }),
      closed(openedAgain("A-1", "fully_compliant", { tenderos: "fully_compliant" })),
      "TenderOS checked it again and says met now too. It waits for somebody else.",
    ],
    // A person said met without proof, and now TenderOS says met too.
    [
      "the same as the person, and it is opened again all the same",
      changed("A-1", "fully_compliant", { tenderos: "evidence_unavailable", noProof: true }),
      openedAgain("A-1", "fully_compliant", { tenderos: "fully_compliant", noProof: true }),
      "TenderOS checked it again and says met now too. It needs you.",
    ],
    [
      "it could not be read afterwards",
      NOT_MET,
      null,
      "TenderOS checked it. What it says now could not be read.",
    ],
    [
      "one that somebody has confirmed",
      confirmed(NOT_MET),
      confirmed(NOT_MET),
      "TenderOS checked it again and says the same: not met.",
    ],
    [
      "its proof ran out, and TenderOS lowered it",
      withoutProof(MET),
      answered("A-1", "evidence_unavailable"),
      "TenderOS checked it again and says no proof now.",
    ],
  ])("%s", (_name, before, now, words) => {
    expect(ended(before, now)).toEqual({ words, failed: false });
  });
});

describe("a check that failed", () => {
  const failed = (overrides: Partial<OperationResponse>) =>
    checkEnded(
      done({ status: "failed", ...overrides }),
      { before: NOT_MET.entry, now: NOT_MET.entry },
      READER,
    );

  it.each<[string, Partial<OperationResponse>, string]>([
    [
      "the requirement has gone",
      { error_code: REQUIREMENT_GONE },
      "This requirement is not on the bid any more.",
    ],
    [
      "its words changed meanwhile",
      { error_code: REQUIREMENT_TEXT_CHANGED },
      "Its words changed while TenderOS checked it. Check it again.",
    ],
    [
      "anything else, in the api's own words",
      { error_code: "MODEL_TIMEOUT", error_message: "The check took too long and was stopped." },
      "The check took too long and was stopped.",
    ],
    ["and with none", { error_code: "UNKNOWN" }, "The check did not finish. Try again."],
  ])("%s", (_name, overrides, words) => {
    expect(failed(overrides)).toEqual({ words, failed: true });
  });
});

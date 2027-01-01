import { describe, expect, it } from "vitest";

import type { ComplianceResponse } from "../api/client";
import {
  chipsOf,
  firstToOpen,
  isMetIn,
  needsMe,
  rowsOf,
  standingOf,
  waitsForOthers,
} from "./answers";
import type { AnswerMode, Standing } from "./answers";
import {
  ACCOUNTS,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  VIKRAM,
  answered,
  changed,
  closed,
  confirmed,
  met,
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
import { setAside } from "../requirements/testRequirements";

// How an answer stands, by what the api says of it and by nothing else. Every
// other rule of the page goes by these.

describe("the rows", () => {
  it("puts each live requirement beside its answer, in the api's order", () => {
    const pairs = [answered("SEC-001"), unchecked("ELIG-002"), answered("EXP-003")];
    const rows = rowsFrom(pairs);
    expect(rows.map(({ display_code }) => display_code)).toEqual([
      "SEC-001",
      "ELIG-002",
      "EXP-003",
    ]);
    expect(rows.map(({ entry }) => entry?.id ?? null)).toEqual(["a-SEC-001", null, "a-EXP-003"]);
  });

  it("leaves out one that somebody set aside, though it still has an answer", () => {
    const { entry } = answered("SUB-004");
    expect(rowsOf([setAside("SUB-004")], [entry!], "change")).toEqual([]);
  });

  it("takes the status 'not reviewed' as no answer", () => {
    const { one, entry } = answered("SEC-001");
    const [row] = rowsOf([one], [{ ...entry!, status: "not_reviewed" }], "change");
    expect(row.entry).toBeNull();
    expect(standingOf(row)).toBe("unchecked");
  });

  it("gives the search the reason that the row shows, and nothing in the page's own words", () => {
    const says = (pair: Pair, mode?: "kept") => rowOf(pair, mode).says;
    expect(says(answered("SEC-001"))).toBe("TenderOS says why of SEC-001.");
    expect(says(changed("SEC-001", "fully_compliant"))).toBe("A person says why of SEC-001.");
    // Two answers to choose between: TenderOS's reason stands in the row. Where
    // nobody can choose any more, the answer's own.
    const again = openedAgain("SEC-001", "fully_compliant");
    expect(says(again)).toBe("TenderOS says why of SEC-001.");
    expect(says(again, "kept")).toBe("A person says why of SEC-001.");
    expect(says(unchecked("SEC-001"))).toBeNull();
    expect(says(withoutProof(answered("SEC-001")))).toBeNull();
  });

  // What the page writes in its place names the paper, and is nobody's reason.
  it("gives the search nothing of a reason that is closed to them", () => {
    const again = openedAgain("SEC-001", "fully_compliant");
    expect(rowOf(closed(answered("SEC-001"))).says).toBeNull();
    expect(rowOf(closed(again, paper(ACCOUNTS, LATEST_ONLY))).says).toBeNull();
    expect(rowOf(closed(again, paper(ACCOUNTS, LATEST_ONLY)), "kept").says).toBe(
      "A person says why of SEC-001.",
    );
  });
});

describe("how one stands", () => {
  it.each<[Standing, Pair]>([
    ["unchecked", unchecked("A-1")],
    ["words_unanswered", reworded(answered("A-1"))],
    ["words_unanswered", reworded(changed("A-1", "fully_compliant"))],
    ["words_answered", reworded(answered("A-1"), { answers: true })],
    ["words_against_theirs", reworded(changed("A-1", "fully_compliant"), { answers: true })],
    ["opened_again", openedAgain("A-1", "fully_compliant")],
    ["no_valid_proof", withoutProof(answered("A-1"))],
    ["no_valid_proof", withoutProof(confirmed(answered("A-1", "partially_compliant")))],
    ["met", answered("A-1")],
    ["partly", answered("A-1", "partially_compliant")],
    // Nobody has looked at it yet, so it stands as what it is.
    ["partly", withoutProof(answered("A-1", "partially_compliant"))],
    ["not_met", answered("A-1", "non_compliant")],
    ["not_met", confirmed(answered("A-1", "non_compliant"))],
    ["no_proof", answered("A-1", "evidence_unavailable")],
    ["ask", answered("A-1", "clarification_required")],
  ])("%s", (standing, pair) => {
    expect(standingOf(rowOf(pair))).toBe(standing);
  });

  it("counts an answer it does not know as not met, and never as met", () => {
    const row = rowOf(
      answered("A-1", "fully_compliant", {
        status: "met_with_conditions",
        needs_look: "not_met",
      }),
    );
    expect(standingOf(row)).toBe("not_met");
    expect(isMetIn(row, "change")).toBe(false);
  });
});

describe("met, needing you and blocking", () => {
  const chip = (pair: Pair) => {
    const found = chipsOf([rowOf(pair)], "change").filter(({ value }) => value !== "all");
    return found.map(({ value }) => value);
  };

  it.each<[string, Pair, string[]]>([
    ["met, with proof", answered("A-1"), ["met"]],
    ["confirmed as met", confirmed(answered("A-1")), ["met"]],
    // The first of the two that need nobody, and still stop the sign-off.
    ["met, and its proof ran out", withoutProof(answered("A-1")), ["blocks"]],
    ["confirmed as not met", confirmed(answered("A-1", "non_compliant")), ["blocks"]],
    ["not met, mandatory", answered("A-1", "non_compliant"), ["need", "blocks"]],
    ["not met, optional", answered("A-1", "non_compliant", {}, { mandatory: false }), ["need"]],
    ["partly met, with proof", answered("A-1", "partially_compliant"), ["need"]],
    ["partly met, confirmed", confirmed(answered("A-1", "partially_compliant")), []],
    ["not checked, mandatory", unchecked("A-1"), ["need", "blocks"]],
    ["not checked, optional", unchecked("A-1", { mandatory: false }), ["need"]],
    ["its words changed, and it was met", reworded(answered("A-1")), ["need", "blocks"]],
    ["opened again, and it was met", openedAgain("A-1", "fully_compliant"), ["need", "blocks"]],
  ])("%s", (_name, pair, stands) => {
    expect(chip(pair)).toEqual(stands);
  });

  // `blocks` is the api's word. The page does not go by the status.
  it("goes by what the api says it blocks, and not by its status", () => {
    const says = (blocks: ComplianceResponse["blocks"]) =>
      chip(answered("A-1", "non_compliant", { blocks, needs_look: null }));
    expect(says([])).toEqual([]);
    expect(says(["mandatory_requirement_not_met"])).toEqual(["blocks"]);
  });
});

// A person is sent only to what they can answer, and a closed one that needs a
// person is never lost either: it waits for a colleague.
describe("needing you, or somebody else", () => {
  const notMet = (code: string) => answered(code, "non_compliant");
  const again = openedAgain("A-1", "fully_compliant");

  it.each<[string, Pair, "me" | "others" | null]>([
    ["not met", notMet("A-1"), "me"],
    ["papers were read, and they can open them", wroteAfter(notMet("A-1")), "me"],
    ["closed", closed(notMet("A-1")), "others"],
    // To choose between two answers takes both.
    ["only TenderOS's newer one is closed", closed(again, paper(ACCOUNTS, LATEST_ONLY)), "others"],
    ["only the one in effect is", closed(again, paper(ACCOUNTS, IN_EFFECT_ONLY)), "others"],
    ["closed, and needing nobody", closed(answered("A-1")), null],
    ["not checked", unchecked("A-1"), "me"],
  ])("%s", (_name, pair, whose) => {
    const row = rowOf(pair);
    expect([needsMe(row), waitsForOthers(row)]).toEqual([whose === "me", whose === "others"]);
  });

  describe("the first to open", () => {
    const first = (pairs: Pair[], mode: AnswerMode = "change") =>
      firstToOpen(rowsFrom(pairs, mode), mode)?.display_code;
    const settled = (code: string) => confirmed(notMet(code), VIKRAM);

    it("is the first they can answer, and a closed one is passed over", () => {
      expect(first([...met(1), closed(notMet("A-1")), notMet("A-2")])).toBe("A-2");
    });

    it("then the first of theirs that blocks the sign-off", () => {
      expect(first([...met(1), closed(notMet("A-1")), settled("A-2")])).toBe("A-2");
    });

    it("then a closed one that needs a person, and one that blocks", () => {
      expect(first([...met(1), closed(answered("A-0")), closed(notMet("A-1"))])).toBe("A-1");
      expect(first([...met(1), closed(settled("A-1"))])).toBe("A-1");
    });

    it("then the first that they can read, and the first when they can read none", () => {
      expect(first([closed(answered("A-1")), answered("A-2")])).toBe("A-2");
      expect(first([closed(answered("A-1")), closed(answered("A-2"))])).toBe("A-1");
      expect(first([])).toBeUndefined();
    });

    // To somebody who answers none of them they are all alike.
    it("is as before for somebody who only looks, and on a list that is kept", () => {
      const pairs = [...met(1), closed(notMet("A-1")), notMet("A-2")];
      expect(first(pairs, "look")).toBe("A-1");
      expect(first(pairs, "kept")).toBe("TECH-001");
    });
  });
});

describe("the chips", () => {
  const rows = rowsFrom([
    ...met(4),
    answered("SEC-001", "non_compliant"),
    answered("ELIG-001", "partially_compliant", {}, { mandatory: false }),
  ]);
  const said = (...facts: Parameters<typeof chipsOf>) =>
    chipsOf(...facts).map(({ label, count }) => `${label} ${count}`);

  it("counts each, and leaves out one that has none", () => {
    expect(said(rows, "change")).toEqual(["All 6", "Need you 2", "Block the sign-off 1", "Met 4"]);
    expect(said(rowsFrom(met(3)), "change")).toEqual(["All 3", "Met 3"]);
  });

  it("does not say 'you' to somebody who may only look", () => {
    expect(said(rows, "look")).toEqual([
      "All 6",
      "Need a person 2",
      "Block the sign-off 1",
      "Met 4",
    ]);
  });

  it("says 'you' of none that is closed to them, and still counts that it blocks", () => {
    const shut = rowsFrom([
      ...met(2),
      answered("SEC-001", "non_compliant"),
      closed(answered("SEC-002", "non_compliant")),
    ]);
    expect(said(shut, "change")).toEqual(["All 4", "Need you 1", "Block the sign-off 2", "Met 2"]);
    expect(said(shut, "look")[1]).toBe("Need a person 2");
    expect(said(shut.slice(3), "change")).toEqual(["All 1", "Block the sign-off 1"]);
  });

  it("has only All and Met on a list that nobody can answer any more", () => {
    expect(said(rows, "kept")).toEqual(["All 6", "Met 4"]);
  });

  it("counts what is found while they search, and keeps a chip with nothing under it", () => {
    expect(said(rows, "change", rows.slice(0, 2))).toEqual([
      "All 2",
      "Need you 0",
      "Block the sign-off 0",
      "Met 2",
    ]);
  });

  it("does not count a met one without valid proof as met on a list that is kept either", () => {
    const [row] = rowsFrom([withoutProof(changed("A-1", "fully_compliant", { by: VIKRAM }))]);
    expect(isMetIn(row, "kept")).toBe(false);
    expect(isMetIn(rowOf(openedAgain("A-1", "fully_compliant")), "kept")).toBe(true);
  });
});

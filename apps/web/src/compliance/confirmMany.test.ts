import { beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { ComplianceLeftOutBecause } from "../api/client";
import {
  closedMet,
  confirmMany,
  confirmable,
  hasConfirmed,
  leftOverWords,
  lookAgain,
  saidOfMany,
  stillAsked,
} from "./confirmMany";
import type { Asked, ManyEnd } from "./confirmMany";
import { allWords, askWords, besideThem, boxWords } from "./confirmWords";
import type { Beside } from "./confirmWords";
import {
  ASHA,
  CITED,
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
  rowsFrom,
  unchecked,
  withoutProof,
  wroteAfter,
} from "./testCompliance";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  confirmCompliance: vi.fn(),
  listCompliance: vi.fn(),
}));

const { ApiError } = apiClient;
const api = vi.mocked(apiClient);

beforeEach(() => {
  vi.resetAllMocks();
});

const askedOf = (pairs = met(3)) => confirmable(rowsFrom(pairs));
const yes = (some: readonly Asked[], by = ASHA) =>
  rowsFrom(met(3).map((pair) => confirmed(pair, by)))
    .map(({ entry }) => entry!)
    .filter(({ id }) => some.some((one) => one.id === id));
const refused = (status: number) => new ApiError(status, {});

describe("which they are", () => {
  it("the met ones that need nobody, that nobody has confirmed, and whose proof counts", () => {
    const rows = rowsFrom([
      answered("A-1"),
      confirmed(answered("A-2")),
      answered("A-3", "partially_compliant"),
      openedAgain("A-4", "fully_compliant"),
      reworded(answered("A-5")),
      withoutProof(answered("A-6")),
      unchecked("A-7"),
      answered("A-8", "fully_compliant", {}, { mandatory: false }),
    ]);
    expect(confirmable(rows).map(({ code }) => code)).toEqual(["A-1", "A-8"]);
    expect(hasConfirmed(rows)).toBe(true);
    expect(hasConfirmed(rowsFrom(met(2)))).toBe(false);
    // A person's own yes is one that is confirmed.
    expect(hasConfirmed(rowsFrom([changed("A-1", "fully_compliant")]))).toBe(true);
  });

  it("leaves out one whose answer is closed to this person, and says which those are", () => {
    const rows = rowsFrom([
      answered("A-1"),
      closed(answered("A-2")),
      // Read and named as proof, or only read: closed either way.
      closed(answered("A-3"), paper("Accounts", CITED)),
      // Somebody who may open the paper reads the same answer.
      wroteAfter(answered("A-4")),
    ]);
    expect(confirmable(rows).map(({ code }) => code)).toEqual(["A-1", "A-4"]);
    expect(closedMet(rows).map(({ display_code }) => display_code)).toEqual(["A-2", "A-3"]);
  });

  it("one that is closed while the question is open is not sent", () => {
    const asked = askedOf(met(2));
    const rows = rowsFrom([closed(answered("TECH-001")), ...met(2).slice(1)]);
    expect(stillAsked(asked, rows).map(({ code }) => code)).toEqual(["TECH-002"]);
  });

  it("a later read takes out one that is another now, and never adds one", () => {
    const asked = askedOf(met(2));
    const rows = rowsFrom([confirmed(answered("TECH-001")), ...met(3).slice(1)]);
    expect(stillAsked(asked, rows).map(({ code }) => code)).toEqual(["TECH-002"]);
    const checked = rowsFrom([
      answered("TECH-001", "fully_compliant", { updated_at: "2026-12-22T04:00:00.000001Z" }),
      ...met(2).slice(1),
    ]);
    expect(stillAsked(asked, checked).map(({ code }) => code)).toEqual(["TECH-002"]);
  });
});

describe("sending them", () => {
  it("in one request, each with its own time as it came", async () => {
    const asked = askedOf();
    api.confirmCompliance.mockResolvedValue({ confirmed: yes(asked), left_out: [] });
    const end = await confirmMany("b1", asked, ASHA.id);
    expect(api.confirmCompliance.mock.calls).toEqual([
      ["b1", asked.map(({ id, updated_at }) => ({ id, updated_at }))],
    ]);
    expect(end).toMatchObject({ asked: 3, confirmed: 3, leftOut: [], ended: null, unsent: 0 });
    expect(end.entries).toHaveLength(3);
    expect(leftOverWords(end)).toBeNull();
    expect(saidOfMany(end)).toBe("Three are confirmed.");
  });

  it("one that somebody has confirmed already is what was asked for", async () => {
    const asked = askedOf();
    api.confirmCompliance.mockResolvedValue({
      confirmed: yes(asked.slice(1)),
      left_out: [{ id: asked[0].id, reason: "already_confirmed" }],
    });
    const end = await confirmMany("b1", asked, ASHA.id);
    expect(end).toMatchObject({ confirmed: 3, leftOut: [] });
    expect(leftOverWords(end)).toBeNull();
  });

  it("names the others by their codes", async () => {
    const asked = askedOf();
    api.confirmCompliance.mockResolvedValue({
      confirmed: yes(asked.slice(1)),
      left_out: [{ id: asked[0].id, reason: "changed" }],
    });
    expect(leftOverWords(await confirmMany("b1", asked, ASHA.id))).toBe(
      "Two are confirmed. TECH-001 was checked again or changed while you were looking.",
    );
  });

  describe("more than the api takes at once", () => {
    const many: Asked[] = Array.from({ length: 620 }, (_, at) => ({
      id: `a-${at}`,
      code: `T-${at}`,
      updated_at: "2026-12-19T05:10:00.123456Z",
    }));
    const sizes = () => api.confirmCompliance.mock.calls.map(([, some]) => some.length);

    it("goes in parts of 500, one after another", async () => {
      let isGoing = false;
      api.confirmCompliance.mockImplementation(async () => {
        expect(isGoing).toBe(false);
        isGoing = true;
        await Promise.resolve();
        isGoing = false;
        return { confirmed: [], left_out: [] };
      });
      const end = await confirmMany("b1", many, ASHA.id);
      expect(sizes()).toEqual([500, 120]);
      expect(end).toMatchObject({ confirmed: 620, ended: null });
      const ids = api.confirmCompliance.mock.calls.flatMap(([, some]) => some.map(({ id }) => id));
      expect(new Set(ids).size).toBe(620);
    });

    it("ends at the first part that is not answered, and says what was saved", async () => {
      api.confirmCompliance
        .mockResolvedValueOnce({ confirmed: [], left_out: [] })
        .mockRejectedValue(refused(500));
      const end = await confirmMany("b1", many, ASHA.id);
      expect(leftOverWords(end)).toBe(
        "500 of the 620 are confirmed. TenderOS could not save the rest. Try again.",
      );
      expect(sizes()).toEqual([500, 120]);
    });

    it("sends nothing after one that nobody can say anything of, and a look says so", async () => {
      api.confirmCompliance.mockRejectedValue(new TypeError("lost"));
      api.listCompliance.mockRejectedValue(new TypeError("lost"));
      const end = await confirmMany("b1", many, ASHA.id);
      expect(sizes()).toEqual([500]);
      expect(end).toMatchObject({ ended: "unknown", unsent: 120 });
      expect(end.lost).toHaveLength(500);

      // The first part had arrived. The other 120 were never sent, and still are not.
      const first = answered("X").entry!;
      api.listCompliance.mockResolvedValue(
        many.slice(0, 500).map(({ id }) => ({
          ...confirmed({ one: undefined as never, entry: first }).entry!,
          id,
        })),
      );
      const known = await lookAgain("b1", end, ASHA.id);
      expect(leftOverWords(known)).toBe(
        "500 of the 620 are confirmed. TenderOS did not answer for the rest. Try again.",
      );
      expect(sizes()).toEqual([500]);
    });
  });
});

describe("no answer came", () => {
  beforeEach(() => void api.confirmCompliance.mockRejectedValue(new TypeError("lost")));
  const listIs = (...pairs: ReturnType<typeof met>) =>
    api.listCompliance.mockResolvedValue(rowsFrom(pairs).map(({ entry }) => entry!));

  it("and it had arrived: the list says so, and nothing is sent again", async () => {
    listIs(...met(3).map((pair) => confirmed(pair)));
    const end = await confirmMany("b1", askedOf(), ASHA.id);
    expect(saidOfMany(end)).toBe("Three are confirmed.");
    expect(api.confirmCompliance).toHaveBeenCalledOnce();
  });

  it("and it had not", async () => {
    listIs(...met(3));
    expect(leftOverWords(await confirmMany("b1", askedOf(), ASHA.id))).toBe(
      "TenderOS did not answer, and none of them is confirmed. Try again.",
    );
  });

  it("and a colleague confirmed some of them meanwhile: that is not a sign that it arrived", async () => {
    const [first, ...others] = met(3);
    listIs(confirmed(first, VIKRAM), ...others);
    expect(leftOverWords(await confirmMany("b1", askedOf(), ASHA.id))).toBe(
      "One of the three is confirmed. TenderOS did not answer for the rest. Try again.",
    );
  });

  it("and it had arrived without one of them: why is said as far as it can be known", async () => {
    const [first, second, third] = met(3);
    listIs(confirmed(first), changed("TECH-002", "non_compliant", { by: VIKRAM }));
    const end = await confirmMany("b1", askedOf([first, second, third]), ASHA.id);
    expect(end.leftOut).toEqual([
      { code: "TECH-002", because: "changed" },
      { code: "TECH-003", because: "gone" },
    ]);
    listIs(confirmed(first), confirmed(second), withoutProof(third));
    const other = await confirmMany("b1", askedOf([first, second, third]), ASHA.id);
    expect(other.leftOut).toEqual([{ code: "TECH-003", because: "proof_does_not_count" }]);
    // A paper's kind was corrected, which does not touch the answer's time.
    listIs(confirmed(first), confirmed(second), closed(third));
    const last = await confirmMany("b1", askedOf([first, second, third]), ASHA.id);
    expect(last.leftOut).toEqual([{ code: "TECH-003", because: "proof_is_closed" }]);
    // And one that was checked again is another answer first, as the api says it.
    const again = answered("TECH-003", "fully_compliant", {
      updated_at: "2026-12-22T04:00:00.000001Z",
    });
    listIs(confirmed(first), confirmed(second), closed(again));
    const both = await confirmMany("b1", askedOf([first, second, third]), ASHA.id);
    expect(both.leftOut).toEqual([{ code: "TECH-003", because: "changed" }]);
  });

  it("and the list cannot be read: nobody knows", async () => {
    api.listCompliance.mockRejectedValue(new TypeError("lost"));
    const end = await confirmMany("b1", askedOf(), ASHA.id);
    expect(leftOverWords(end)).toBe("It is not known whether they were saved.");
    listIs(...met(3).map((pair) => confirmed(pair)));
    expect(leftOverWords(await lookAgain("b1", end, ASHA.id))).toBeNull();
    expect(api.confirmCompliance).toHaveBeenCalledOnce();
  });
});

it.each([
  [429, "TenderOS is busy. Try again in a minute. Nothing was saved."],
  [403, "Your role cannot answer these any more."],
  [500, "TenderOS could not save them. Try again."],
])("a refusal with %i is said, and nothing is read", async (status, words) => {
  api.confirmCompliance.mockRejectedValue(refused(status));
  expect(leftOverWords(await confirmMany("b1", askedOf(), ASHA.id))).toBe(words);
  expect(api.listCompliance).not.toHaveBeenCalled();
});

// ------------------------------------------------------------ in words

describe("why some were left out", () => {
  type Because = Exclude<ComplianceLeftOutBecause, "already_confirmed">;
  const end = (because: Because, codes: string[], done = 33): ManyEnd => ({
    asked: done + codes.length,
    confirmed: done,
    leftOut: codes.map((code) => ({ code, because })),
    ended: null,
    lost: [],
    unsent: 0,
    entries: [],
  });

  it.each<[Because, string, string]>([
    [
      "changed",
      "ELIG-002 was checked again or changed while you were looking.",
      "ELIG-002 and EXP-001 were checked again or changed while you were looking.",
    ],
    [
      "proof_is_closed",
      "TenderOS read a paper for ELIG-002 that your role cannot open.",
      "TenderOS read papers for ELIG-002 and EXP-001 that your role cannot open.",
    ],
    [
      "wording_changed",
      "The words of ELIG-002 changed, so somebody has to look at it.",
      "The words of ELIG-002 and EXP-001 changed, so somebody has to look at them.",
    ],
    [
      "opened_again",
      "TenderOS says something else about ELIG-002 now, so somebody has to look at it.",
      "TenderOS says something else about ELIG-002 and EXP-001 now, so somebody has to look at them.",
    ],
    ["not_met", "ELIG-002 is not answered met.", "ELIG-002 and EXP-001 are not answered met."],
    [
      "proof_does_not_count",
      "There is no proof that counts behind ELIG-002.",
      "There is no proof that counts behind ELIG-002 and EXP-001.",
    ],
    [
      "gone",
      "ELIG-002 is not on this bid's list any more.",
      "ELIG-002 and EXP-001 are not on this bid's list any more.",
    ],
  ])("%s, one and several", (because, one, several) => {
    expect(leftOverWords(end(because, ["ELIG-002"]))).toBe(`33 are confirmed. ${one}`);
    expect(leftOverWords(end(because, ["ELIG-002", "EXP-001"]))).toBe(
      `33 are confirmed. ${several}`,
    );
  });

  it("names three at most, and says when nothing was confirmed", () => {
    expect(leftOverWords(end("changed", ["A", "B", "C"], 0))).toBe(
      "Nothing was confirmed. A, B and C were checked again or changed while you were looking.",
    );
    expect(leftOverWords(end("changed", ["A", "B", "C", "D", "E"], 1))).toBe(
      "One is confirmed. A, B, C and two more were checked again or changed while you were looking.",
    );
  });

  it("says each reason once, in one order", () => {
    const both = end("gone", ["ELIG-002"]);
    both.leftOut.push({ code: "EXP-001", because: "changed" });
    expect(leftOverWords(both)).toBe(
      "33 are confirmed. EXP-001 was checked again or changed while you were looking. ELIG-002 is not on this bid's list any more.",
    );
  });
});

describe("what it asks", () => {
  const asked = (count: number) => askedOf(met(count));
  const beside = (isRest: boolean, others = 0): Beside => ({ isRest, closed: others });

  it("counts them, and the rest beside those that are confirmed", () => {
    expect(allWords(34, beside(false))).toBe("Confirm all 34");
    expect(allWords(2, beside(false))).toBe("Confirm both");
    expect(allWords(12, beside(true))).toBe("Confirm the other 12");
    expect(askWords(asked(3), beside(false))).toEqual({
      question: "Confirm all three as met?",
      says: "Your name goes on each one. You can still change any of them later.",
      yes: "Confirm all three",
    });
    expect(askWords(asked(1), beside(true))).toEqual({
      question: "Confirm TECH-001 as met?",
      says: "Your name goes on it. You can still change it later.",
      yes: "Confirm TECH-001",
    });
  });

  it("is asked in the bar's question too", () => {
    expect(boxWords(asked(34), beside(false))).toBe("Confirm the 34 met ones too. Nobody has yet.");
    expect(boxWords(asked(12), beside(true))).toBe(
      "Confirm the other 12 met ones too. Nobody has yet.",
    );
    expect(boxWords(asked(1), beside(true))).toBe("Confirm TECH-001 as met too. Nobody has yet.");
  });

  describe("when some of them are closed to this person", () => {
    it("says how many of how many, and never that it is all of them", () => {
      expect(allWords(12, beside(false, 2))).toBe("Confirm 12 of these 14");
      expect(allWords(12, beside(true, 2))).toBe("Confirm 12 of the other 14");
      expect(allWords(2, beside(false, 1))).toBe("Confirm two of these three");
    });

    it("says in its question what happens to the others", () => {
      expect(askWords(asked(12), beside(false, 2))).toEqual({
        question: "Confirm 12 of these 14 as met?",
        says: "Your name goes on each one. You can still change any of them later. The other two stay as they are.",
        yes: "Confirm 12",
      });
      expect(askWords(asked(2), beside(true, 1))).toEqual({
        question: "Confirm two of the other three as met?",
        says: "Your name goes on each one. You can still change any of them later. The other one stays as it is.",
        yes: "Confirm two",
      });
    });

    it("says in the bar's question whom the others wait for", () => {
      expect(boxWords(asked(12), beside(false, 2))).toBe(
        "Confirm 12 of the 14 met ones too. Nobody has yet. The other two wait for somebody else.",
      );
      expect(boxWords(asked(12), beside(true, 1))).toBe(
        "Confirm 12 of the other 13 met ones too. Nobody has yet. The other one waits for somebody else.",
      );
      expect(boxWords(asked(1), beside(false, 3))).toBe(
        "Confirm TECH-001 as met too. Nobody has yet. The other three wait for somebody else.",
      );
    });

    it("counts beside them those alone that nobody has confirmed and only a colleague can", () => {
      const rows = rowsFrom([
        ...met(2),
        closed(answered("A-1")),
        closed(answered("A-2")),
        // It asks for a colleague in the list above, and is not a met one.
        closed(answered("A-3", "non_compliant")),
        closed(confirmed(answered("A-4"))),
        // TenderOS's own newer answer is closed, and the person's is not.
        closed(changed("A-5", "fully_compliant"), paper("Accounts", LATEST_ONLY)),
      ]);
      expect(besideThem(rows)).toEqual({ isRest: true, closed: 2 });
      expect(besideThem(rowsFrom(met(3)))).toEqual({ isRest: false, closed: 0 });
    });
  });
});

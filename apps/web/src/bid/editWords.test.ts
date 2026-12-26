import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { Conflict } from "./bidChanges";
import {
  MOVED_ON,
  cannotEdit,
  changeNote,
  changingTitle,
  conflictWords,
  detailText,
  keepTheirs,
  saveFailed,
  savedWords,
  warningWords,
} from "./editWords";

// Every sentence of Edit details that is worked out. Which one shows is
// bidChanges.test.ts's.

const D8 = "2027-01-08T15:00:00+05:30";
const due = (was: string | null, now: string | null) => changeNote({ key: "due", was, now });

describe("the changes", () => {
  it("counts in words up to nine", () => {
    expect(changingTitle(0)).toBe("Nothing is changed yet");
    expect(changingTitle(1)).toBe("You are changing one thing");
    expect(changingTitle(5)).toBe("You are changing five things");
  });

  it("shows each detail as it is checked against the tender", () => {
    expect(detailText("due", D8)).toBe("8 Jan 2027, 15:00 IST");
    expect(detailText("due", "2027-01-08")).toBe("8 Jan 2027, time not set");
    expect(detailText("value", "960000000.00")).toBe("₹96,00,00,000");
    expect(detailText("name", "Phase 2")).toBe("Phase 2");
    expect(detailText("client", null)).toBe("None");
    expect(detailText("due", null)).toBe("None");
  });

  it("says how far a deadline moved, in India's days", () => {
    expect(due(D8, "2027-01-15T15:00:00+05:30")).toBe("Seven days more.");
    expect(due(D8, "2027-01-05T15:00:00+05:30")).toBe("Three days less.");
    expect(due(D8, "2027-01-09T00:01:00+05:30")).toBe("One day more.");
    expect(due("2027-01-08T00:01:00+05:30", "2027-01-08T23:59:00+05:30")).toBe(
      "The same day, at a new time.",
    );
    expect(due(D8, "2027-01-08")).toBe("The same day, with no time.");
    expect(due("2027-01-08", D8)).toBe("The same day, with a time.");
    expect(due("2026-12-31", "2027-03-01")).toBe("60 days more.");
    expect(due(D8, null)).toBeNull();
    expect(due(null, D8)).toBeNull();
    expect(changeNote({ key: "name", was: "A", now: "B" })).toBeNull();
  });
});

describe("the warnings", () => {
  const again = (because: "due" | "due_cleared" | "name", signOffWith: string | null) =>
    warningWords({ kind: "check_again", because, signOffWith });

  it("says why the final check runs again, and what it blocks", () => {
    expect(again("due", "Meera Iyer and Dev Kapoor")).toEqual({
      title: "The final check has to run again",
      words:
        "It looked at this bid, and at every certificate in it, before this change. Until it has looked again with the new date, it blocks the sign-off that Meera Iyer and Dev Kapoor have open. Once this is saved, run it again on the final check's page.",
    });
    expect(again("due", "Meera Iyer").words).toContain("that Meera Iyer has open.");
    expect(again("due", "you").words).toContain("that you have open.");
    expect(again("due", null).words).toContain("with the new date, it blocks the sign-off. Once");
  });

  it("does not speak of a new date when there is none", () => {
    expect(again("due_cleared", null).words).toBe(
      "It looked at this bid, and at every certificate in it, before this change. Until it has looked again, it blocks the sign-off. With no deadline it cannot tell whether a certificate runs out in time. Once this is saved, run it again on the final check's page.",
    );
    expect(again("name", null).words).toBe(
      "It looked at this bid under its old name. Until it has looked again, it blocks the sign-off. Once this is saved, run it again on the final check's page.",
    );
  });

  it("says less while the check is starting or running", () => {
    expect(warningWords({ kind: "check_running" })).toEqual({
      title: "The final check may have to run again",
      words:
        "It is starting or running now, and may not count this change. If it does not, it blocks the sign-off until it has run again.",
    });
  });

  it("says after the save what it did to the final check, and keeps that on the page", () => {
    expect(savedWords({ kind: "check_again", because: "due", signOffWith: "you" })).toEqual({
      say: "Saved. The final check has to run again before the sign-off.",
      notice: true,
    });
    expect(savedWords({ kind: "check_running" })).toEqual({
      say: "Saved. The final check was running, so it may have to run again before the sign-off.",
      notice: true,
    });
    const only = { say: "Saved.", notice: false };
    expect(savedWords({ kind: "pack_differs", what: "name" })).toEqual(only);
    expect(savedWords(null)).toEqual(only);
  });

  it("says after a sign-off how the pack will differ", () => {
    const words = (what: "name" | "number" | "both") =>
      warningWords({ kind: "pack_differs", what }).words;
    expect(words("name")).toBe(
      "The signed-off proposal has the old name. A pack made from now on has the new one.",
    );
    expect(words("number")).toContain("has the old number.");
    expect(words("both")).toBe(
      "The signed-off proposal has the old name and number. A pack made from now on has the new ones.",
    );
  });
});

describe("somebody else changed the same detail", () => {
  const moved: Conflict = {
    key: "due",
    theirs: "2027-01-12T15:00:00+05:30",
    mine: "2027-01-15T15:00:00+05:30",
  };

  it("says both values, and that nothing is saved", () => {
    expect(conflictWords([moved])).toBe(
      "The deadline was changed to 12 Jan 2027, 15:00 IST while you were here. Nothing is saved yet. Save again to make it 15 Jan 2027, 15:00 IST.",
    );
    expect(keepTheirs(moved)).toBe("Keep 12 Jan 2027");
  });

  it("says in the same breath that the bid moved on, when a new warning is under it", () => {
    expect(conflictWords([moved], true)).toBe(
      "The deadline was changed to 12 Jan 2027, 15:00 IST while you were here. The bid has moved on too. Nothing is saved yet. Save again to make it 15 Jan 2027, 15:00 IST.",
    );
    expect(MOVED_ON).toBe("The bid moved on while you were here. Nothing is saved yet.");
  });

  it("says when either of the two took it off", () => {
    expect(conflictWords([{ key: "client", theirs: null, mine: "Kaveri Metro" }])).toBe(
      "The client was taken off while you were here. Nothing is saved yet. Save again to make it Kaveri Metro.",
    );
    expect(conflictWords([{ key: "value", theirs: "10000000.00", mine: null }])).toBe(
      "The estimated value was changed to ₹1,00,00,000 while you were here. Nothing is saved yet. Save again to take it off.",
    );
    expect(keepTheirs({ key: "client", theirs: null, mine: "X" })).toBe("Keep the client empty");
    expect(keepTheirs({ key: "due", theirs: null, mine: D8 })).toBe("Keep it with no deadline");
  });

  it("speaks of several at once", () => {
    const name: Conflict = { key: "name", theirs: "Phase 3", mine: "Phase 2B" };
    expect(conflictWords([name, moved])).toBe(
      "The bid's name was changed to Phase 3 while you were here. The deadline was changed to 12 Jan 2027, 15:00 IST while you were here. Nothing is saved yet. Save again to put yours in their place.",
    );
    expect(keepTheirs(name)).toBe("Keep the changed name");
    expect(keepTheirs({ key: "value", theirs: "10000000.00", mine: null })).toBe(
      "Keep ₹1,00,00,000",
    );
  });
});

describe("saving failed", () => {
  const refused = (status: number, retryAfter: number | null = null, body: unknown = null) =>
    saveFailed({ at: "save", status, retryAfter, error: new ApiError(status, body, retryAfter) });

  it("says what is known, and what to do", () => {
    expect(saveFailed({ at: "unknown" })).toContain("it is not known whether this was saved");
    expect(saveFailed({ at: "gone" })).toBe("This bid is not here any more, so nothing was saved.");
    expect(refused(403)).toContain("can no longer edit a bid, so nothing was saved.");
    expect(refused(422, null, { detail: [{ msg: "Value too large." }] })).toBe(
      "TenderOS did not take these details, so nothing was saved. It said: Value too large.",
    );
    expect(refused(429, 40)).toBe(
      "TenderOS is busy, so nothing was saved. Try again in 40 seconds.",
    );
    expect(refused(429)).toContain("Try again in a minute.");
    expect(refused(500)).toBe("TenderOS had a problem saving this (500). Try again.");
  });

  it("says when the first read failed that nothing was sent", () => {
    expect(saveFailed({ at: "read", status: null, retryAfter: null })).toBe(
      "TenderOS could not check the bid first, so nothing was saved. Try again.",
    );
    expect(saveFailed({ at: "read", status: 429, retryAfter: 1 })).toContain("in 1 second.");
  });
});

describe("a role that cannot edit", () => {
  it("says who can, once that is known", () => {
    expect(cannotEdit("Konark Infra Systems", "A bid manager or an admin")).toBe(
      "Your role in Konark Infra Systems cannot edit a bid. Only a bid manager or an admin can.",
    );
    expect(cannotEdit(null, null)).toBe("Your role in this organisation cannot edit a bid.");
  });
});

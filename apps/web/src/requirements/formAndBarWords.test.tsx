import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DocumentResponse } from "../api/client";
import { newerOf } from "../requirementList/newerVersion";
import { barSays, finishConsequence } from "./barWords";
import { isTouched, theirChanges, typedWords } from "./formWords";
import { pageMoment, rowMode } from "./pageMoment";
import { requirement } from "./testRequirements";
import { bid } from "../home/testBids";

// Three small word files and two small rules, one test file for the five.

afterEach(cleanup);
const words = (node: React.ReactNode) => render(<p>{node}</p>).container.textContent!;

describe("the bar", () => {
  const counts = { live: 38, mandatory: 24, look: 0, marked: 0 };
  const finish = (more: Partial<typeof counts> = {}, redo = false, unsaved: string[] = []) =>
    words(finishConsequence({ ...counts, ...more }, { redo, unsaved }));

  it("says what is left", () => {
    expect(words(barSays(counts))).toBe("Nothing is left to look at.");
    expect(words(barSays({ ...counts, look: 2 }))).toBe("Two still need a look.");
    expect(words(barSays({ ...counts, live: 0 }))).toBe("The list is empty.");
  });

  it("the question says what finishing leads to", () => {
    expect(finish()).toBe(
      "TenderOS checks compliance against these 38. You can still change one later. If you change what it says, its answer is asked again.",
    );
    expect(finish({ look: 2 })).toMatch(
      /^Two still need a look\. They are taken as they stand\. TenderOS checks/,
    );
    expect(finish({ look: 1, live: 1 })).toMatch(
      /^One still needs a look\. It is taken as it stands\. TenderOS checks compliance against this one\./,
    );
    expect(finish({}, true)).toMatch(/against these 38 and proposes a team again\./);
    expect(finish({ live: 0 })).toBe(
      "The list is empty, so there is nothing to check compliance against.",
    );
  });

  it("names those that block the sign-off, and what is not saved", () => {
    expect(finish({ look: 2, marked: 2 })).toMatch(/They block the sign-off until somebody/);
    expect(finish({ look: 3, marked: 1 })).toMatch(/One of them blocks the sign-off until/);
    expect(finish({}, false, ["EXP-002"])).toMatch(/What you wrote for EXP-002 is not saved\.$/);
    expect(finish({}, false, ["A-1", "A-2"])).toMatch(
      /What you wrote for two requirements is not saved\.$/,
    );
  });
});

describe("the form's words", () => {
  const before = requirement("A-1");
  it("a colleague's change is said field by field", () => {
    const now = { ...before, requirement_text: "Theirs.", mandatory: false, category: "legal" };
    expect(theirChanges(before, now)).toEqual([
      { label: "What you have to meet", words: "Theirs." },
      { label: "Must you meet it?", words: "No, it is optional" },
      { label: "What it is about", words: "Legal" },
    ]);
    expect(theirChanges(before, before)).toEqual([]);
  });

  it("what was typed is said whole where the form cannot stand", () => {
    expect(typedWords({ requirement_text: "Mine.", mandatory: true, category: "legal" })).toBe(
      "Mine. Yes, it is mandatory. What it is about: Legal.",
    );
    expect(typedWords({ requirement_text: "  " })).toBeNull();
    expect(typedWords({})).toBeNull();
    expect([isTouched({}), isTouched({ mandatory: false })]).toEqual([false, true]);
  });
});

describe("the version that took a file's place", () => {
  const doc = (id: string, supersedes: string | null) =>
    ({ id, supersedes_document_id: supersedes }) as DocumentResponse;
  it("the next one, and the last of several; a circle ends", () => {
    const docs = [doc("a", null), doc("b", "a"), doc("c", "b")];
    expect(newerOf(docs, "a")).toEqual({ next: docs[1], current: docs[2] });
    expect(newerOf(docs, "c")).toBeNull();
    expect(newerOf([doc("a", "b"), doc("b", "a")], "a")?.next.id).toBe("b");
  });
});

describe("what the rows are to this person", () => {
  it("follows the moment first, and what they may do second", () => {
    expect(rowMode({ is: "reading", again: null }, true)).toBe("reading");
    expect(rowMode({ is: "signed_off" }, true)).toBe("kept");
    expect(rowMode({ is: "closed" }, true)).toBe("kept");
    expect(rowMode({ is: "not_opened" }, true)).toBe("change");
    expect(rowMode({ is: "not_opened" }, false)).toBe("look");
  });
  it("a bid that was never run has nothing on it", () => {
    expect(pageMoment({ bid: bid({ run: null }), all: [], gates: [] })).toEqual({
      is: "nothing",
      run: "never",
    });
  });
});

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NOTE_LIMIT, noteProblem, noteToSend } from "./note";
import { NoteField } from "./NoteField";

afterEach(() => {
  cleanup();
});

function Note({ error }: { error?: string }) {
  const [note, setNote] = useState("");
  return (
    <NoteField label="Your reason" help="Kept." value={note} onChange={setNote} error={error} />
  );
}
const box = () => screen.getByRole("textbox", { name: "Your reason" });
const write = (note: string) => fireEvent.change(box(), { target: { value: note } });

describe("the box for a note", () => {
  it("says nothing about its length until it is near the limit", () => {
    render(<Note />);
    write("x".repeat(1800));
    expect(box()).toHaveAccessibleDescription("Kept.");
    write("x".repeat(1801));
    expect(box()).toHaveAccessibleDescription("Kept. 1,801 of 2,000 characters.");
    write("x".repeat(2000));
    expect(box()).toHaveAccessibleDescription("Kept. 2,000 of 2,000 characters.");
    expect(box()).not.toHaveAttribute("aria-invalid");
  });

  it("keeps all of a long paste, and says it is too long", () => {
    render(<Note error="Something else." />);
    write("x".repeat(2300));
    expect(box()).toHaveValue("x".repeat(2300));
    expect(box()).not.toHaveAttribute("maxlength");
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(box()).toHaveAccessibleDescription(
      "Kept. This note has 2,300 characters. The most is 2,000.",
    );
  });
});

describe("a note", () => {
  it("is counted as the API counts it, an emoji as one", () => {
    expect(noteProblem("🚇".repeat(NOTE_LIMIT), null)).toBeNull();
    expect(noteProblem("🚇".repeat(NOTE_LIMIT + 1), null)).toContain("2,001 characters");
  });

  it("may be missing, unless there has to be one", () => {
    for (const empty of ["", " \n "]) {
      expect(noteProblem(empty, null)).toBeNull();
      expect(noteProblem(empty, "Say why.")).toBe("Say why.");
    }
    expect(noteProblem("Because.", "Say why.")).toBeNull();
  });

  it("is sent as it was written, and not at all when there is nothing in it", () => {
    expect(noteToSend(" As written. ")).toBe(" As written. ");
    expect(noteToSend(" \n ")).toBeNull();
  });
});

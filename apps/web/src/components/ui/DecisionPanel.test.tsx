import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { DecisionPanel } from "./DecisionPanel";
import type { Answer } from "./DecisionPanel";
import { expectBusy } from "./testBusy";

type Verdict = "met" | "partly" | "not";
const ANSWERS: readonly Answer<Verdict>[] = [
  { value: "met", label: "Met", tone: "amber" },
  { value: "partly", label: "Partly met", tone: "slate" },
  {
    value: "not",
    label: "Not met",
    tone: "alarm",
    confirm: {
      question: "Mark it Not met?",
      consequence: "It blocks the sign-off.",
      confirmLabel: "Mark it",
      busyLabel: "Marking...",
      keepLabel: "Not yet",
    },
  },
];
const onDecide = vi.fn();
type Props = ComponentProps<typeof DecisionPanel<Verdict>>;

// Met needs a reason; the others take none.
const panel = (more: Partial<Props> = {}) => (
  <DecisionPanel
    answers={ANSWERS}
    suggested="partly"
    noteFor={(answer) =>
      answer === "met" ? { label: "Your reason", missing: "Add your reason." } : null
    }
    onDecide={onDecide}
    {...more}
  />
);

beforeEach(() => {
  onDecide.mockClear();
});
afterEach(() => {
  cleanup();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const reason = () => screen.queryByRole("textbox", { name: "Your reason" });

describe("the answers", () => {
  it("are asked as one question, with the suggested one marked and chosen", () => {
    render(panel());
    const group = screen.getByRole("group", { name: "Your decision" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((one) => one.textContent.trim()),
    ).toEqual(["Met", "Partly met Suggested", "Not met"]);
    expect(button("Partly met Suggested")).toHaveAttribute("aria-pressed", "true");
    expect(button("Met")).toHaveAttribute("aria-pressed", "false");
  });

  it("start from what is recorded, which the suggestion does not replace", () => {
    render(panel({ recorded: "met", note: "As the client says." }));
    expect(button("Met")).toHaveAttribute("aria-pressed", "true");
    expect(button("Partly met Suggested")).toHaveAttribute("aria-pressed", "false");
    expect(reason()).toHaveValue("As the client says.");
  });

  it("need one to be chosen, and focus goes to the first", async () => {
    render(panel({ suggested: undefined }));
    expect(button("Confirm")).toBeEnabled();
    await press("Confirm");
    expect(screen.getByRole("alert")).toHaveTextContent("Pick an answer first.");
    expect(button("Met")).toHaveFocus();
    expect(onDecide).not.toHaveBeenCalled();

    await press("Partly met");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("that cannot be given say why and cannot be pressed", () => {
    render(panel({ answers: [{ ...ANSWERS[0], hint: "It has no evidence.", unavailable: true }] }));
    expect(button("Met It has no evidence.")).toBeDisabled();
  });

  it("go two to a row when there are many short ones", () => {
    const many = [...ANSWERS, ...ANSWERS].map((one, i) => ({ ...one, value: `${i}` as Verdict }));
    const { container, rerender } = render(panel({ answers: many }));
    expect(container.querySelector(".decision__options--pairs")).not.toBeNull();
    rerender(panel({ answers: many.map((one) => ({ ...one, hint: "Why." })) }));
    expect(container.querySelector(".decision__options--pairs")).toBeNull();
    rerender(panel());
    expect(container.querySelector(".decision__options--pairs")).toBeNull();
    expect(cssRule("DecisionPanel.css", ".decision__options--pairs")).toContain("repeat(2,");
  });
});

describe("recording it", () => {
  it("sends the answer, and no note for one that takes none", async () => {
    render(panel({ note: "Left from before." }));
    await press("Confirm");
    expect(onDecide.mock.calls).toEqual([["partly", null]]);
  });

  it("does not send an answer without the reason it needs, and says so at the field", async () => {
    render(panel());
    await press("Met");
    // Not before the press.
    expect(reason()).not.toHaveAttribute("aria-invalid");
    await press("Confirm");
    expect(onDecide).not.toHaveBeenCalled();
    expect(reason()).toHaveFocus();
    expect(reason()).toHaveAccessibleDescription("Add your reason.");

    await userEvent.type(reason()!, "The certificate came.");
    expect(reason()).not.toHaveAttribute("aria-invalid");
    await press("Confirm");
    expect(onDecide.mock.calls).toEqual([["met", "The certificate came."]]);
  });

  it("does not send a note that is too long", async () => {
    render(panel());
    await press("Met");
    fireEvent.change(reason()!, { target: { value: "x".repeat(2001) } });
    await press("Confirm");
    expect(onDecide).not.toHaveBeenCalled();
    expect(reason()).toHaveFocus();
  });

  it("locks the answers and the note while it is saved, and keeps focus on the button", async () => {
    const { rerender } = render(panel({ recorded: "met", note: "Why." }));
    await press("Confirm");
    rerender(panel({ recorded: "met", note: "Why.", saving: true }));
    expectBusy(button("Confirming..."));
    expect(button("Confirming...")).toHaveFocus();
    for (const name of ["Met", "Partly met Suggested", "Not met"]) {
      expect(button(name)).toBeDisabled();
    }
    expect(reason()).toBeDisabled();
    await press("Confirming...");
    expect(onDecide).toHaveBeenCalledOnce();
  });

  it("says that it is recorded, but not beside another answer", async () => {
    render(panel({ recorded: "partly", recordedWords: "Confirmed. You can change it later." }));
    expect(screen.getByText("Confirmed. You can change it later.")).toBeVisible();
    await press("Met");
    expect(screen.queryByText("Confirmed. You can change it later.")).toBeNull();
  });

  it("says why it was refused, and can be pressed again", async () => {
    render(panel({ error: "Your decision has not been saved." }));
    expect(screen.getByRole("alert")).toHaveTextContent("Your decision has not been saved.");
    await press("Confirm");
    expect(onDecide).toHaveBeenCalledOnce();
  });
});

describe("an answer that cannot be taken back", () => {
  const question = () => screen.queryByRole("group", { name: "Mark it Not met?" });

  it("is asked about first, on the safe button, and sent by the question's own", async () => {
    render(panel());
    await press("Not met");
    await press("Confirm");
    expect(onDecide).not.toHaveBeenCalled();
    expect(question()).toHaveAccessibleDescription("It blocks the sign-off.");
    expect(button("Not yet")).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    expect(question()).toBeNull();
    expect(button("Confirm")).toHaveFocus();

    await press("Confirm");
    await press("Mark it");
    expect(onDecide.mock.calls).toEqual([["not", null]]);
  });

  it("stays asked through a refusal, which is said once, and goes when it is recorded", async () => {
    const { rerender } = render(panel());
    await press("Not met");
    await press("Confirm");
    await press("Mark it");
    rerender(panel({ saving: true }));
    expectBusy(button("Marking..."));
    expect(button("Confirm")).not.toHaveAttribute("aria-busy");

    rerender(panel({ error: "Not saved." }));
    expect(question()).toContainElement(screen.getByRole("alert"));

    rerender(panel({ saving: true }));
    rerender(panel({ recorded: "not" }));
    expect(question()).toBeNull();
  });

  it("is not asked about any more when another answer is chosen", async () => {
    render(panel());
    await press("Not met");
    await press("Confirm");
    await press("Met");
    expect(question()).toBeNull();
    // Nor when they go back to it, until they press the button again.
    await press("Not met");
    expect(question()).toBeNull();
  });
});

describe("for a person who may not decide it", () => {
  it("has no answers and no button, only what was decided and who can", () => {
    const { container, rerender } = render(
      panel({ viewOnly: "Asha Rao can.", recorded: "met", note: "Why." }),
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(container).toHaveTextContent(
      "Decided MetYou can follow this review but not decide it. Asha Rao can.",
    );
    rerender(panel({ viewOnly: "Asha Rao can." }));
    expect(container).not.toHaveTextContent("Decided");
  });
});

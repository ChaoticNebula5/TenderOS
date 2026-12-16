import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { DecisionOption } from "./DecisionOption";

afterEach(() => {
  cleanup();
});

describe("DecisionOption", () => {
  it("says whether it is chosen, and asks to be when pressed", async () => {
    const onChoose = vi.fn();
    const { rerender } = render(
      <DecisionOption tone="amber" chosen={false} onChoose={onChoose} hint="Suggested">
        Met
      </DecisionOption>,
    );
    const option = screen.getByRole("button", { name: "Met Suggested" });
    expect(option).toHaveAttribute("aria-pressed", "false");
    expect(option).toHaveAttribute("type", "button");
    await userEvent.click(option);
    expect(onChoose).toHaveBeenCalledOnce();

    rerender(
      <DecisionOption tone="amber" chosen onChoose={onChoose}>
        Met
      </DecisionOption>,
    );
    expect(screen.getByRole("button", { name: "Met" })).toHaveAttribute("aria-pressed", "true");
  });

  it("cannot be chosen when it is off", async () => {
    const onChoose = vi.fn();
    render(
      <DecisionOption tone="neutral" chosen={false} disabled onChoose={onChoose}>
        Met
      </DecisionOption>,
    );
    await userEvent.click(screen.getByRole("button"));
    expect(onChoose).not.toHaveBeenCalled();
  });

  it.each([
    ["amber", "--amber", "--amber-soft"],
    ["slate", "--slate", "--slate-soft"],
    ["alarm", "--alarm", "--alarm-soft"],
    ["neutral", "--ink", "--sunk"],
  ] as const)("that means %s takes its colour when chosen, not before", (tone, ink, ground) => {
    render(
      <DecisionOption tone={tone} chosen onChoose={() => {}}>
        One
      </DecisionOption>,
    );
    expect(screen.getByRole("button")).toHaveClass("option", `option--${tone}`);
    expect(cssRule("DecisionOption.css", `.option--${tone}[aria-pressed="true"]`)).toBe(
      `border-color: var(${ink}); background-color: var(${ground}); color: var(${ink});`,
    );
    expect(cssRule("DecisionOption.css", `.option--${tone}`)).toBe("");
  });

  it("does not look like one to press when it is locked, and the chosen one stands out", () => {
    expect(cssRule("DecisionOption.css", '.option:disabled:not([aria-pressed="true"])')).toBe(
      "border-color: transparent; background-color: var(--sunk); color: var(--ink-3);",
    );
    // Nothing takes the chosen one's colours away.
    expect(cssRule("DecisionOption.css", ".option:disabled")).toBe("opacity: 1;");
    // This one's own fill is the locked ones'.
    expect(cssRule("DecisionOption.css", '.option--neutral[aria-pressed="true"]:disabled')).toBe(
      "background-color: transparent;",
    );
  });

  it("is 46 px high at least", () => {
    expect(cssRule("DecisionOption.css", ".option")).toContain("min-height: var(--option-height);");
  });
});

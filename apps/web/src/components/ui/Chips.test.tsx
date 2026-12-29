import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chips } from "./Chips";
import { cssRule } from "./cssRule";

afterEach(() => {
  cleanup();
});

const SHOW = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
] as const;

describe("Chips", () => {
  it("is a named group with the chosen one pressed, and only that one", () => {
    render(<Chips label="Show" chips={SHOW} value="closed" onChange={() => {}} />);
    const group = screen.getByRole("group", { name: "Show" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((chip) => [chip.textContent, chip.getAttribute("aria-pressed")]),
    ).toEqual([
      ["Open", "false"],
      ["Closed", "true"],
      ["All", "false"],
    ]);
  });

  it("is reached by Tab, one chip at a time, and chosen by Enter or Space", async () => {
    const user = userEvent.setup();
    const choose = vi.fn();
    render(<Chips label="Show" chips={SHOW} value="open" onChange={choose} />);
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Closed" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard(" ");
    expect(choose.mock.calls).toEqual([["closed"], ["all"]]);
  });

  it("says a count in its name, a nought too", () => {
    render(
      <Chips
        label="Show"
        chips={[
          { value: "look", label: "Need a look", count: 2 },
          { value: "all", label: "All", count: 0 },
        ]}
        value="look"
        onChange={() => {}}
      />,
    );
    expect(screen.getAllByRole("button").map((one) => one.textContent)).toEqual([
      "Need a look 2",
      "All 0",
    ]);
  });

  it("never submits a form it stands in", async () => {
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <Chips label="Show" chips={SHOW} value="open" onChange={() => {}} />
      </form>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "All" }));
    expect(submit).not.toHaveBeenCalled();
  });

  it("fills the chosen chip in ink", () => {
    const chosen = cssRule("Chips.css", '.chip[aria-pressed="true"]');
    expect(chosen).toContain("background-color: var(--ink)");
    expect(chosen).toContain(" color: var(--on-ink)");
    expect(cssRule("Chips.css", ".chip")).toContain("min-height: var(--chip-height)");
  });
});

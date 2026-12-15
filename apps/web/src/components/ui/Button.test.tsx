import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { buttonClassName } from "./buttonClassName";
import { cssRule } from "./cssRule";
import { expectBusy, expectFree } from "./testBusy";

// Same as the existing render tests: vitest globals are off, so Testing
// Library cannot register its own automatic cleanup.
afterEach(() => {
  cleanup();
});

describe("Button", () => {
  it.each([
    "primary",
    "secondary",
    "destructive",
    "text",
    "text-alarm",
    "quiet",
    "danger",
  ] as const)("renders the %s variant class", (variant) => {
    render(<Button variant={variant}>Approve</Button>);
    expect(screen.getByRole("button", { name: "Approve" })).toHaveClass("btn", `btn--${variant}`);
  });

  it("defaults to secondary and type=button", () => {
    render(<Button>Preview impact</Button>);
    const button = screen.getByRole("button", { name: "Preview impact" });
    expect(button).toHaveClass("btn--secondary");
    expect(button).toHaveAttribute("type", "button");
  });

  it("keeps an explicit type=submit", () => {
    render(<Button type="submit">Create bid</Button>);
    expect(screen.getByRole("button", { name: "Create bid" })).toHaveAttribute("type", "submit");
  });

  it("when not busy: works, with no busy attribute and its own label", async () => {
    const press = vi.fn();
    render(
      <Button busyLabel="Creating..." onClick={press}>
        Create bid
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Create bid" });
    expectFree(button);
    await userEvent.setup().click(button);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("passes disabled through without being busy", () => {
    render(<Button disabled>Reject</Button>);
    const button = screen.getByRole("button", { name: "Reject" });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute("aria-busy");
    expect(button).not.toHaveAttribute("aria-disabled");
  });

  it("appends an extra class through buttonClassName", () => {
    expect(buttonClassName("primary", "extra")).toBe("btn btn--primary extra");
    expect(buttonClassName()).toBe("btn btn--secondary");
  });
});

describe("a busy Button", () => {
  it.each([false, true])(
    "shows the busy label and keeps focus, with disabled=%s as well",
    async (disabled) => {
      const user = userEvent.setup();
      const button = (busy: boolean) => (
        <Button variant="primary" busy={busy} disabled={busy && disabled} busyLabel="Creating...">
          Create bid
        </Button>
      );
      const { rerender } = render(button(false));
      await user.click(screen.getByRole("button", { name: "Create bid" }));

      rerender(button(true));
      const busy = screen.getByRole("button", { name: "Creating..." });
      expectBusy(busy);
      expect(busy).toHaveFocus();
      expect(screen.queryByText("Create bid")).toBeNull();

      rerender(button(false));
      expectFree(screen.getByRole("button", { name: "Create bid" }));
    },
  );

  it("keeps its own label when it has no busy one", () => {
    render(<Button busy>Save title</Button>);
    expectBusy(screen.getByRole("button", { name: "Save title" }));
  });

  it("does nothing when pressed, by the pointer or the keyboard", async () => {
    const user = userEvent.setup();
    const press = vi.fn();
    const around = vi.fn();
    render(
      <div onClick={around}>
        <Button busy onClick={press}>
          Approve
        </Button>
      </div>,
    );
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await user.keyboard("{Enter} ");
    expect(press).not.toHaveBeenCalled();
    expect(around).not.toHaveBeenCalled();
  });

  it("does not submit its form, by a press or by Enter in a field", async () => {
    const user = userEvent.setup();
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const form = (busy: boolean) => (
      <form onSubmit={submit}>
        <input aria-label="Name" />
        <Button type="submit" busy={busy}>
          Create bid
        </Button>
      </form>
    );
    const { rerender } = render(form(true));
    await user.click(screen.getByRole("button", { name: "Create bid" }));
    await user.type(screen.getByLabelText("Name"), "Cuttack{Enter}");
    expect(submit).not.toHaveBeenCalled();

    // The same two presses submit once it is free, so the test can see one.
    rerender(form(false));
    await user.type(screen.getByLabelText("Name"), "{Enter}");
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe("Button.css", () => {
  const rule = (selector: string) => cssRule("Button.css", selector);
  const hover = (variant: string) =>
    rule(`.btn--${variant}:hover:not(:disabled, [aria-disabled="true"])`);

  it("takes its size from the tokens old screens set back", () => {
    const base = rule(".btn");
    expect(base).toContain("min-height: var(--button-height)");
    expect(base).toContain("padding: 0 var(--button-side)");
    expect(base).toContain("font-size: var(--button-text)");
    expect(base).toContain("border-radius: var(--radius-button)");
  });

  it.each([
    ["primary", "--ink", "--on-ink", "--amber"],
    ["destructive", "--alarm", "--on-ink", "--ink"],
  ])("%s is filled, and the fill changes on hover", (variant, fill, text, over) => {
    expect(rule(`.btn--${variant}`)).toContain(`background-color: var(${fill})`);
    expect(rule(`.btn--${variant}`)).toContain(` color: var(${text})`);
    expect(hover(variant)).toContain(`background-color: var(${over})`);
    expect(rule(`.btn--${variant}:disabled`)).toContain("background-color: var(--sunk)");
  });

  it("secondary is outlined with no fill, and gets one on hover", () => {
    expect(rule(".btn--secondary")).toContain("border-color: var(--rule)");
    expect(rule(".btn--secondary")).toContain("background-color: transparent");
    expect(rule(".btn--secondary")).toContain(" color: var(--ink)");
    expect(hover("secondary")).toContain("border-color: var(--ink-3)");
    expect(hover("secondary")).toContain("background-color: var(--sunk)");
  });

  it("text is underlined, in ink or in alarm", () => {
    expect(rule(".btn--text")).toContain("text-decoration: underline");
    expect(rule(".btn--text")).toContain(" color: var(--ink)");
    expect(rule(".btn--text-alarm")).toContain("text-decoration: underline");
    expect(rule(".btn--text-alarm")).toMatch(/ color: var\(--alarm\);$/);
  });

  it("disabled is quiet text at full strength", () => {
    expect(rule(".btn:disabled")).toContain("color: var(--ink-3)");
    expect(rule(".btn:disabled")).toContain("opacity: 1");
  });

  // Polish pass: a quiet button is a control, not text - it draws the 3:1
  // control border on a transparent fill.
  it("gives the quiet variant the control border and no fill", () => {
    expect(rule(".btn--quiet")).toContain("border-color: var(--control-border)");
    expect(rule(".btn--quiet")).toContain("background-color: transparent");
  });
});

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { CheckIcon, StatusIcon } from "./icons";
import { OutcomeLine, OutcomeLines } from "./OutcomeLine";
import { expectBusy } from "./testBusy";

// One line and the box round them. When there is one, and what it says, is
// GateDecisions.test.tsx's; that nothing is left under it in a browser is
// e2e/review-parts.spec.ts's.

let sheet: HTMLStyleElement;
let resized: () => void;
const scrolled = vi.fn();

const placed = (position: "sticky" | "static") => {
  sheet.textContent = `.outcome-lines { position: ${position}; }`;
};

beforeEach(() => {
  sheet = document.head.appendChild(document.createElement("style"));
  placed("sticky");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(57);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
  Element.prototype.scrollIntoView = scrolled;
});

afterEach(() => {
  cleanup();
  sheet.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const line = (more: Partial<Parameters<typeof OutcomeLine>[0]> = {}) => (
  <MemoryRouter>
    <button>On the page</button>
    <OutcomeLines>
      <OutcomeLine tone="done" to="/tenders/t1/compliance" onDismiss={() => {}} {...more}>
        Compliance review approved.
      </OutcomeLine>
    </OutcomeLines>
  </MemoryRouter>
);

describe("an outcome line", () => {
  it("is in a named part of the page, and its controls say which line they are for", async () => {
    const onDismiss = vi.fn();
    const onCheckAgain = vi.fn();
    const { container } = render(line({ onDismiss, onCheckAgain }));
    expect(screen.getByRole("region", { name: "How your decision ended" })).toBeVisible();

    const link = screen.getByRole("link", { name: "Open the review" });
    expect(link).toHaveAttribute("href", "/tenders/t1/compliance");
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    const check = screen.getByRole("button", { name: "Check again" });
    for (const control of [link, dismiss, check]) {
      expect(control).toHaveAccessibleDescription("Compliance review approved.");
    }
    await userEvent.click(dismiss);
    expect(onDismiss).toHaveBeenCalledOnce();
    await userEvent.click(check);
    expect(onCheckAgain).toHaveBeenCalledOnce();

    // Specs look for these across the whole page, and the line is in the shell.
    expect(
      container.querySelector("section, ul, li, strong, aside, table, h1, h2, h3, h4, h5, h6"),
    ).toBeNull();
    // It is said aloud by the shell's status region, not twice.
    expect(container.querySelector('[role="status"], [role="alert"]')).toBeNull();
  });

  it("has no link without a page, and no Check again when the ending is known", () => {
    render(line({ to: null }));
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("is busy while it checks", () => {
    render(line({ onCheckAgain: () => {}, checking: true }));
    expectBusy(screen.getByRole("button", { name: "Checking..." }));
  });

  it("has a mark for how it ended, in that colour", () => {
    const { container, rerender } = render(line());
    const mark = (tone: string) =>
      container.querySelector(`.outcome-line--${tone} .outcome-line__words svg`)!.outerHTML;
    expect(mark("done")).toBe(renderToStaticMarkup(<CheckIcon />));
    rerender(line({ tone: "failed" }));
    expect(mark("failed")).toBe(renderToStaticMarkup(<StatusIcon tone="warning" />));
    expect(cssRule("OutcomeLine.css", ".outcome-line--done svg")).toBe("color: var(--amber);");
    expect(cssRule("OutcomeLine.css", ".outcome-line--failed svg")).toBe("color: var(--alarm);");
  });
});

describe("the top of the window", () => {
  const room = () => document.documentElement.style.getPropertyValue("--outcome-line-height");
  const at = (element: Element, top: number, height: number) =>
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 100, height));

  it("is left free by the page when it scrolls, while there is a line", () => {
    const { unmount } = render(line());
    expect(room()).toBe("57px");
    unmount();
    expect(room()).toBe("");
    expect(cssRule("../../index.css", "html")).toContain(
      "scroll-padding-top: calc( var(--outcome-line-height, 0px) + var(--find-row-height, 0px) + var(--space-2) );",
    );
  });

  it("is left free by a review's rail, which stays in view under it", () => {
    const rail = cssRule("ReviewLayout.css", ".review__rail");
    expect(rail).toContain("top: calc(var(--outcome-line-height, 0px) + var(--space-4));");
    expect(rail).toContain("- var(--outcome-line-height, 0px) )");
  });

  // Where the control with focus is, when the line has come or grown.
  it.each([
    ["is under the line", 20, 44, 1],
    ["is partly under it", 50, 44, 1],
    ["is clear of it", 60, 44, 0],
    ["has scrolled away above", -50, 44, 0],
    ["is too high to fit anyway", 20, 880, 0],
  ])("shows the control with focus when it %s", (_where, top, height, times) => {
    render(line());
    const control = screen.getByRole("button", { name: "On the page" });
    act(() => control.focus());
    at(screen.getByRole("region"), 0, 57);
    at(control, top, height);
    scrolled.mockClear();

    resized();
    expect(scrolled).toHaveBeenCalledTimes(times);
    if (times > 0) expect(scrolled.mock.contexts).toEqual([control]);
  });

  it("does not move the page for a control of its own, or where it does not stay", () => {
    render(line());
    at(screen.getByRole("region"), 0, 57);
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    at(dismiss, 6, 44);
    act(() => dismiss.focus());
    resized();

    const control = screen.getByRole("button", { name: "On the page" });
    at(control, 20, 44);
    placed("static");
    act(() => control.focus());
    resized();
    expect(scrolled).not.toHaveBeenCalled();
    expect(room()).toBe("0px");
  });
});

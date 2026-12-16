import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { FinishBar } from "./FinishBar";

// What the bar measures and asks for. That nothing ends up under it is checked
// in a browser (e2e/kit.spec.ts), because jsdom has no layout.

let height: number;
let sheet: HTMLStyleElement;
let resized: () => void;
let frames: (() => void)[];
const observed: Element[] = [];
const disconnect = vi.fn();
const scrolled = vi.fn();

// jsdom does not read FinishBar.css, where a narrow or low window makes it static.
const placed = (position: "sticky" | "static") => {
  sheet.textContent = `.finish-bar { position: ${position}; }`;
};

beforeEach(() => {
  height = 69;
  sheet = document.head.appendChild(document.createElement("style"));
  placed("sticky");
  frames = [];
  observed.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(element: Element) {
        observed.push(element);
      }
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => frames.push(callback));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  // jsdom has none.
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

const room = () => document.documentElement.style.getPropertyValue("--finish-bar-height");
const show = () =>
  render(
    <>
      <button>Outside</button>
      <button>Another</button>
      <FinishBar actions={<button>Finish</button>}>1 of 4 reviewed.</FinishBar>
    </>,
  );

// Focus after a key, or after a press, then the next frame.
function focusAfter(event: "keydown" | "pointerdown", name: string) {
  act(() => {
    document.body.dispatchEvent(new Event(event, { bubbles: true }));
    [...document.querySelectorAll("button")].find((one) => one.textContent === name)!.focus();
  });
}
const nextFrame = () => act(() => frames.splice(0).forEach((frame) => frame()));

describe("FinishBar", () => {
  it("is a named part of the page, with its words and its actions", () => {
    const { container } = show();
    const bar = container.querySelector("section")!;
    expect(bar).toHaveAttribute("aria-label", "Finish the review");
    expect(bar).toHaveTextContent("1 of 4 reviewed.");
    expect(bar.querySelector(".finish-bar__actions button")).toHaveTextContent("Finish");
  });

  it("gives the page its height, again when it changes, and takes it back at the end", () => {
    const { container, unmount } = show();
    expect(room()).toBe("69px");
    expect(observed).toEqual([container.querySelector("section")]);

    height = 102;
    resized();
    expect(room()).toBe("102px");

    unmount();
    expect(room()).toBe("");
    expect(disconnect).toHaveBeenCalledOnce();
    height = 50;
    window.dispatchEvent(new Event("resize"));
    expect(room()).toBe("");
  });

  it("asks for no room where it does not stay in place", () => {
    show();
    placed("static");
    window.dispatchEvent(new Event("resize"));
    expect(room()).toBe("0px");
  });

  it("brings the whole of a control into view after the keyboard moves focus, at once", () => {
    show();
    focusAfter("keydown", "Outside");
    // After the browser's own scroll, not before it.
    expect(scrolled).not.toHaveBeenCalled();
    nextFrame();

    expect(scrolled.mock.contexts).toEqual([screen.getByRole("button", { name: "Outside" })]);
    expect(scrolled).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
      behavior: "instant",
    });
  });

  it("never moves the page under a press", () => {
    show();
    focusAfter("keydown", "Outside");
    nextFrame();
    scrolled.mockClear();

    focusAfter("pointerdown", "Another");
    nextFrame();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("does not move the page for focus that no key moved", () => {
    show();
    act(() => screen.getByRole("button", { name: "Outside" }).focus());
    nextFrame();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("leaves its own controls alone, and one that has lost focus again", () => {
    show();
    focusAfter("keydown", "Finish");
    nextFrame();
    expect(scrolled).not.toHaveBeenCalled();

    focusAfter("keydown", "Outside");
    act(() => screen.getByRole("button", { name: "Outside" }).blur());
    nextFrame();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("does nothing about focus where it does not stay in place", () => {
    show();
    placed("static");
    focusAfter("keydown", "Outside");
    nextFrame();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("stops listening when it goes", () => {
    const { unmount } = show();
    unmount();
    const left = document.createElement("button");
    left.textContent = "Left";
    document.body.append(left);
    focusAfter("keydown", "Left");
    nextFrame();
    expect(scrolled).not.toHaveBeenCalled();
    left.remove();
  });

  it("has its height added to the room the page leaves when it scrolls", () => {
    expect(cssRule("../../index.css", "html")).toContain(
      "scroll-padding-bottom: calc(var(--finish-bar-height, 0px) + var(--space-2));",
    );
  });
});

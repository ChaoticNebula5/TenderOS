import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cssRule } from "./cssRule";
import { PhaseBar } from "./PhaseBar";
import { ProgressLine } from "./ProgressLine";
import { Tally } from "./Tally";

// Tally, PhaseBar and ProgressLine: a bar that is not read out, with its facts
// in text beside it (DESIGN.md, "The Label Beside Rule"), and no inline style
// anywhere, which the Content Security Policy would block.

afterEach(() => {
  cleanup();
});

const PARTS = [
  { label: "met", count: 30, tone: "amber" },
  { label: "partly met", count: 0, tone: "slate" },
  { label: "no evidence", count: 8, tone: "alarm" },
  { label: "clarification needed", count: 2, tone: "neutral" },
] as const;

describe("Tally", () => {
  it("gives each part its share of the bar, one after the other, and leaves a zero out", () => {
    const { container } = render(<Tally parts={PARTS} />);
    const bar = container.querySelector("svg.tally__bar")!;
    expect(bar).toHaveAttribute("aria-hidden", "true");
    expect(
      [...bar.children].map((box) => [
        box.querySelector("rect")!.getAttribute("class"),
        box.getAttribute("x"),
        box.getAttribute("width"),
      ]),
    ).toEqual([
      ["tally__segment tally__segment--amber", "0%", "75%"],
      ["tally__segment tally__segment--alarm", "75%", "20%"],
      ["tally__segment tally__segment--neutral", "95%", "5%"],
    ]);
    expect(container.innerHTML).not.toContain("style=");
  });

  // Tally.css gives the width too, so this is the only check of the attribute.
  // A browser that does not take an SVG shape's width from CSS draws nothing
  // without it.
  it("fills each share by an attribute, not only by CSS", () => {
    const { container } = render(<Tally parts={PARTS} />);
    const fills = [...container.querySelectorAll("svg.tally__bar rect")];
    expect(fills.map((rect) => rect.getAttribute("width"))).toEqual(["100%", "100%", "100%"]);
  });

  it("says every count in words, a zero too", () => {
    const { container } = render(<Tally parts={PARTS} />);
    expect([...container.querySelectorAll("p > span")].map((part) => part.textContent)).toEqual([
      "30 met",
      "0 partly met",
      "8 no evidence",
      "2 clarification needed",
    ]);
  });

  it("has no bar when there is nothing to share out", () => {
    const { container } = render(<Tally parts={[{ label: "met", count: 0, tone: "amber" }]} />);
    expect(container.querySelector("svg")).toBeNull();
    expect(container).toHaveTextContent("0 met");
  });

  it.each([
    ["amber", "--amber-fill"],
    ["slate", "--slate-fill"],
    ["alarm", "--alarm-fill"],
    ["neutral", "--ink-3"],
  ])("fills %s with its own colour", (tone, fill) => {
    expect(cssRule("Tally.css", `.tally__segment--${tone}`)).toBe(`fill: var(${fill});`);
  });
});

describe("PhaseBar", () => {
  it("draws one segment for each phase, in order, and says where the bid is", () => {
    const { container } = render(
      <PhaseBar phases={["done", "now", "later"]} label="2 of 3 · Our response" />,
    );
    const bar = container.querySelector("svg")!;
    expect(bar).toHaveAttribute("aria-hidden", "true");
    expect(bar).toHaveAttribute("width", "96");
    expect(
      [...bar.children].map((segment) => [
        segment.getAttribute("class"),
        segment.getAttribute("x"),
      ]),
    ).toEqual([
      ["phase-bar__phase phase-bar__phase--done", "0"],
      ["phase-bar__phase phase-bar__phase--now", "33"],
      ["phase-bar__phase phase-bar__phase--later", "66"],
    ]);
    expect(container).toHaveTextContent(/^2 of 3 · Our response$/);
    expect(container.innerHTML).not.toContain("style=");
  });

  it.each([
    ["done", "--ink"],
    ["now", "--amber-fill"],
    ["failed", "--alarm-fill"],
    ["later", "--rule"],
  ])("fills a phase that is %s with its own colour", (phase, fill) => {
    expect(cssRule("PhaseBar.css", `.phase-bar__phase--${phase}`)).toBe(`fill: var(${fill});`);
  });
});

describe("ProgressLine", () => {
  it.each([
    [0, 4, "0%"],
    [1, 4, "25%"],
    [4, 4, "100%"],
  ])("draws %i of %i as %s of the line, and says it in words", (done, total, width) => {
    const { container } = render(<ProgressLine done={done} total={total} word="reviewed" />);
    const bar = container.querySelector("svg")!;
    expect(bar).toHaveAttribute("aria-hidden", "true");
    expect(bar.querySelector(".progress-line__all")).toHaveAttribute("width", "100%");
    expect(bar.querySelector(".progress-line__done")).toHaveAttribute("width", width);
    expect(container).toHaveTextContent(`${done} of ${total} reviewed`);
    expect(container.innerHTML).not.toContain("style=");
  });

  it("has no line when there is nothing to do", () => {
    const { container } = render(<ProgressLine done={0} total={0} word="reviewed" />);
    expect(container.querySelector("svg")).toBeNull();
    expect(container).toHaveTextContent("0 of 0 reviewed");
  });

  // In a parent that stacks, a flex-basis is a height: 260px of nothing.
  it("gets its size from a width, so it is the same in any parent", () => {
    const rule = cssRule("ProgressLine.css", ".progress-line");
    expect(rule).toContain(" width: 260px;");
    expect(rule).not.toMatch(/flex:|flex-basis/);
  });
});

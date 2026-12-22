import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Letter } from "./Letter";
import type { LetterProps } from "./Letter";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T06:00:00Z") });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const BLANK: LetterProps = {
  organisation: null,
  name: null,
  domain: null,
  cover: "none",
  differs: false,
  signed: false,
  script: false,
};
const KNOWN = { ...BLANK, organisation: "Coastal Infra Projects", name: "Asha Rao" };
const draw = (props: LetterProps) => render(<Letter {...props} />).container;

describe("Letter", () => {
  it("leaves lines for what is not known, and draws no seal", () => {
    const letter = draw(BLANK);
    expect(letter.querySelectorAll(".letter__blank")).toHaveLength(2);
    expect(letter.querySelector("svg")).toBeNull();
    expect(letter).toHaveTextContent("Seal of the bidder");
    expect(letter).toHaveTextContent("22 Dec 2026");
  });

  it("shows the organisation, the domain and the name it is given", () => {
    const letter = draw({ ...KNOWN, domain: "coastalinfra.in" });
    expect(letter.querySelector(".letter__from")).toHaveTextContent("Coastal Infra Projects");
    expect(letter.querySelector(".letter__domain")).toHaveTextContent("coastalinfra.in");
    expect(letter.querySelector(".letter__name")).toHaveTextContent("Asha Rao");
    expect(letter.querySelector(".letter__initials")).toHaveTextContent("CP");
  });

  it("is not signed until it is signed", () => {
    expect(draw(KNOWN).querySelector(".letter__pen")).toBeEmptyDOMElement();
    cleanup();
    expect(draw({ ...KNOWN, signed: true }).querySelector(".letter__pen")).toHaveTextContent(
      "Asha Rao",
    );
  });

  it("is signed by nobody when the name is not known", () => {
    const letter = draw({ ...KNOWN, name: null, signed: true });
    expect(letter.querySelector(".letter__pen")).toBeEmptyDOMElement();
    expect(letter.querySelector(".letter__name .letter__blank")).not.toBeNull();
  });

  // Every figure and word of the price, and nothing else.
  it.each(["covered", "peek"] as const)("covers the price: %s", (cover) => {
    const letter = draw({ ...KNOWN, cover });
    const covered = [...letter.querySelectorAll(`.letter__price--${cover}`)];
    expect(covered.map((one) => one.textContent)).toEqual([
      "₹3,48,75,000",
      "rupees three crore forty-eight lakh seventy-five thousand only.",
    ]);
  });

  it("covers nothing otherwise", () => {
    expect(draw(KNOWN).querySelector("[class*='letter__price--']")).toBeNull();
  });

  it("is stamped when the signature differs", () => {
    draw(KNOWN);
    expect(screen.queryByText("SIGNATURE DIFFERS")).toBeNull();
    cleanup();
    draw({ ...KNOWN, differs: true });
    expect(screen.getByText("SIGNATURE DIFFERS")).toBeInTheDocument();
  });

  it("writes a longer name smaller", () => {
    const size = (name: string) =>
      draw({ ...KNOWN, name }).querySelector(".letter__pen")!.className;
    expect(size("Asha Rao")).toContain("letter__pen--short");
    expect(size("Meera Krishnaswamy")).toContain("letter__pen--medium");
    expect(size("x".repeat(44))).toContain("letter__pen--long");
    expect(size("x".repeat(80))).toContain("letter__pen--longest");
  });
});

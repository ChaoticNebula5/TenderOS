import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { PageStrip } from "./PageStrip";

// The arithmetic of the strip. How it looks is in the pictures.

afterEach(cleanup);

const drawn = () => document.querySelector(".page-strip")!;
const part = (name: string) => drawn().querySelector(`.page-strip__${name}`);

it("has the first page at the left end and the last at the right", () => {
  render(<PageStrip count={4} marked={[1, 2, 4]} />);
  expect(drawn().querySelector("svg")).toHaveAttribute("viewBox", "0 0 3 17");
  expect(part("marks")).toHaveAttribute("d", "M0 17V7M1 17V7M3 17V7");
  expect(part("here")).toBeNull();
});

it("lays the band from the first page of a run to its last", () => {
  render(<PageStrip count={212} marked={[24, 128]} runs={[{ from: 25, to: 127 }]} />);
  expect(part("run")).toHaveAttribute("x", "24");
  expect(part("run")).toHaveAttribute("width", "102");
});

it("draws the page that is shown over the marks, and taller", () => {
  render(<PageStrip count={212} marked={[17]} here={17} on="paper" />);
  expect(part("here")).toHaveAttribute("d", "M16 17V0");
  expect(drawn().querySelector("svg")!.lastElementChild).toBe(part("here"));
});

it("is one path for a file of 2,000 pages, and empty where nothing came from it", () => {
  const { rerender } = render(
    <PageStrip count={2000} marked={Array.from({ length: 2000 }, (_, at) => at + 1)} />,
  );
  expect(drawn().querySelectorAll("path")).toHaveLength(2);
  rerender(<PageStrip count={2000} marked={[]} />);
  expect(part("line")).not.toBeNull();
  expect(part("marks")).toBeNull();
});

it("is a picture of what is said in words: a screen reader is not told of it", () => {
  render(<PageStrip count={2} marked={[1]} />);
  expect(drawn()).toHaveAttribute("aria-hidden", "true");
});

it("is not there for a file of one page", () => {
  const { container } = render(<PageStrip count={1} marked={[1]} />);
  expect(container).toBeEmptyDOMElement();
});

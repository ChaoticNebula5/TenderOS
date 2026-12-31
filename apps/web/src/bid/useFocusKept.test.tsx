import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ofRow, rowButtonOf, rowId } from "../requirementList/rowIds";
import { useFocusKept } from "./useFocusKept";

// Where focus goes when what had it leaves the page, branch by branch. That the
// page stays where it is is a browser's test (e2e/list-pages.spec.ts): here only
// that the browser was told not to scroll.

interface PageProps {
  // The large line can come later than the rest.
  line?: boolean;
  // Row A with its own button, and whether what is under it is there.
  row?: boolean;
  under?: boolean;
  // Its paper beside the list, and one that stands in no row.
  paper?: boolean;
  elsewhere?: boolean;
  // The page says what stands in for an element.
  standsIn?: boolean;
}

// A part that goes by itself, without the page being drawn again.
function GoesByItself() {
  const [isThere, setThere] = useState(true);
  return isThere && <button onClick={() => setThere(false)}>Goes by itself</button>;
}

function Page({
  line = true,
  row = true,
  under = true,
  paper = true,
  elsewhere = true,
  standsIn = true,
}: PageProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const { handlers } = useFocusKept(title, standsIn ? rowButtonOf : undefined);
  return (
    <main {...handlers}>
      {line && (
        <h1 ref={title} tabIndex={-1}>
          The title
        </h1>
      )}
      {row && (
        <div>
          <button id={rowId("a")}>Row A</button>
          <div {...ofRow("a")}>
            <p>{under && <button>In the row</button>}</p>
          </div>
        </div>
      )}
      <div {...ofRow("a")}>{paper && <button>On its paper</button>}</div>
      {elsewhere && <button>Elsewhere</button>}
      <button>Another</button>
      <GoesByItself />
    </main>
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const title = () => screen.getByRole("heading");
const focused = () => document.activeElement;

// Puts focus on `name`, then draws the page as `after`.
function goes(name: string, after: PageProps, before: PageProps = {}) {
  const { rerender } = render(<Page {...before} />);
  button(name).focus();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  rerender(<Page {...before} {...after} />);
  return { focus, rerender };
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("what had focus has gone", () => {
  it.each([
    ["in the open row", "In the row", { under: false }],
    ["on its paper", "On its paper", { paper: false }],
  ])("%s: the row's own button has it, and nothing scrolls", (_where, name, after) => {
    const { focus } = goes(name, after);
    expect(focused()).toBe(button("Row A"));
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it("with its row gone too it is the title, which is scrolled to", () => {
    const { focus } = goes("On its paper", { paper: false, row: false });
    expect(focused()).toBe(title());
    expect(focus).toHaveBeenCalledExactlyOnceWith();
  });

  it("the row's own button goes: the title", () => {
    goes("Row A", { row: false });
    expect(focused()).toBe(title());
  });

  it("it stood in no row: the title", () => {
    const { focus } = goes("Elsewhere", { elsewhere: false });
    expect(focused()).toBe(title());
    expect(focus).toHaveBeenCalledExactlyOnceWith();
  });

  it("on a page that names nothing in its place: the title, as on the Bid page", () => {
    const { focus } = goes("In the row", { under: false }, { standsIn: false });
    expect(focused()).toBe(title());
    expect(focus).toHaveBeenCalledExactlyOnceWith();
  });
});

describe("the title is not there yet", () => {
  it("the commit that brings it brings focus", () => {
    const { rerender } = goes("Elsewhere", { elsewhere: false }, { line: false });
    expect(focused()).toBe(document.body);
    rerender(<Page elsewhere={false} />);
    expect(focused()).toBe(title());
  });

  it("the row does not wait for it", () => {
    goes("In the row", { under: false }, { line: false });
    expect(focused()).toBe(button("Row A"));
  });
});

describe("a person who has moved on is left where they are", () => {
  it("to another button, before the first one went", () => {
    const { rerender } = render(<Page />);
    button("In the row").focus();
    button("Another").focus();
    rerender(<Page under={false} />);
    expect(focused()).toBe(button("Another"));
  });

  // Between the going and the page's next drawing they have pressed Tab.
  it("to the header, after it went by itself", () => {
    const { rerender } = render(
      <>
        <button>In the header</button>
        <Page />
      </>,
    );
    button("Goes by itself").focus();
    fireEvent.click(button("Goes by itself"));
    expect(focused()).toBe(document.body);
    button("In the header").focus();
    rerender(
      <>
        <button>In the header</button>
        <Page />
      </>,
    );
    expect(focused()).toBe(button("In the header"));
  });

  it("off every element, before it went", () => {
    const { rerender } = render(<Page />);
    button("In the row").focus();
    button("In the row").blur();
    rerender(<Page under={false} />);
    expect(focused()).toBe(document.body);
  });

  it("and what went is asked about once only", () => {
    const { rerender } = goes("In the row", { under: false });
    button("Row A").blur();
    rerender(<Page under={false} paper={false} />);
    expect(focused()).toBe(document.body);
  });
});

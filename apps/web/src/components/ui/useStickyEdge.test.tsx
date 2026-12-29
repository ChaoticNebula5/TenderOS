import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStickyEdge } from "./useStickyEdge";

// When a part says its height to the page. What the page does with it is
// FinishBar.test.tsx's and OutcomeLine.test.tsx's.

let grow: (height: number) => void;

beforeEach(() => {
  let height = 66;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(heard: () => void) {
        grow = (now) => {
          height = now;
          heard();
        };
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Part({ said }: { said?: "at once" | "once left" }) {
  const part = useRef<HTMLDivElement>(null);
  useStickyEdge(part, "--its-height", said);
  return (
    <>
      <div ref={part} style={{ position: "sticky" }}>
        <input aria-label="In it" />
        <button>In it too</button>
      </div>
      <button>On the page</button>
    </>
  );
}
const room = () => document.documentElement.style.getPropertyValue("--its-height");
const go = (to: HTMLElement) => act(() => to.focus());

it("says a new height at once, also while focus is in it", () => {
  render(<Part />);
  expect(room()).toBe("66px");
  go(screen.getByLabelText("In it"));
  grow(97);
  expect(room()).toBe("97px");
});

it("says it once left, and not while focus is in it", () => {
  render(<Part said="once left" />);
  expect(room()).toBe("66px");
  go(screen.getByLabelText("In it"));
  grow(97);
  // Each new value there is the style of the whole page worked out again.
  expect(room()).toBe("66px");
  go(screen.getByRole("button", { name: "In it too" }));
  expect(room()).toBe("66px");
  go(screen.getByRole("button", { name: "On the page" }));
  expect(room()).toBe("97px");
  // And at once again, with focus elsewhere.
  grow(66);
  expect(room()).toBe("66px");
});

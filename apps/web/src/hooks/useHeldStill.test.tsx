import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHeldStill } from "./useHeldStill";
import type { HeldStill } from "./useHeldStill";

const onPress = vi.fn();
let still: HeldStill;

function Part() {
  still = useHeldStill();
  return (
    <div {...still.handlers}>
      <button type="button" onClick={onPress}>
        Yes
      </button>
    </div>
  );
}

// Whether the browser would go on with each: move focus, and press.
const press = () => {
  const yes = screen.getByRole("button");
  return [fireEvent.mouseDown(yes), fireEvent.click(yes)];
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  onPress.mockClear();
  render(<Part />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a part of the page that has just changed", () => {
  it("takes no press and no focus for half a second, and then both", () => {
    still.changed();
    expect(press()).toEqual([false, false]);
    vi.advanceTimersByTime(499);
    expect(press()).toEqual([false, false]);
    expect(onPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(press()).toEqual([true, true]);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("takes them at once where nothing changed, or the person's own press brought it", () => {
    expect(press()).toEqual([true, true]);
    still.changed();
    still.letGo();
    expect(press()).toEqual([true, true]);
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it("gives the same functions at every draw, so that an effect may name them", () => {
    const before = still;
    cleanup();
    const { rerender } = render(<Part />);
    const first = still;
    rerender(<Part />);
    expect(still.changed).toBe(first.changed);
    expect(still.letGo).toBe(first.letGo);
    expect(still.handlers).toBe(first.handlers);
    expect(before.changed).not.toBe(first.changed);
  });
});

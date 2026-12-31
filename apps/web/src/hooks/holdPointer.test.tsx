import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdPointer, letPointerGo } from "./holdPointer";

// The whole window for half a second after a part of the page has gone: the mouse and a
// finger do nothing, and the keyboard is as it was.

const onPress = vi.fn();
const onRow = vi.fn();

// Whether the browser would go on with each: move focus, and press. A finger's tap is
// both of these too, after its own events.
const press = (name = "A row") => {
  const row = screen.getByRole("button", { name });
  return [fireEvent.mouseDown(row, { detail: 1 }), fireEvent.click(row, { detail: 1 })];
};

beforeEach(() => {
  vi.useFakeTimers();
  onPress.mockClear();
  onRow.mockClear();
  render(
    // A part that listens on the way down hears nothing of it either.
    <div onClickCapture={onRow}>
      <button type="button" onClick={onPress}>
        A row
      </button>
    </div>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("takes no press anywhere for half a second, and then as before", () => {
  holdPointer();
  expect(press()).toEqual([false, false]);
  vi.advanceTimersByTime(499);
  expect(press()).toEqual([false, false]);
  expect(onPress).not.toHaveBeenCalled();
  expect(onRow).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(press()).toEqual([true, true]);
  expect(onPress).toHaveBeenCalledOnce();
});

it("never holds the keyboard, whose presses are clicks without a pointer", () => {
  holdPointer();
  const row = screen.getByRole("button", { name: "A row" });
  expect(fireEvent.click(row, { detail: 0 })).toBe(true);
  expect(onPress).toHaveBeenCalledOnce();
});

it("counts from the last of two, and is one hold", () => {
  holdPointer();
  vi.advanceTimersByTime(400);
  holdPointer();
  vi.advanceTimersByTime(400);
  expect(press()).toEqual([false, false]);
  vi.advanceTimersByTime(100);
  expect(press()).toEqual([true, true]);
  holdPointer();
  letPointerGo();
  expect(press()).toEqual([true, true]);
});

import { expect } from "vitest";

// Tests only: what a busy Button is, and what it is when the work is over. A
// busy button is not `disabled` (Button.tsx), so toBeDisabled() fails on it
// and toBeEnabled() passes on it; these say what is meant.

export function expectBusy(button: HTMLElement) {
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toHaveAttribute("aria-disabled", "true");
  // Still a Tab stop, and it keeps focus.
  expect(button).not.toHaveAttribute("disabled");
}

export function expectFree(button: HTMLElement) {
  expect(button).toBeEnabled();
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button).not.toHaveAttribute("aria-disabled");
}

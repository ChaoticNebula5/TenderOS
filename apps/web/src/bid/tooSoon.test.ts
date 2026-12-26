import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tooSoon } from "./tooSoon";

describe("a press that comes too soon", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
  afterEach(() => void vi.useRealTimers());

  it("is one within half a second of what appeared, and never one before it", () => {
    const appearedAt = performance.now();
    expect(tooSoon(appearedAt)).toBe(true);
    vi.advanceTimersByTime(499);
    expect(tooSoon(appearedAt)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tooSoon(appearedAt)).toBe(false);
    expect(tooSoon(null)).toBe(false);
  });
});

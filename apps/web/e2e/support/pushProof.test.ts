import { describe, expect, it } from "vitest";

import { findPushedRefetch } from "./pushProof.js";
import type { LiveTabEntry } from "./pushProof.js";

// Plan item 66, PR 46: step 11's push proof, on hand-written tab logs.

const DECIDED_AT = Date.parse("2026-11-30T10:00:00.500000+00:00");
const BEFORE = "2026-11-30T10:00:00.100000+00:00";
const AFTER = "2026-11-30T10:00:03.000000+00:00";

const open: LiveTabEntry = { kind: "open" };
const tasksAnswered: LiveTabEntry = { kind: "tasks", status: 200 };

describe("findPushedRefetch", () => {
  it("finds a message for a later event followed by an answered tasks fetch", () => {
    const log: LiveTabEntry[] = [
      open,
      tasksAnswered,
      { kind: "message", timestamp: AFTER },
      tasksAnswered,
    ];

    expect(findPushedRefetch(log, DECIDED_AT)).toEqual({
      messageIndex: 2,
      fetchIndex: 3,
      status: 200,
    });
  });

  it("does not count a tasks fetch with no message before it (PR 30's run 1)", () => {
    // The after-connect refetch, after the approval click, with no message.
    const log: LiveTabEntry[] = [open, open, tasksAnswered, tasksAnswered];

    expect(findPushedRefetch(log, DECIDED_AT)).toBeNull();
  });

  it("does not count a message for an event written before the approval", () => {
    const log: LiveTabEntry[] = [open, { kind: "message", timestamp: BEFORE }, tasksAnswered];

    expect(findPushedRefetch(log, DECIDED_AT)).toBeNull();
  });

  it("does not count an event written at the approval's own time", () => {
    const at = "2026-11-30T10:00:00.500000+00:00";
    const log: LiveTabEntry[] = [{ kind: "message", timestamp: at }, tasksAnswered];

    expect(findPushedRefetch(log, DECIDED_AT)).toBeNull();
  });

  it("does not count a refetch that follows a reconnect", () => {
    const log: LiveTabEntry[] = [{ kind: "message", timestamp: AFTER }, open, tasksAnswered];

    expect(findPushedRefetch(log, DECIDED_AT)).toBeNull();
  });

  it("waits for the refetch's answer before calling it proven", () => {
    const pending: LiveTabEntry[] = [{ kind: "message", timestamp: AFTER }, { kind: "tasks" }];

    expect(findPushedRefetch(pending, DECIDED_AT)).toBeNull();
  });

  it("reports a failed refetch's status rather than hiding it", () => {
    const log: LiveTabEntry[] = [
      { kind: "message", timestamp: AFTER },
      { kind: "tasks", status: 429 },
    ];

    expect(findPushedRefetch(log, DECIDED_AT)?.status).toBe(429);
  });

  it("skips a message with no timestamp and uses a later one", () => {
    const log: LiveTabEntry[] = [
      { kind: "message" },
      open,
      { kind: "message", timestamp: AFTER },
      tasksAnswered,
    ];

    expect(findPushedRefetch(log, DECIDED_AT)).toEqual({
      messageIndex: 2,
      fetchIndex: 3,
      status: 200,
    });
  });

  it("skips a message the tab never refetched after, before a reconnect, and uses a later pair", () => {
    const log: LiveTabEntry[] = [
      { kind: "message", timestamp: AFTER },
      open,
      tasksAnswered,
      { kind: "message", timestamp: AFTER },
      tasksAnswered,
    ];

    expect(findPushedRefetch(log, DECIDED_AT)).toEqual({
      messageIndex: 3,
      fetchIndex: 4,
      status: 200,
    });
  });
});

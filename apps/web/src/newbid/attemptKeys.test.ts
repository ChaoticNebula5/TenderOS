import { describe, expect, it } from "vitest";
import type { TenderCreateRequest } from "../api/client";
import { attemptKeys } from "./attemptKeys";

// The rule the api holds a key to: the same request, the same key; anything
// changed, a new key. The keys here are counted, so a test can say which.

function counted() {
  let made = 0;
  return attemptKeys(() => {
    made += 1;
    return `key-${made}`;
  });
}

const BODY: TenderCreateRequest = {
  name: "Port operations platform",
  client_name: "Kaveri Port Trust",
  tender_number: null,
  estimated_value: "384000000.00",
  submission_due_at: "2026-12-31T15:00:00+05:30",
};

describe("the key a try carries", () => {
  it("is the same when the same body is tried again", () => {
    const keys = counted();
    const first = keys.keyFor("org-1", BODY);
    expect(keys.keyFor("org-1", BODY)).toBe(first);
    // A new object with the same values is the same body: the api compares
    // the bytes sent, not the object they came from.
    expect(keys.keyFor("org-1", { ...BODY })).toBe(first);
    expect(first).toBe("key-1");
  });

  it.each<[string, Partial<TenderCreateRequest>]>([
    ["the name", { name: "Port operations platform, phase 2" }],
    ["one space in the name", { name: "Port  operations platform" }],
    ["the client", { client_name: "Kaveri Port Authority" }],
    ["the client taken out", { client_name: null }],
    ["the tender number", { tender_number: "KPT/2026/114" }],
    ["the value, by a paisa", { estimated_value: "384000000.01" }],
    ["the value taken out", { estimated_value: null }],
    ["the due time, by a minute", { submission_due_at: "2026-12-31T15:01:00+05:30" }],
    ["the due time taken out", { submission_due_at: "2026-12-31" }],
  ])("is new once %s has changed", (_what, change) => {
    const keys = counted();
    const first = keys.keyFor("org-1", BODY);
    expect(keys.keyFor("org-1", { ...BODY, ...change })).not.toBe(first);
  });

  it("is new for another organisation, with the same body", () => {
    const keys = counted();
    expect(keys.keyFor("org-2", BODY)).not.toBe(keys.keyFor("org-1", BODY));
  });

  // Tried, no answer; changed and tried; changed back and tried. If the first
  // try did reach the api, the third must be answered with its bid.
  it("is the first key again for a body gone back to what it was", () => {
    const keys = counted();
    const first = keys.keyFor("org-1", BODY);
    const changed = keys.keyFor("org-1", { ...BODY, name: "Something else" });
    expect(changed).not.toBe(first);
    expect(keys.keyFor("org-1", BODY)).toBe(first);
    expect(keys.keyFor("org-1", { ...BODY, name: "Something else" })).toBe(changed);
  });

  it("is not shared between two pages", () => {
    const [one, other] = [attemptKeys(), attemptKeys()];
    expect(one.keyFor("org-1", BODY)).not.toBe(other.keyFor("org-1", BODY));
  });

  it("is a UUID when nothing else is asked for", () => {
    expect(attemptKeys().keyFor("org-1", BODY)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clientRefused, nameRefused } from "../bidform/fieldWords";
import { MAX_BID_NAME_LENGTH, clientProblem, nameProblem } from "./bidName";

// The rule for a bid's name and its client's, which the api holds too
// (tests/unit/test_bid_name.py). Every name is made up.

const REPO = join(__dirname, "../../../..");

describe("a bid's name", () => {
  it("has the api's limit", () => {
    const rule = readFileSync(
      join(REPO, "packages/tenderos_backend/src/tenderos_backend/core/bid_name.py"),
      "utf8",
    );
    expect(rule).toMatch(new RegExp(`^MAX_BID_NAME_LENGTH = ${MAX_BID_NAME_LENGTH}$`, "m"));
  });

  it("is 1 to 300 characters, counted as the api counts them", () => {
    expect(nameProblem("")).toBe("missing");
    expect(nameProblem("B")).toBeNull();
    expect(nameProblem("B".repeat(300))).toBeNull();
    expect(nameProblem("B".repeat(301))).toBe("too-long");
    // One code point each, and two of a string's own units.
    expect(nameProblem("🚢".repeat(300))).toBeNull();
    expect(nameProblem("🚢".repeat(301))).toBe("too-long");
  });

  it.each([0x09, 0x0a, 0x07, 0x2028, 0x2029])("holds no control character: %i", (code) => {
    const name = `Port${String.fromCodePoint(code)}operations`;
    expect(nameProblem(name)).toBe("control");
    expect(clientProblem(name)).toBe("control");
  });

  it("is refused in its own words, and the client in the client's", () => {
    expect(nameRefused("Port")).toBeNull();
    expect(nameRefused("")).toBe("Give the bid a name.");
    expect(nameRefused("Port\toperations")).toBe("Take out the tab or line break.");
    expect(nameRefused("B".repeat(352))).toBe(
      "A bid's name can be up to 300 characters. This is 352.",
    );
    expect(clientRefused(null)).toBeNull();
    expect(clientRefused("Kaveri\nPort")).toBe("Take out the tab or line break.");
    expect(clientRefused("K".repeat(301))).toBe(
      "A client's name can be up to 300 characters. This is 301.",
    );
    expect(clientProblem("K".repeat(300))).toBeNull();
    expect(clientProblem("K".repeat(301))).toBe("too-long");
  });

  it("says how long it is as the api counts, so an emoji is one", () => {
    expect(nameRefused("🚢".repeat(301))).toMatch(/This is 301\.$/);
    expect(clientRefused("🚢".repeat(310))).toMatch(/This is 310\.$/);
  });
});

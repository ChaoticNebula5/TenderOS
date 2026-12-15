import { describe, expect, it } from "vitest";

import {
  applyExceptions,
  failOnFindings,
  firstDifference,
  formatFindings,
  stopName,
} from "./findings.js";
import type { Finding, ScreenException } from "./findings.js";

const faint: Finding = {
  check: "axe",
  rule: "color-contrast",
  target: ".note",
  sentence: "Too faint.",
  seenAt: "dark 1440",
};
const exception: ScreenException = {
  state: "open",
  check: "axe",
  rule: "color-contrast",
  target: ".note",
  reason: "A reason.",
  approved: "2026-12-15",
};

describe("applyExceptions", () => {
  it("sets aside the finding an exception names, at every theme and width", () => {
    const findings = [faint, { ...faint, seenAt: "light 380" }];

    expect(applyExceptions(findings, [exception])).toEqual([]);
  });

  it.each([
    ["another check", { check: "width" as const }],
    ["another rule", { rule: "label" }],
    ["an undecided result for the same rule", { rule: "color-contrast (undecided)" }],
    ["another target", { target: ".other" }],
  ])("keeps a finding that differs by %s", (_name, change) => {
    const other = { ...faint, ...change };

    expect(applyExceptions([faint, other], [exception])).toEqual([other]);
  });

  it("reports an exception that matches nothing", () => {
    const left = applyExceptions([], [exception]);

    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ rule: "color-contrast", target: ".note" });
    expect(left[0].sentence).toContain("Remove it from the registry");
  });
});

describe("formatFindings", () => {
  it("gives the rule, the target and the sentence, with the places it was seen on one line", () => {
    const text = formatFindings("Login, refused", [faint, { ...faint, seenAt: "dark 380" }]);

    expect(text).toBe(
      "Login, refused: 1 finding\n  axe color-contrast at .note: Too faint. (dark 1440, dark 380)",
    );
  });

  it("keeps different problems on different lines", () => {
    const wide: Finding = {
      check: "width",
      rule: "page-too-wide",
      target: "html",
      sentence: "Wide.",
    };

    expect(formatFindings("Login, refused", [faint, wide]).split("\n")).toEqual([
      "Login, refused: 2 findings",
      "  axe color-contrast at .note: Too faint. (dark 1440)",
      "  width page-too-wide at html: Wide.",
    ]);
  });
});

describe("failOnFindings", () => {
  const screen = { name: "Login", exceptions: [exception] };

  it("throws the whole list when a finding is left", () => {
    expect(() => failOnFindings({ ...screen, exceptions: [] }, "open", [faint])).toThrow(
      "Login, open: 1 finding\n  axe color-contrast at .note: Too faint. (dark 1440)",
    );
  });

  it("passes when nothing was found, or an exception for this state covers it", () => {
    expect(() => failOnFindings({ ...screen, exceptions: [] }, "open", [])).not.toThrow();
    expect(() => failOnFindings(screen, "open", [faint])).not.toThrow();
  });

  it("ignores an exception for another state", () => {
    expect(() => failOnFindings(screen, "refused", [faint])).toThrow("Login, refused: 1 finding");
    expect(() => failOnFindings(screen, "refused", [])).not.toThrow();
  });
});

describe("stopName", () => {
  it.each([
    ['- button "Log in" [pressed]', 'button "Log in" [pressed]'],
    ['- textbox "Password": not for a report', 'textbox "Password"'],
    ['- textbox "Email"', 'textbox "Email"'],
    ["- textbox: typed", "textbox"],
    ['- link "Bids":\n  - /url: /', 'link "Bids"'],
    ['- button "Say \\"yes\\""', 'button "Say \\"yes\\""'],
    ["- 'button \"Reviewer''s note: open\"'", 'button "Reviewer\'s note: open"'],
    ["- 'textbox \"Note: why\"': typed", 'textbox "Note: why"'],
    ["- text: loose words", "text"],
    ["", "(no role or name)"],
  ])("reads %j as %s", (snapshot, name) => {
    expect(stopName(snapshot)).toBe(name);
  });
});

describe("firstDifference", () => {
  it("is null for the same path", () => {
    expect(firstDifference(["a", "b"], ["a", "b"])).toBeNull();
  });

  it("names the first stop out of order", () => {
    expect(firstDifference(["a", "b", "c"], ["a", "c", "b"])).toBe(
      "Tab stop 2 is c; the registry says b.",
    );
  });

  it("names a stop the page has and the registry does not, and the reverse", () => {
    expect(firstDifference(["a"], ["a", "b"])).toBe(
      "Tab stop 2 is b; the registry says the end of the page.",
    );
    expect(firstDifference(["a", "b"], ["a"])).toBe(
      "Tab stop 2 is the end of the page; the registry says b.",
    );
  });
});

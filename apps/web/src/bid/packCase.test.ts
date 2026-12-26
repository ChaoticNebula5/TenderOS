import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SubmissionPackResponse } from "../api/client";
import { INTERNAL_FILE, PACK_PARTS, packCase, partsOf } from "./packCase";
import { PRICED, SIGN_OFF_ID, UNPRICED, pack } from "./testPack";

// Which case a pack is in. The words are packWords.test.ts's.

const API = join(
  __dirname,
  "../../../..",
  "packages/tenderos_backend/src/tenderos_backend/submission_pack",
);

const read = (one: SubmissionPackResponse | null | undefined, failed = false) => ({
  pack: one,
  failed,
});
const of = (overrides: Partial<SubmissionPackResponse>, signOff: string | null | undefined) =>
  packCase(read(pack(overrides)), signOff);

describe("packCase", () => {
  it("waits for the first answer, and says when there is none", () => {
    expect(packCase(read(undefined), SIGN_OFF_ID)).toEqual({ kind: "waiting" });
    expect(packCase(read(undefined, true), SIGN_OFF_ID)).toEqual({ kind: "unread" });
  });

  it("is none before the first build", () => {
    expect(packCase(read(null), SIGN_OFF_ID)).toEqual({ kind: "none" });
  });

  it("keeps the case it had when it could not be read again", () => {
    expect(packCase(read(null, true), SIGN_OFF_ID)).toEqual({ kind: "none" });
    expect(packCase(read(pack(), true), SIGN_OFF_ID)).toEqual({ kind: "ready", compared: true });
  });

  it("is ready when nothing differs, whether or not the reviews are read", () => {
    for (const signOff of [SIGN_OFF_ID, null, undefined]) {
      expect(of({}, signOff)).toEqual({ kind: "ready", compared: true });
      expect(of({ state: "sign_off_unrecorded" }, signOff)).toEqual({
        kind: "ready",
        compared: false,
      });
    }
  });

  it("is changed when it is up to date with a bid that changed after the sign-off", () => {
    expect(
      of({ state: "changed_since_sign_off", changed_files: ["team.xlsx"] }, SIGN_OFF_ID),
    ).toEqual({ kind: "changed", parts: ["team.xlsx"] });
  });

  describe("out of date", () => {
    it("because the bid changed, only when it was made for the sign-off that counts", () => {
      expect(of({ up_to_date: false }, SIGN_OFF_ID)).toEqual({ kind: "old", why: "bid_changed" });
    });

    it("because it was made for an earlier sign-off", () => {
      expect(of({ up_to_date: false }, "a later sign-off")).toEqual({
        kind: "old",
        why: "earlier_sign_off",
      });
    });

    it.each([true, false])("because it was made before the sign-off (up to date: %s)", (now) => {
      expect(of({ state: "not_signed_off", sign_off: null, up_to_date: now }, SIGN_OFF_ID)).toEqual(
        { kind: "old", why: "before_sign_off" },
      );
    });

    it("for a cause nobody can say when the reviews could not be read", () => {
      expect(of({ up_to_date: false }, null)).toEqual({ kind: "old", why: "unknown" });
    });

    it("waits for the reviews, which say the cause", () => {
      expect(of({ up_to_date: false }, undefined)).toEqual({ kind: "waiting" });
    });

    it("wins over what changed since the sign-off: that pack is not the one to read", () => {
      const both = { state: "changed_since_sign_off", changed_files: ["team.xlsx"] } as const;
      expect(of({ ...both, changed_files: ["team.xlsx"], up_to_date: false }, SIGN_OFF_ID)).toEqual(
        { kind: "old", why: "bid_changed" },
      );
    });
  });
});

describe("the parts of a pack", () => {
  it("are the api's own, in its order", () => {
    const names = readFileSync(join(API, "names.py"), "utf8");
    const basis = readFileSync(join(API, "basis.py"), "utf8");
    const listed = /^PARTS: tuple\[str, \.\.\.\] = \(\r?\n([\s\S]*?)^\)/m.exec(basis);
    expect(listed, "PARTS in basis.py").not.toBeNull();
    const paths = listed![1]
      .split("\n")
      .map((line) => line.trim().replace(/,$/, ""))
      .filter((line) => line !== "")
      .map((name) => {
        if (name === "PRICING_FOLDER") return "pricing/";
        const value = new RegExp(`^${name.replace("names.", "")} = "([^"]+)"`, "m").exec(names);
        expect(value, `${name} in names.py`).not.toBeNull();
        return value![1];
      });
    expect(paths).toHaveLength(6);
    expect(PACK_PARTS.map((part) => part.path)).toEqual(paths);
  });

  it("and its one file that is not for the buyer", () => {
    const names = readFileSync(join(API, "names.py"), "utf8");
    expect(names).toContain(`ABOUT = "${INTERNAL_FILE}"`);
  });

  it("has pricing only when the pack holds it, or it changed", () => {
    const rows = (overrides: Partial<SubmissionPackResponse>) =>
      partsOf(pack(overrides)).map((part) => part.row);
    expect(rows({ entries: PRICED })).toContain("Pricing");
    expect(rows({ entries: UNPRICED })).not.toContain("Pricing");
    // The workbook was taken off after the sign-off.
    expect(rows({ entries: UNPRICED, changed_files: ["pricing/"] })).toContain("Pricing");
  });
});

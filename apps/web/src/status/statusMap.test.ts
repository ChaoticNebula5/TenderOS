import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REMOVED_FROM_ROSTER,
  STATUS_MAP,
  TONE_COLOUR,
  describeApproved,
  describeFinding,
  describeGraphFreshness,
  describeImportBatch,
  describeReopened,
  describeSelected,
  describeStatusKeepingRawWord,
  describeReadiness,
  describeRequirementVerification,
  describeStatus,
  describeTextChanged,
  describeVerified,
} from "./statusMap";
import type { StatusDescriptor, StatusFamily } from "./statusMap";

// DESIGN.md, "Status mapping", lists every word with its colour. The table is
// read from the file, so neither it nor the map can change alone.
describe("DESIGN.md's list of words and colours", () => {
  const COLUMNS = ["amber", "slate", "alarm", "neutral"] as const;
  const AT = "2026-11-19T10:00:00Z";

  const family = (name: StatusFamily) => Object.values(STATUS_MAP[name]);
  const ROWS: Record<string, StatusDescriptor[]> = {
    "Review gate": family("gate"),
    Run: family("run"),
    Task: family("task"),
    Document: family("parse"),
    Finding: [describeFinding(true, "critical"), ...family("severity")],
    Claim: family("grounding"),
    Compliance: family("compliance"),
    "Import item": family("importItem"),
    "Import batch": [...family("importBatch"), describeImportBatch("completed", 1)],
    "Proposal section": family("proposalSection"),
    "Evidence validity": family("validity"),
    "Library item": family("knowledgeItem"),
    Availability: family("availability"),
    "Employee profile": family("profileReview"),
    Readiness: [describeReadiness(true), describeReadiness(false)],
    "Mandatory requirement": [
      describeRequirementVerification(true, AT, true),
      describeRequirementVerification(false, null, true),
      describeRequirementVerification(false, AT, true),
    ],
    "Optional requirement": [
      describeRequirementVerification(true, AT, false),
      describeRequirementVerification(false, null, false),
      describeRequirementVerification(false, AT, false),
    ],
    "Evidence, mandatory requirement": [
      describeVerified(true, true),
      describeVerified(false, true),
    ],
    "Evidence, optional requirement": [
      describeVerified(true, false),
      describeVerified(false, false),
    ],
    "Compliance decision": [
      describeApproved(true),
      describeReopened(),
      describeTextChanged(),
      describeApproved(false),
    ],
    "Chosen person or item": [describeSelected(true), REMOVED_FROM_ROSTER, describeSelected(false)],
    Graph: [describeGraphFreshness(true), describeGraphFreshness(false)],
  };

  // The table's rows, as [name, words under each of the four columns].
  const design = readFileSync(resolve("../../DESIGN.md"), "utf8");
  const table = new Map(
    design
      .split(/\r?\n/)
      .slice(design.split(/\r?\n/).indexOf("| What | Amber | Slate | Alarm | No hue |") + 2)
      .join("\n")
      .split("\n\n")[0]
      .split("\n")
      .map((row) =>
        row
          .split("|")
          .slice(1, -1)
          .map((cell) => cell.trim()),
      )
      .map(([name, ...cells]) => [name, cells.map((cell) => cell.split(", ").filter(Boolean))]),
  );

  it("has the same rows as the map", () => {
    expect([...table.keys()]).toEqual(Object.keys(ROWS));
  });

  it.each(Object.entries(ROWS))("%s", (name, descriptors) => {
    const words = COLUMNS.map((colour) =>
      descriptors.filter(({ tone }) => TONE_COLOUR[tone] === colour).map(({ label }) => label),
    );
    expect((table.get(name) as string[][]).map((cell) => [...cell].sort())).toEqual(
      words.map((cell) => [...cell].sort()),
    );
  });
});

describe("statusMap", () => {
  it("maps gates as DESIGN.md decided: rejected is Failed, changes_requested is Blocked", () => {
    expect(describeStatus("gate", "approved")).toEqual({ tone: "ready", label: "Approved" });
    expect(describeStatus("gate", "rejected")).toEqual({ tone: "failed", label: "Rejected" });
    expect(describeStatus("gate", "changes_requested")).toEqual({
      tone: "blocked",
      label: "Changes requested",
    });
    expect(describeStatus("gate", "pending")).toEqual({
      tone: "blocked",
      label: "Awaiting decision",
    });
  });

  it("labels a completed run and task Done, never Ready", () => {
    expect(describeStatus("run", "completed")).toEqual({ tone: "ready", label: "Done" });
    expect(describeStatus("task", "completed")).toEqual({ tone: "ready", label: "Done" });
  });

  it("reserves the word Ready for the readiness verdict alone", () => {
    for (const family of Object.values(STATUS_MAP)) {
      for (const descriptor of Object.values(family)) {
        expect(descriptor.label).not.toBe("Ready");
      }
    }
    expect(describeReadiness(true)).toEqual({ tone: "ready", label: "Ready" });
    expect(describeReadiness(false)).toEqual({ tone: "failed", label: "Not ready" });
    // Batch 4: every boolean describer, both values, and every finding
    // combination over the severity family.
    for (const flag of [true, false]) {
      expect(describeApproved(flag).label).not.toBe("Ready");
      expect(describeSelected(flag).label).not.toBe("Ready");
      expect(describeVerified(flag, true).label).not.toBe("Ready");
      expect(describeVerified(flag, false).label).not.toBe("Ready");
      for (const severity of Object.keys(STATUS_MAP.severity)) {
        expect(describeFinding(flag, severity).label).not.toBe("Ready");
      }
      // Batch 5: graph freshness. (The proposalSection and validity families
      // are covered by the STATUS_MAP loop above.)
      expect(describeGraphFreshness(flag).label).not.toBe("Ready");
    }
    // Batch 6: the derived batch describer, over every batch status, with
    // and without failed items.
    for (const status of Object.keys(STATUS_MAP.importBatch)) {
      for (const failed of [0, 1]) {
        expect(describeImportBatch(status, failed).label).not.toBe("Ready");
      }
    }
  });

  // Batch 6, decided at plan review. Fake values only.
  it("maps import batches, with Done only when no item failed", () => {
    expect(describeImportBatch("completed", 0)).toEqual({ tone: "ready", label: "Done" });
    expect(describeImportBatch("completed", 1)).toEqual({
      tone: "warning",
      label: "Done with failures",
    });
    // An all-failed batch is "failed" from the backend, not "completed".
    expect(describeImportBatch("failed", 4)).toEqual({ tone: "failed", label: "Failed" });
    expect(describeImportBatch("queued", 0)).toEqual({ tone: "running", label: "Queued" });
    expect(describeImportBatch("processing", 1)).toEqual({ tone: "running", label: "Processing" });
    expect(describeImportBatch("needs_review", 1)).toEqual({
      tone: "blocked",
      label: "Needs review",
    });
    expect(describeImportBatch("some_new_status", 0)).toEqual({
      tone: "neutral",
      label: "some_new_status",
    });
  });

  it("maps knowledge items, availability and profile review as decided at batch 6 plan review", () => {
    expect(describeStatus("knowledgeItem", "active")).toEqual({ tone: "ready", label: "Active" });
    expect(describeStatus("knowledgeItem", "expired")).toEqual({
      tone: "failed",
      label: "Expired",
    });
    expect(describeStatus("knowledgeItem", "unverified")).toEqual({
      tone: "warning",
      label: "Unverified",
    });
    expect(describeStatus("knowledgeItem", "archived")).toEqual({
      tone: "neutral",
      label: "Archived",
    });
    expect(describeStatus("availability", "available")).toEqual({
      tone: "ready",
      label: "Available",
    });
    expect(describeStatus("availability", "partially_available")).toEqual({
      tone: "warning",
      label: "Partly available",
    });
    // Blocked, not Neutral: never milder than partly available.
    expect(describeStatus("availability", "unavailable")).toEqual({
      tone: "blocked",
      label: "Unavailable",
    });
    expect(describeStatus("availability", "unknown")).toEqual({
      tone: "neutral",
      label: "Unknown",
    });
    expect(describeStatus("profileReview", "needs_review")).toEqual({
      tone: "blocked",
      label: "Needs review",
    });
    expect(describeStatus("profileReview", "verified")).toEqual({
      tone: "ready",
      label: "Verified",
    });
    expect(describeStatus("profileReview", "stale")).toEqual({ tone: "neutral", label: "Stale" });
    expect(describeStatus("profileReview", "rejected")).toEqual({
      tone: "failed",
      label: "Rejected",
    });
    expect(describeStatus("profileReview", "archived")).toEqual({
      tone: "neutral",
      label: "Archived",
    });
  });

  it("maps proposal sections and evidence validity as decided at batch 5 plan review", () => {
    expect(describeStatus("proposalSection", "draft")).toEqual({ tone: "neutral", label: "Draft" });
    expect(describeStatus("proposalSection", "review")).toEqual({
      tone: "blocked",
      label: "In review",
    });
    expect(describeStatus("proposalSection", "approved")).toEqual({
      tone: "ready",
      label: "Approved",
    });
    expect(describeStatus("validity", "valid")).toEqual({ tone: "ready", label: "Valid" });
    expect(describeStatus("validity", "invalid")).toEqual({ tone: "failed", label: "Invalid" });
    // Failed, not Warning: the backend treats expired exactly like invalid.
    expect(describeStatus("validity", "expired")).toEqual({ tone: "failed", label: "Expired" });
    expect(describeStatus("validity", "unknown")).toEqual({ tone: "neutral", label: "Unknown" });
    expect(describeGraphFreshness(true)).toEqual({ tone: "ready", label: "Fresh" });
    expect(describeGraphFreshness(false)).toEqual({ tone: "warning", label: "Stale" });
  });

  // The proposal claim tag and the red-team severity cell are read as text by
  // full-flow.spec.ts (:971 "/ unsupported]", :1410 "critical"), so their
  // badges keep the raw word where the label is just that word capitalised.
  it("keeps the raw word only where the label is that word capitalised", () => {
    expect(describeStatusKeepingRawWord("grounding", "grounded")).toEqual({
      tone: "ready",
      label: "grounded",
      keepsRawWord: true,
    });
    expect(describeStatusKeepingRawWord("grounding", "unsupported")).toEqual({
      tone: "failed",
      label: "unsupported",
      keepsRawWord: true,
    });
    expect(describeStatusKeepingRawWord("grounding", "needs_review")).toEqual({
      tone: "blocked",
      label: "Needs review",
      keepsRawWord: false,
    });
    expect(describeStatusKeepingRawWord("grounding", "not_required")).toEqual({
      tone: "neutral",
      label: "Not required",
      keepsRawWord: false,
    });
    for (const severity of ["critical", "major", "minor"]) {
      const d = describeStatusKeepingRawWord("severity", severity);
      expect(d.label).toBe(severity);
      expect(d.keepsRawWord).toBe(true);
    }
    // Not a backend value (only a test fixture uses it): falls back to the raw word.
    expect(describeStatusKeepingRawWord("severity", "high")).toEqual({
      tone: "neutral",
      label: "high",
      keepsRawWord: true,
    });
  });

  it("describes approval and selection: Approved/Selected as Ready-toned, the negatives Neutral", () => {
    expect(describeApproved(true)).toEqual({ tone: "ready", label: "Approved" });
    expect(describeApproved(false)).toEqual({ tone: "neutral", label: "Not approved" });
    expect(describeSelected(true)).toEqual({ tone: "ready", label: "Selected" });
    expect(describeSelected(false)).toEqual({ tone: "neutral", label: "Not selected" });
  });

  it("never shows a raw enum for a known value", () => {
    for (const family of Object.values(STATUS_MAP)) {
      for (const [value, descriptor] of Object.entries(family)) {
        expect(descriptor.label).not.toBe(value);
        expect(descriptor.label).not.toContain("_");
      }
    }
  });

  it("shows a resolved finding as Resolved whatever its severity, an open one by severity", () => {
    expect(describeFinding(true, "critical")).toEqual({ tone: "ready", label: "Resolved" });
    expect(describeFinding(false, "critical")).toEqual({ tone: "failed", label: "Critical" });
    expect(describeFinding(false, "major")).toEqual({ tone: "failed", label: "Major" });
  });

  it("falls back to neutral with the raw value for a value it does not know", () => {
    expect(describeStatus("run", "some_new_status")).toEqual({
      tone: "neutral",
      label: "some_new_status",
    });
  });

  it.each(["constructor", "toString", "__proto__"])(
    "treats the Object.prototype key %s as unknown, not as a map entry",
    (key) => {
      expect(describeStatus("gate", key)).toEqual({ tone: "neutral", label: key });
    },
  );

  it("describes verification: Verified, or Not verified as Warning when mandatory, Neutral when not", () => {
    expect(describeVerified(true, true)).toEqual({ tone: "ready", label: "Verified" });
    expect(describeVerified(true, false)).toEqual({ tone: "ready", label: "Verified" });
    expect(describeVerified(false, true)).toEqual({ tone: "warning", label: "Not verified" });
    expect(describeVerified(false, false)).toEqual({ tone: "neutral", label: "Not verified" });
  });

  it("describes a requirement's verification in three states; an optional one stays neutral (plan item 59, Q5)", () => {
    const at = "2026-11-19T10:00:00Z";
    expect(describeRequirementVerification(true, at, true)).toEqual({
      tone: "ready",
      label: "Verified",
    });
    expect(describeRequirementVerification(false, null, true)).toEqual({
      tone: "warning",
      label: "Not verified yet",
    });
    expect(describeRequirementVerification(false, at, true)).toEqual({
      tone: "failed",
      label: "Verification failed",
    });
    expect(describeRequirementVerification(false, null, false)).toEqual({
      tone: "neutral",
      label: "Not verified yet",
    });
    expect(describeRequirementVerification(false, at, false)).toEqual({
      tone: "neutral",
      label: "Verification failed",
    });
  });

  // UploadAndProcessingStatus renders a parse badge whose DOM text is the
  // backend word ("parsed"), capitalised by CSS, because full-flow.spec.ts
  // :558-566 reads that cell's textContent and compares it to "parsed".
  // That only shows the right words if every parse label IS the capitalised
  // backend word - this test keeps the map and the screen from drifting.
  it("keeps every parse label equal to its backend word, capitalised", () => {
    for (const [value, descriptor] of Object.entries(STATUS_MAP.parse)) {
      expect(descriptor.label).toBe(value.charAt(0).toUpperCase() + value.slice(1));
    }
  });
});

// The one status label map (DESIGN.md, "Status mapping" and "Label map").
// Turns a backend status value into a tone (which colour, and which icon on
// the old screens) and the words an operator reads. No screen shows a raw
// enum (No Raw Enum Rule); they all come through here.
//
// Vocabulary is the backend's (CHECK constraints, cited per family below,
// paths under packages/tenderos_backend/src/tenderos_backend/). Every word and
// its colour is listed in DESIGN.md, "Status mapping", and statusMap.test.ts
// fails if the two differ. A comment here says why, where the choice is not
// plain from the list.
//
// "Ready" is reserved for the readiness verdict (DESIGN.md, "Label map"). No
// family below may use it; statusMap.test.ts enforces that.

export type StatusTone = "ready" | "running" | "warning" | "blocked" | "failed" | "neutral";

// The colour a tone takes. Three of the six share slate.
export const TONE_COLOUR: Readonly<Record<StatusTone, "amber" | "slate" | "alarm" | "neutral">> = {
  ready: "amber",
  running: "slate",
  warning: "slate",
  blocked: "slate",
  failed: "alarm",
  neutral: "neutral",
};

export interface StatusDescriptor {
  tone: StatusTone;
  label: string;
}

export type StatusFamily =
  | "gate"
  | "run"
  | "task"
  | "parse"
  | "severity"
  | "grounding"
  | "compliance"
  | "importItem"
  | "proposalSection"
  | "validity"
  | "importBatch"
  | "knowledgeItem"
  | "availability"
  | "profileReview";

type FamilyMap = Readonly<Record<string, StatusDescriptor>>;

// Gate - db/models/workflow.py:86. Rejected is Failed and Changes requested
// is Blocked (DESIGN.md, "Decisions", 6).
const gate: FamilyMap = {
  approved: { tone: "ready", label: "Approved" },
  rejected: { tone: "failed", label: "Rejected" },
  changes_requested: { tone: "blocked", label: "Changes requested" },
  pending: { tone: "blocked", label: "Awaiting decision" },
};

// Run - db/models/workflow.py:15
const run: FamilyMap = {
  queued: { tone: "running", label: "Queued" },
  running: { tone: "running", label: "Running" },
  waiting_for_human: { tone: "blocked", label: "Waiting for review" },
  completed: { tone: "ready", label: "Done" },
  failed: { tone: "failed", label: "Failed" },
  cancelled: { tone: "neutral", label: "Cancelled" },
  // Plan item 71 (decision 0093) made a reviewer's Request changes a terminal
  // run status. The gate family's own word and tone for the same decision, so
  // the run and the gate that ended it read alike.
  changes_requested: { tone: "blocked", label: "Changes requested" },
};

// Task - db/models/workflow.py:42
const task: FamilyMap = {
  pending: { tone: "running", label: "Queued" },
  running: { tone: "running", label: "Running" },
  completed: { tone: "ready", label: "Done" },
  failed: { tone: "failed", label: "Failed" },
  skipped: { tone: "neutral", label: "Skipped" },
  blocked: { tone: "blocked", label: "Blocked" },
  // Plan item 123a. Not a stored status: the API's `retrying` flag on a failed
  // task whose scheduled retry is waiting (migration 049's retry_due_at).
  // Warning, not Failed: the run carries on.
  retrying: { tone: "warning", label: "Retrying" },
};

// Document parse - db/models/document.py:25. Every label is the backend word
// capitalised: UploadAndProcessingStatus.tsx keeps that word in the page.
const parse: FamilyMap = {
  uploaded: { tone: "running", label: "Uploaded" },
  queued: { tone: "running", label: "Queued" },
  parsing: { tone: "running", label: "Parsing" },
  parsed: { tone: "ready", label: "Parsed" },
  failed: { tone: "failed", label: "Failed" },
};

// Severity - db/models/redteam.py:22, db/models/commercial.py:68,
// agents/schemas/redteam.py:5, agents/schemas/commercial.py:5.
// Applies to OPEN findings only - see describeFinding. Critical and Major
// share a colour; the word tells them apart.
const severity: FamilyMap = {
  critical: { tone: "failed", label: "Critical" },
  major: { tone: "failed", label: "Major" },
  minor: { tone: "neutral", label: "Minor" },
};

// Proposal claim grounding - ck_proposal_claim_grounding_status, db/models/proposal.py
const grounding: FamilyMap = {
  grounded: { tone: "ready", label: "Grounded" },
  unsupported: { tone: "failed", label: "Unsupported" },
  needs_review: { tone: "blocked", label: "Needs review" },
  not_required: { tone: "neutral", label: "Not required" },
};

// Compliance entry - db/models/compliance.py:53-56
const compliance: FamilyMap = {
  fully_compliant: { tone: "ready", label: "Met" },
  partially_compliant: { tone: "warning", label: "Partly met" },
  non_compliant: { tone: "failed", label: "Not met" },
  clarification_required: { tone: "neutral", label: "Clarification needed" },
  // Failed: a requirement with nothing behind it counts against the bid as one
  // that is not met does.
  evidence_unavailable: { tone: "failed", label: "No evidence" },
  not_reviewed: { tone: "neutral", label: "Not reviewed" },
};

// Knowledge import item - db/models/knowledge.py:61. A pending item has the
// task family's word and tone, so "Queued" looks the same everywhere.
const importItem: FamilyMap = {
  pending: { tone: "running", label: "Queued" },
  extracted: { tone: "running", label: "Extracted" },
  needs_review: { tone: "blocked", label: "Needs review" },
  approved: { tone: "ready", label: "Approved" },
  rejected: { tone: "failed", label: "Rejected" },
  failed: { tone: "failed", label: "Failed" },
};

// Proposal section - db/models/proposal.py:23.
const proposalSection: FamilyMap = {
  // A draft is nobody's to act on yet - Neutral
  draft: { tone: "neutral", label: "Draft" },
  // Waiting on a reviewer - Blocked
  review: { tone: "blocked", label: "In review" },
  approved: { tone: "ready", label: "Approved" },
};

// Evidence validity - db/models/compliance.py:22.
const validity: FamilyMap = {
  valid: { tone: "ready", label: "Valid" },
  invalid: { tone: "failed", label: "Invalid" },
  // Failed, not Warning, because the backend treats expired exactly like
  // invalid - only verified AND 'valid' evidence can ground a claim
  // (_prepare_evidence_facts in proposal_service.py) or count as valid
  // evidence for readiness (has_valid in readiness_service.py, a blocker when
  // none is left).
  expired: { tone: "failed", label: "Expired" },
  unknown: { tone: "neutral", label: "Unknown" },
};

// Knowledge import batch - the status the API RETURNS, which is computed
// from the batch's items (domain/services/knowledge_service.py:1211-1240),
// not the stored column (db/models/knowledge.py:34). A completed batch is
// shown through describeImportBatch, which splits off "Done with failures".
const importBatch: FamilyMap = {
  // No items yet - the run family's word for waiting to start
  queued: { tone: "running", label: "Queued" },
  // Some items still pending or extracted
  processing: { tone: "running", label: "Processing" },
  needs_review: { tone: "blocked", label: "Needs review" },
  completed: { tone: "ready", label: "Done" },
  // Every item failed (knowledge_service.py:1225-1226)
  failed: { tone: "failed", label: "Failed" },
};

// Knowledge item - ck_knowledge_item_status, db/models/knowledge.py. Only
// `active` counts as verified evidence (domain/services/compliance_service.py:79).
const knowledgeItem: FamilyMap = {
  active: { tone: "ready", label: "Active" },
  // Failed, as the validity family's expired
  expired: { tone: "failed", label: "Expired" },
  // Warning - usable data that compliance does not count as verified, not a
  // workflow step waiting on a person
  unverified: { tone: "warning", label: "Unverified" },
  archived: { tone: "neutral", label: "Archived" },
};

// Employee availability - ck_employee_availability_status, db/models/knowledge.py.
const availability: FamilyMap = {
  available: { tone: "ready", label: "Available" },
  partially_available: { tone: "warning", label: "Partly available" },
  // Blocked, not Neutral - partly available is Warning, so a Neutral
  // "Unavailable" would read as less severe than it
  unavailable: { tone: "blocked", label: "Unavailable" },
  unknown: { tone: "neutral", label: "Unknown" },
};

// Employee profile review - ck_employee_profile_review_status, db/models/knowledge.py.
// Only needs_review (the profile_review_status default) and verified
// (knowledge_service.py:1156) have a writer today; stale, rejected and archived
// are read (_compute_candidate_talent_signals in talent_service.py,
// db/repositories/knowledge.py:340) but never set.
const profileReview: FamilyMap = {
  needs_review: { tone: "blocked", label: "Needs review" },
  verified: { tone: "ready", label: "Verified" },
  stale: { tone: "neutral", label: "Stale" },
  rejected: { tone: "failed", label: "Rejected" },
  archived: { tone: "neutral", label: "Archived" },
};

export const STATUS_MAP: Readonly<Record<StatusFamily, FamilyMap>> = {
  gate,
  run,
  task,
  parse,
  severity,
  grounding,
  compliance,
  importItem,
  proposalSection,
  validity,
  importBatch,
  knowledgeItem,
  availability,
  profileReview,
};

// A value the backend adds later that this map does not know yet. Neutral
// tone, and the raw value as its label - honest and greppable, rather than a
// made-up word; the No Raw Enum Rule is broken visibly, so the gap gets
// noticed and mapped instead of hidden.
//
// Object.hasOwn, not a bare STATUS_MAP[family][value] lookup: the family
// maps are plain objects, so "constructor" or "toString" would otherwise
// return an inherited Object.prototype function instead of falling back.
export function describeStatus(family: StatusFamily, value: string): StatusDescriptor {
  const familyMap = STATUS_MAP[family];
  return Object.hasOwn(familyMap, value) ? familyMap[value] : { tone: "neutral", label: value };
}

// Readiness verdict - the only place the word "Ready" appears.
export function describeReadiness(ready: boolean): StatusDescriptor {
  return ready ? { tone: "ready", label: "Ready" } : { tone: "failed", label: "Not ready" };
}

// Evidence verification. An unverified link behind a MANDATORY requirement is
// Warning because it is what the requirement review gate counts against
// approval ("Unverified mandatory", the gate summary's
// unverified_mandatory_count, GateDecisionPanel's requirement_review
// summary); an unverified optional one is Neutral. Never "Ready" (reserved).
export function describeVerified(verified: boolean, mandatory: boolean): StatusDescriptor {
  if (verified) return { tone: "ready", label: "Verified" };
  return mandatory
    ? { tone: "warning", label: "Not verified" }
    : { tone: "neutral", label: "Not verified" };
}

// A requirement's verification in its three states (plan item 59, Q5,
// RequirementRegister's Verified column; describeVerified above stays for
// evidence links, which have no check time). The check time tells them
// apart: not checked yet (no time) and verification failed (a time).
// A mandatory requirement not checked yet is Warning, as "Not verified" was;
// one whose check failed is Failed; an optional one is Neutral in both, since
// the gate counts only mandatory ones. Never "Ready" (reserved).
export function describeRequirementVerification(
  verified: boolean,
  checkedAt: string | null,
  mandatory: boolean,
): StatusDescriptor {
  if (verified) return { tone: "ready", label: "Verified" };
  const label = checkedAt === null ? "Not verified yet" : "Verification failed";
  if (!mandatory) return { tone: "neutral", label };
  return checkedAt === null ? { tone: "warning", label } : { tone: "failed", label };
}

// Compliance entry approval (ComplianceMatrix's Approved column). Approved has
// the gate family's own word; not approved is Neutral, not Blocked, so a
// matrix of unreviewed rows does not read as a wall of colour. Never "Ready"
// (reserved).
export function describeApproved(approved: boolean): StatusDescriptor {
  return approved
    ? { tone: "ready", label: "Approved" }
    : { tone: "neutral", label: "Not approved" };
}

// Plan item 121: a reviewer's compliance decision that a changed analysis
// answer reopened. Warning, not Blocked: the reviewer can approve it again
// in one step, but readiness blocks on it until then.
export function describeReopened(): StatusDescriptor {
  return { tone: "warning", label: "Reopened" };
}

// Plan item 127: a compliance decision made before its requirement's words
// changed (an edit, a merge or a split). Warning, as Reopened: approving it
// again is one step, and readiness blocks on it until then.
export function describeTextChanged(): StatusDescriptor {
  return { tone: "warning", label: "Text changed" };
}

// Candidate and knowledge-item selection (TeamWorkspace's and
// KnowledgeSelections' Selected columns). Never "Ready" (reserved).
export function describeSelected(selected: boolean): StatusDescriptor {
  return selected
    ? { tone: "ready", label: "Selected" }
    : { tone: "neutral", label: "Not selected" };
}

// Plan item 86: a candidate whose employee is archived. Failed, the tone of
// the red team's major archived_employee_selected finding for the same
// state; the talent library's own "Archived" status stays Neutral.
export const REMOVED_FROM_ROSTER: StatusDescriptor = {
  tone: "failed",
  label: "Removed from roster",
};

// Red-team and commercial findings. Severity shows only on an open finding; a
// resolved one shows "Resolved", whatever its severity (DESIGN.md, "Status
// mapping"). An open finding is labelled by its severity, never "Open".
export function describeFinding(resolved: boolean, findingSeverity: string): StatusDescriptor {
  return resolved
    ? { tone: "ready", label: "Resolved" }
    : describeStatus("severity", findingSeverity);
}

// For a spec that reads a badge's text exactly (full-flow.spec.ts (step 10, claim trace) reads
// "/ unsupported]", step 14, knowledge selections reads "critical"): when the mapped label is just
// the backend word capitalised, the badge can keep the raw word as its DOM
// text and let CSS draw it capitalised - the operator reads the label, the
// DOM keeps the word (the batch 3 parse-badge technique). keepsRawWord says
// whether that holds; when it does not (needs_review -> "Needs review"),
// the label is the mapped one and nothing is capitalised. An unknown value
// already falls back to its raw word, so it keeps it too.
export function describeStatusKeepingRawWord(
  family: StatusFamily,
  value: string,
): StatusDescriptor & { keepsRawWord: boolean } {
  const descriptor = describeStatus(family, value);
  const keepsRawWord = descriptor.label.toLowerCase() === value.toLowerCase();
  return { ...descriptor, label: keepsRawWord ? value : descriptor.label, keepsRawWord };
}

// Graph projection freshness (GraphExplorer): "Fresh" is shown only when the
// response says fresh (DESIGN.md, "Copy rules"). Never "Ready" (reserved).
export function describeGraphFreshness(fresh: boolean): StatusDescriptor {
  return fresh ? { tone: "ready", label: "Fresh" } : { tone: "warning", label: "Stale" };
}

// Import batch status (TalentImportReview's Batches table). The backend
// calls a batch "completed" once no item is still in progress, even when
// some items failed (knowledge_service.py:1227-1228: only an all-failed
// batch is "failed"). "Done" only when failed_items is 0; otherwise Warning
// "Done with failures", derived from the same response. Every other status
// goes through the family map.
export function describeImportBatch(status: string, failedItems: number): StatusDescriptor {
  if (status === "completed" && failedItems > 0) {
    return { tone: "warning", label: "Done with failures" };
  }
  return describeStatus("importBatch", status);
}

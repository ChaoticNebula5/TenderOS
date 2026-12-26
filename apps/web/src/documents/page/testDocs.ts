import type {
  DocumentResponse,
  PermissionAction,
  RequirementResponse,
  RolePermissionsResponse,
  SourceLocation,
  SubmissionItemResponse,
} from "../../api/client";
import type { Actions } from "../../home/bidState";
import { pageFiles } from "./versions";
import type { PageFile } from "./versions";

// Tests only: a bid's files, the papers its tender asks for and the people who
// work on them, built from a few fields. Every value is made up. A file is the
// tender, parsed and read by a run unless a test says otherwise.

// 12:00 IST on Friday 18 December 2026.
export const NOW = "2026-12-18T06:30:00Z";
export const VIEW = { now: new Date(NOW), viewerZone: "Asia/Kolkata" };

export function doc(filename: string, overrides: Partial<DocumentResponse> = {}): DocumentResponse {
  return {
    id: `id-${filename}`,
    tender_id: "b1",
    organization_id: "org-1",
    side: "tender",
    doc_type: "rfp",
    filename,
    sha256: `hash-${filename}`,
    mime_type: null,
    file_size_bytes: 1200,
    page_count: 12,
    parse_status: "parsed",
    version: 1,
    created_at: "2026-12-14T05:00:00Z",
    sheet_count: null,
    uploaded_by: "u1",
    uploaded_by_name: "Asha Rao",
    kind_set_by: null,
    kind_set_by_name: null,
    kind_set_at: null,
    extraction_state: "read",
    parts_total: 10,
    parts_unread: 0,
    being_read: false,
    failure_code: null,
    failure_message: null,
    is_current: true,
    superseded_at: null,
    supersedes_document_id: null,
    superseded_by_document_id: null,
    ...overrides,
  };
}

// A file of ours: no run takes requirements from it.
export const ours = (filename: string, overrides: Partial<DocumentResponse> = {}) =>
  doc(filename, {
    doc_type: "bidder_document",
    extraction_state: "not_a_requirement_source",
    parts_total: null,
    parts_unread: null,
    ...overrides,
  });

export const failed = (filename: string, overrides: Partial<DocumentResponse> = {}) =>
  doc(filename, {
    parse_status: "failed",
    extraction_state: "not_parsed",
    failure_code: "FILE_PROTECTED",
    page_count: null,
    ...overrides,
  });

// A file and the version that replaced it, both as the api gives them.
export function replacedBy(
  before: DocumentResponse,
  filename: string,
  overrides: Partial<DocumentResponse> = {},
): [DocumentResponse, DocumentResponse] {
  const after = {
    ...before,
    id: `id-${filename}`,
    filename,
    version: before.version + 1,
    created_at: "2026-12-18T04:00:00Z",
    supersedes_document_id: before.id,
    ...overrides,
  };
  return [
    // The count of what is unread covers current files only, so an older
    // version reads "no_text" whatever was read from it.
    {
      ...before,
      is_current: false,
      extraction_state: "no_text",
      superseded_by_document_id: after.id,
    },
    after,
  ];
}

export const filesOf = (...docs: DocumentResponse[]): PageFile[] => pageFiles(docs);

export const location = (overrides: Partial<SourceLocation> = {}): SourceLocation => ({
  chunk_id: "chunk-1",
  document_id: "id-rfp.pdf",
  document_filename: "rfp.pdf",
  document_kind: "rfp",
  page_num: 14,
  page_count: 12,
  sheet_name: null,
  heading_path: [],
  text_withheld: false,
  text_restricted_to: null,
  ...overrides,
});

// Required, and nobody has it yet.
export function item(
  name: string,
  overrides: Partial<SubmissionItemResponse> = {},
): SubmissionItemResponse {
  return {
    // No spaces: a paper's id is part of the id its question is named by.
    id: `item-${name.replaceAll(" ", "-")}`,
    tender_id: "b1",
    name,
    mandatory: true,
    status: "missing",
    source_chunk_id: "chunk-1",
    matched_document_id: null,
    location: location(),
    ...overrides,
  };
}

export const inHand = (name: string, matched: string | null, mandatory = true) =>
  item(name, { status: "present", matched_document_id: matched, mandatory });

export const requirement = (
  code: string,
  from: string[],
  overrides: Partial<RequirementResponse> = {},
) =>
  ({
    id: `req-${code}`,
    display_code: code,
    rejected_at: null,
    citations: from.map((document_id) => location({ document_id })),
    ...overrides,
  }) as RequirementResponse;

// ------------------------------------------------------------ people

// The api's role table, as far as this page reads it (domain/policies/rbac.py).
const MANAGER: PermissionAction[] = [
  "create_bid",
  "upload_client_docs",
  "review_requirements",
  "view_pricing",
];
export const ROLES: RolePermissionsResponse[] = [
  { role: "bid_manager", actions: MANAGER },
  {
    role: "solution_architect",
    actions: ["upload_client_docs", "review_requirements"],
  },
  { role: "talent_reviewer", actions: ["view_personal_details"] },
  { role: "commercial_reviewer", actions: ["upload_client_docs", "view_pricing"] },
  { role: "proposal_writer", actions: ["upload_client_docs", "review_requirements"] },
  { role: "approver", actions: ["view_pricing"] },
  { role: "admin", actions: [...MANAGER, "view_personal_details"] },
];

export const actionsOf = (role: string): PermissionAction[] =>
  ROLES.find((one) => one.role === role)!.actions;
const can = (role: string): Actions => new Set(actionsOf(role));

// The four kinds of person this page knows.
export const STARTS = can("bid_manager");
export const TICKS = can("proposal_writer");
export const ADDS = can("commercial_reviewer");
export const LOOKS = can("talent_reviewer");
export const EVERYTHING = can("admin");

import type { DocumentRestrictedTo, PastProjectFacts, TextRestrictedTo } from "../api/client";

// The words for where a piece of text came from, and for what a role may not
// read or open. Used by the paper figure, the evidence slip, the citation and
// the claim trace, so each says it the same way.

// A place in a document: the fields a requirement's citation, a role's source
// and a piece of evidence all carry (SourceLocation in api/client.ts). A PDF
// has a page, an Excel file a sheet, a Word file its headings.
export interface DocumentPlace {
  document_id: string;
  document_filename: string;
  page_num?: number | null;
  page_count?: number | null;
  sheet_name?: string | null;
  heading_path?: string[] | null;
  no_longer_in_file?: boolean;
  document_superseded?: boolean;
}

// Where in the file: "p. 67 of 240", "sheet Rates", "6 Eligibility › 6.1
// Experience". Null when only the file is known.
export function placeInFile(place: DocumentPlace): string | null {
  if (place.page_num != null) {
    return place.page_count != null
      ? `p. ${place.page_num} of ${place.page_count}`
      : `p. ${place.page_num}`;
  }
  if (place.sheet_name) return `sheet ${place.sheet_name}`;
  if (place.heading_path?.length) return place.heading_path.join(" › ");
  return null;
}

// Whether a browser may show the file in a tab. Only a PDF, and the API has
// the last word (presentDocumentFile); this decides the button's words and
// whether a tab is opened to wait in.
export function isPdf(place: DocumentPlace): boolean {
  return place.page_num != null || /\.pdf$/i.test(place.document_filename);
}

export function openWords(place: DocumentPlace): string {
  if (place.page_num != null) return `Open p. ${place.page_num} in the document`;
  return isPdf(place) ? "Open the document" : "Download the document";
}

// Where the file's name stands beside the button: "Open p. 4". For a screen
// reader the button's own name has the file too (components/ui/Citation.tsx).
export const shortOpenWords = (place: DocumentPlace): string =>
  place.page_num != null ? `Open p. ${place.page_num}` : openWords(place);

// The same, beside a button that opens the version that took its place.
export function openOldWords(place: DocumentPlace): string {
  if (place.page_num != null) return `Open p. ${place.page_num} of the old version`;
  return isPdf(place) ? "Open the old version" : "Download the old version";
}

export const openNewWords = (filename: string): string =>
  /\.pdf$/i.test(filename) ? "Open the new version" : "Download the new version";

// What has become of the source since it was read. Both can be true; the file
// being replaced says more.
export function changedWords(place: DocumentPlace): string | null {
  if (place.document_superseded) return "This file has been replaced by a newer version.";
  if (place.no_longer_in_file) return "This text is no longer in the file.";
  return null;
}

// Text this role may not read. Who can is the API's answer
// (text_restricted_to); no screen works it out.
export const WITHHELD_WORDS: Readonly<Record<TextRestrictedTo, string>> = {
  pricing: "Only pricing roles can read this text.",
  money_papers: "Only roles that open money papers can read this text.",
  personal_details: "Only roles that read personal details can read this text.",
  nobody: "This text cannot be shown.",
};

// The same four for opening the file.
export const REFUSED_WORDS: Readonly<Record<DocumentRestrictedTo, string>> = {
  pricing: "Only pricing roles can open this file.",
  money_papers: "Only roles that open money papers can open this file.",
  personal_details: "Only roles that read personal details can open this file.",
  nobody: "This file cannot be opened.",
};

export const CONTACT_HIDDEN_WORDS = "Contact details hidden.";

// "Kaveri Metro Rail Corporation, 2021 to 2023", from a past project's client
// and dates. A project with no end is still running.
export function projectWords(project: PastProjectFacts): string | null {
  const year = (date: string | null) => date?.slice(0, 4) ?? null;
  const from = year(project.start_date);
  const to = year(project.end_date);
  let years: string | null = null;
  if (from && to) years = from === to ? from : `${from} to ${to}`;
  else if (from) years = `since ${from}`;
  else if (to) years = `until ${to}`;
  return [project.client_name, years].filter(Boolean).join(", ") || null;
}

import { listDocuments } from "../api/client";

// Whether a file whose answer never came is on the bid. The api keeps one
// document per bid for the same bytes (it answers 200 for a second copy, under
// any name), and the bid's list serves each document's SHA-256. So the file's
// own hash, worked out here only when it is needed, says it exactly, whatever
// either was called. The rule DESIGN.md gives every change (Screen patterns):
// when no answer comes, the list read again says whether it was made.
//
// "unknown" when the list cannot be read: nothing is guessed.
export type Settled = "on-the-bid" | "not-there" | "unknown";

async function sha256Of(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function settleUpload(tenderId: string, file: File): Promise<Settled> {
  try {
    const [hash, documents] = await Promise.all([sha256Of(file), listDocuments(tenderId)]);
    return documents.some((document) => document.sha256 === hash) ? "on-the-bid" : "not-there";
  } catch {
    return "unknown";
  }
}

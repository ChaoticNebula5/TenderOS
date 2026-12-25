import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { ApiError, listDocuments, reprocessDocument, uploadDocument } from "../api/client";
import type { DocumentResponse } from "../api/client";
import { PollStoppedNotice } from "../components/PollStoppedNotice";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { Field } from "../components/ui/Field";
import { Notice } from "../components/ui/Notice";
import { StatusBadge } from "../components/ui/StatusBadge";
import { TableScroll } from "../components/ui/TableScroll";
import { useBoundedPoll } from "../hooks/useBoundedPoll";
import { useListReads } from "../hooks/useListReads";
import { describeStatus } from "../status/statusMap";
import { useUploads } from "../uploads/uploadsContext";
import type { UploadFile } from "../uploads/uploadStore";
import { arrivingSoon, isFinished } from "../uploads/uploadWords";
import "./UploadAndProcessingStatus.css";

// The bid's documents (/tenders/:tenderId/documents): the list, the upload
// and Retry for a file that could not be read. Not yet rebuilt, so it keeps
// the old density and its file name until it is.
//
// It starts nothing and decides nothing. Starting a run, cancelling one, the
// run's progress and the spend cap's review moved to the Bid page
// (routes/Bid.tsx), so each lives in one place. This page opens no event
// stream.

// A bid with no files of this tab's: one list, so nothing reads as changed.
const NO_FILES: readonly UploadFile[] = [];

// A document in one of these is still being parsed, so the page keeps reading
// the list (useBoundedPoll) until none is. "parsed" and "failed" are final
// (db/models/document.py's ck_document_parse_status).
const UNFINISHED_PARSE_STATUSES = new Set(["uploaded", "queued", "parsing"]);

export function UploadAndProcessingStatus() {
  const { tenderId } = useParams<{ tenderId: string }>();
  const [documents, setDocuments] = useState<DocumentResponse[]>([]);
  // documents starts as [] - the same value as "this tender has none". The
  // empty state waits for the first response so it never claims "no
  // documents" while the list is still loading. Set from the existing
  // listDocuments call below; no extra fetch.
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  // The file input works before the first documents read has answered, so
  // an upload can land while that read is in flight; its late answer must
  // not remove the uploaded row (useListReads.ts, CI run 39983426118).
  const documentReads = useListReads();
  const tenderIdRef = useRef(tenderId);
  tenderIdRef.current = tenderId;
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!tenderId) return;
    let cancelled = false;
    setDocumentsLoaded(false);
    const startedAt = documentReads.start();
    listDocuments(tenderId)
      .then((result) => {
        if (cancelled) return;
        setDocuments((current) => documentReads.merge(startedAt, result, current));
        setDocumentsLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load documents");
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId, documentReads]);

  // After a change: the server's list, so the screen does not rest on the
  // upload's own answer alone. Dropped if the user has moved to another
  // tender meanwhile; a failure keeps the rows already shown. Also the parse
  // poll's read below, which is `quiet`: a failed poll read shows no error
  // (the rows stay, and the next read tries again).
  async function rereadDocuments(forTenderId: string, quiet = false): Promise<void> {
    const startedAt = documentReads.start();
    try {
      const result = await listDocuments(forTenderId);
      if (tenderIdRef.current !== forTenderId) return;
      setDocuments((current) => documentReads.merge(startedAt, result, current));
    } catch {
      if (!quiet && tenderIdRef.current === forTenderId) setError("Failed to load documents");
    }
  }

  // Parse status updates on its own. No event stream covers documents, so
  // the list is read again, bounded (useBoundedPoll.ts), while any row is
  // still being parsed.
  const parsePoll = useBoundedPoll(
    async () => {
      if (tenderId) await rereadDocuments(tenderId, true);
    },
    documents.some((doc) => UNFINISHED_PARSE_STATUSES.has(doc.parse_status)),
    documents.map((doc) => `${doc.id}:${doc.parse_status}`).join(","),
  );

  // This tab's files to this bid, sent by the shell's upload store (New bid
  // gives it the files, and Home's card and the Bid page send through it
  // too). Files sent from another tab or by another person are not known
  // here (KNOWN_LIMITATIONS.md).
  const uploads = useUploads();
  const tabFiles = uploads?.batches.find((batch) => batch.tenderId === tenderId)?.files ?? NO_FILES;
  // Waiting, being sent, being checked, or being settled after a lost answer.
  const arriving = tabFiles.filter((file) => !isFinished(file));

  // The list is read again as each of those files ends, so a file that has
  // arrived shows without a reload. A file has ended when it is no longer
  // among those arriving: finished, or gone with its batch, which the store
  // drops in the same step as its last file arrives.
  const arrivingIds = arriving.map((file) => file.id).join(",");
  const lastArriving = useRef({ tenderId, ids: "" });
  const rereadRef = useRef(rereadDocuments);
  rereadRef.current = rereadDocuments;
  useEffect(() => {
    const before = lastArriving.current;
    lastArriving.current = { tenderId, ids: arrivingIds };
    // Another bid's files ending are not this bid's.
    if (!tenderId || before.tenderId !== tenderId) return;
    const still = new Set(arrivingIds.split(","));
    const ended = before.ids !== "" && before.ids.split(",").some((id) => !still.has(id));
    if (ended) void rereadRef.current(tenderId, true);
  }, [tenderId, arrivingIds]);

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !tenderId) return;
    setError(null);
    setUploading(true);
    try {
      const uploaded = await uploadDocument(tenderId, file);
      documentReads.changed(uploaded.id);
      setDocuments((prev) => {
        const withoutDuplicate = prev.filter((d) => d.id !== uploaded.id);
        return [...withoutDuplicate, uploaded];
      });
      void rereadDocuments(tenderId);
    } catch (err) {
      setError(err instanceof ApiError ? `Upload failed (${err.status})` : "Upload failed");
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }

  async function handleReprocess(documentId: string) {
    setError(null);
    try {
      const updated = await reprocessDocument(documentId);
      documentReads.changed(documentId);
      setDocuments((prev) => prev.map((d) => (d.id === documentId ? updated : d)));
    } catch (err) {
      setError(err instanceof ApiError ? `Reprocess failed (${err.status})` : "Reprocess failed");
    }
  }

  return (
    <main className="old-density">
      <h1>Documents</h1>

      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}

      <section>
        {/* Still the page's first file input: golden-path.spec.ts (step 3,
            upload) finds it by type, not by this label. */}
        <Field label="Upload a document">
          <input type="file" onChange={handleUpload} disabled={uploading} />
        </Field>
        {/* Not "No documents uploaded yet" while this tab's files are coming. */}
        {documentsLoaded && documents.length === 0 && arriving.length > 0 && (
          <p className="documents__arriving">{arrivingSoon(arriving.length)}</p>
        )}
        {documentsLoaded && documents.length === 0 && arriving.length === 0 && (
          <EmptyState title="No documents uploaded yet">
            Upload the tender&apos;s documents above. A run can start, on the bid&apos;s own page,
            once every document is read.
          </EmptyState>
        )}
        {documents.length > 0 && (
          <TableScroll label="Documents">
            <table>
              <thead>
                <tr>
                  <th>Filename</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr key={doc.id}>
                    <td>{doc.filename}</td>
                    <td>{doc.doc_type}</td>
                    {/* Spec-forced: golden-path.spec.ts (step 3, upload) reads
                        this cell's textContent and requires exactly "parsed".
                        So the badge's DOM text is the backend word and CSS
                        capitalises it (.parse-status); every parse label in
                        statusMap.ts is that capitalised word, which
                        statusMap.test.ts enforces. Third column, as before. */}
                    <td>
                      <span className="parse-status">
                        <StatusBadge
                          tone={describeStatus("parse", doc.parse_status).tone}
                          label={doc.parse_status}
                        />
                      </span>
                    </td>
                    <td>
                      {doc.parse_status === "failed" && (
                        <Button variant="quiet" onClick={() => handleReprocess(doc.id)}>
                          Retry
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
        {parsePoll.stopped && (
          <PollStoppedNotice what="parse progress" onCheckAgain={parsePoll.checkAgain} />
        )}
      </section>
    </main>
  );
}

import { useMemo } from "react";
import type { ReactNode } from "react";
import type { DocumentPlace } from "../sourceWords";
import { useOpenDocument } from "../useOpenDocument";
import "./OpenFile.css";

// Words that open one of the bid's files: its name in a row, "Open the
// corrigendum" under the title, "asked for on p. 14" on the list, "Open version
// 1". A file is fetched with the person's sign-in, so this is a button that
// looks like a link. A PDF opens in a tab, at its page when one is known; any
// other file is saved.
//
// Why a file did not open is said under the words, until the next try.

interface OpenFileProps {
  documentId: string;
  filename: string;
  // The page of a PDF to open at.
  page?: number | null;
  id?: string;
  className?: string;
  // The words alone may not say which file: "asked for on p. 14".
  label?: string;
  children: ReactNode;
}

export function OpenFile({
  documentId,
  filename,
  page = null,
  id,
  className,
  label,
  children,
}: OpenFileProps) {
  // The hook opens the place it is given, so the place keeps its identity.
  const place = useMemo<DocumentPlace>(
    () => ({ document_id: documentId, document_filename: filename, page_num: page }),
    [documentId, filename, page],
  );
  const { opening, problem, open } = useOpenDocument(place);
  return (
    <>
      <button
        type="button"
        id={id}
        className={className ?? "open-file"}
        aria-label={label}
        aria-disabled={opening || undefined}
        onClick={opening ? undefined : open}
      >
        {children}
      </button>
      {problem !== null && (
        <span className="open-file__problem" role="alert">
          {problem}
        </span>
      )}
    </>
  );
}

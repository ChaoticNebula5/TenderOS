import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  documentRestrictedTo,
  fetchDocumentFile,
  openTabForFile,
  presentDocumentFile,
} from "../api/client";
import { isPdf, REFUSED_WORDS } from "./sourceWords";
import type { DocumentPlace } from "./sourceWords";

// Opens the document a citation or an evidence slip points at, and says why
// when it does not open. One of these per citation, called by whatever renders
// it, and its answer is passed on as the component's `opener`.

export interface DocumentOpener {
  opening: boolean;
  // Why the last try failed, as a sentence, until the next one.
  problem: string | null;
  open: () => void;
}

function problemWords(error: unknown): string {
  const restricted = documentRestrictedTo(error);
  if (restricted !== null) return REFUSED_WORDS[restricted];
  if (error instanceof ApiError && error.status === 404) return "This file is no longer here.";
  return "The file could not be opened. Try again.";
}

export function useOpenDocument(place: DocumentPlace | null): DocumentOpener {
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A page that is left, or a row that now shows another document, must not
  // be told about this one.
  const asked = useRef(0);
  const documentId = place?.document_id ?? null;
  useEffect(() => {
    setOpening(false);
    setProblem(null);
    return () => {
      asked.current += 1;
    };
  }, [documentId]);

  const open = useCallback(() => {
    if (place === null) return;
    // Now, inside the press: after the wait a browser may block it.
    const tab = isPdf(place) ? openTabForFile(`Opening ${place.document_filename}...`) : null;
    const mine = (asked.current += 1);
    setOpening(true);
    setProblem(null);
    fetchDocumentFile(place.document_id).then(
      (file) => {
        presentDocumentFile(file, place.page_num ?? undefined, tab);
        if (asked.current === mine) setOpening(false);
      },
      (error: unknown) => {
        tab?.close();
        if (asked.current !== mine) return;
        setOpening(false);
        setProblem(problemWords(error));
      },
    );
  }, [place]);

  return { opening, problem, open };
}

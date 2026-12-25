import { useId, useLayoutEffect, useRef } from "react";
import { Button } from "../components/ui/Button";
import { Pill } from "../components/ui/Pill";
import { UploadBar } from "../uploads/UploadBar";
import { useUploads } from "../uploads/uploadsContext";
import type { Batch, UploadFile } from "../uploads/uploadStore";
import { batchShare, failedPill, lineWords } from "../uploads/uploadWords";
import "./UploadLine.css";

// The files this tab is adding, under the header on every page (DESIGN.md,
// "Upload line"):
//
// - while a bid's files are on their way, one line: "Sending 2 of 3 to Port
//   operations platform · 64%" (or "· checking the file"), cut with an
//   ellipsis when the window is narrow, and a 2px ink bar along its foot for
//   the bid's files together;
// - a file not added stays, with why, "Try again" when sending it again could
//   change the answer, and "Dismiss", until it is sent or dismissed.
//
// A bid whose card is on the page (Home's "Add the tender documents") is left
// to the card: the page does not grow and shrink as its files start and end,
// and a file not added is not shown twice, with two "Try again".
//
// Nothing to say, nothing drawn. The shell's status region says when each file
// starts and ends (uploadStore.ts); this line is never a live region, and the
// bar is a progressbar a screen reader can ask for.
//
// No heading, list or <section>: specs look for those across the whole page
// (AppShell.tsx).

export function UploadLine() {
  const uploads = useUploads();
  if (uploads === null) return null;
  const { retry, dismiss } = uploads;
  const batches = uploads.batches.filter((batch) => !uploads.onCard.has(batch.tenderId));
  const sending = batches.flatMap((batch) => {
    const words = lineWords(batch);
    return words === null ? [] : [{ batch, ...words }];
  });
  const failed = batches.flatMap((batch) =>
    batch.files.flatMap((file) => (file.at.step === "failed" ? [{ batch, file }] : [])),
  );
  if (sending.length === 0 && failed.length === 0) return null;

  return (
    <div className="upload-line" role="region" aria-label="Files you are adding">
      {sending.map(({ batch, words, percent }) => (
        <div key={batch.tenderId} className="upload-line__sending">
          <p className="upload-line__words">
            {words}
            {percent !== null && (
              <>
                {" · "}
                <span className="upload-line__percent">{percent}%</span>
              </>
            )}
          </p>
          <UploadBar share={batchShare(batch)} height={2} label={`Sending to ${batch.bidName}`} />
        </div>
      ))}
      {failed.map(({ batch, file }) => (
        <NotAdded
          key={file.id}
          batch={batch}
          file={file}
          onRetry={() => retry(file.id)}
          onDismiss={() => dismiss(file.id)}
        />
      ))}
    </div>
  );
}

interface NotAddedProps {
  batch: Batch;
  file: UploadFile;
  onRetry: () => void;
  onDismiss: () => void;
}

function NotAdded({ batch, file, onRetry, onDismiss }: NotAddedProps) {
  const words = useId();
  const again = file.at.step === "failed" && file.at.again;

  // Try again and Dismiss go with the line. Focus that was on one of them
  // moves to the page, not to the top of the document (as DecisionLine.tsx).
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const here = line.current;
    return () => {
      if (!here?.contains(document.activeElement)) return;
      setTimeout(() => {
        if (document.activeElement !== document.body) return;
        document.getElementById("content")?.focus({ preventScroll: true });
      });
    };
  }, []);

  return (
    <div ref={line} className="upload-line__failed">
      <p id={words} className="upload-line__what">
        <Pill tone="alarm">{failedPill(file)}</Pill> {file.name} · {batch.bidName}
        {file.at.step === "failed" && <span className="upload-line__why">{file.at.reason}</span>}
      </p>
      <div className="upload-line__actions">
        {again && (
          <Button variant="text" aria-describedby={words} onClick={onRetry}>
            Try again
          </Button>
        )}
        <Button variant="text" aria-describedby={words} onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

import { CheckIcon } from "../components/ui/icons";
import { Button } from "../components/ui/Button";
import { Pill } from "../components/ui/Pill";
import { UploadBar } from "../uploads/UploadBar";
import type { UploadFile } from "../uploads/uploadStore";
import { failedPill, fileStatus, percentOf } from "../uploads/uploadWords";
import "./UploadList.css";

// A bid's files on Home's card, one line each (DESIGN.md, "File lines"):
// the name on the left, cut with an ellipsis when long, and on the right what
// has become of it, in tabular figures and --ink-3:
//
//   Waiting
//   64% of the size     with a 3px ink bar under the line
//   Checking the file   every byte has gone; the api has not answered
//   ✓ Added  /  Already on this bid
//
// A file not added has the "Not added" pill before its name, "Try again" when
// sending it again could change the answer, and why under it in --ink-2.

interface UploadListProps {
  files: readonly UploadFile[];
  onRetry: (id: string) => void;
}

export function UploadList({ files, onRetry }: UploadListProps) {
  return (
    <ul className="upload-list">
      {files.map((file) => (
        <FileLine key={file.id} file={file} onRetry={onRetry} />
      ))}
    </ul>
  );
}

function FileLine({ file, onRetry }: { file: UploadFile; onRetry: (id: string) => void }) {
  const { at } = file;

  if (at.step === "failed") {
    const why = `upload-why-${file.id}`;
    return (
      <li className="upload-list__file upload-list__file--failed">
        <span className="upload-list__name">
          <Pill tone="alarm">{failedPill(file)}</Pill> {file.name}
        </span>
        {at.again && (
          <Button variant="secondary" aria-describedby={why} onClick={() => onRetry(file.id)}>
            Try again
          </Button>
        )}
        <span id={why} className="upload-list__why">
          {at.reason}
        </span>
      </li>
    );
  }

  return (
    <li className="upload-list__file">
      <span className="upload-list__name">{file.name}</span>
      <span className="upload-list__status">
        {at.step === "added" && <CheckIcon />}
        {fileStatus(file)}
      </span>
      {at.step === "sending" && (
        // The bar and the words read the same whole percent.
        <div className="upload-list__bar">
          <UploadBar
            share={percentOf(at.sent, at.total) / 100}
            height={3}
            label={`Sending ${file.name}`}
          />
        </div>
      )}
    </li>
  );
}

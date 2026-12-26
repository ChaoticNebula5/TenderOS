import { Button } from "../../components/ui/Button";
import { Pill } from "../../components/ui/Pill";
import { UploadBar } from "../../uploads/UploadBar";
import type { UploadFile } from "../../uploads/uploadStore";
import { failedPill, fileStatus, formatFileSize, percentOf } from "../../uploads/uploadWords";
import { FileBlock } from "./FileBlock";

// A file of this tab's on its way to the bid, as a row of the list it was given
// to; "under" is a newer version, shown inside the row of the file it is for,
// and one added for a paper, shown in that paper's question. The upload store
// says how far it is; this draws it.
//
// It stays after the file has ended only where something is left to say: it was
// not added, it was on the bid already, or it went to the other list (`ended`).
// Otherwise the file's own row takes its place.

interface UploadRowProps {
  file: UploadFile;
  under?: boolean;
  // What came of it, when that needs saying: "Added, under What is ours".
  ended: string | null;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}

export function UploadRow({ file, under = false, ended, onRetry, onDismiss }: UploadRowProps) {
  const { at } = file;
  const why = `upload-why-${file.id}`;
  const failed = at.step === "failed";
  const Tag = under ? "div" : "li";
  return (
    <Tag
      className={under ? "file-row upload-row upload-row--under" : "file-row upload-row"}
      data-upload-row=""
    >
      {!under && <FileBlock behind={0} look={/\.xlsx$/i.test(file.name) ? "workbook" : "text"} />}
      {/* What it says of itself is short, and its state can take two lines. */}
      <div className="file-row__parts file-row__parts--tall">
        <div className="file-row__what">
          <span className="file-row__name">{file.name}</span>
          <span className="file-row__detail">
            {at.step === "sending" ? "On its way" : formatFileSize(file.size)}
          </span>
        </div>
        <div className="file-row__state">
          {failed ? (
            <Pill tone="alarm">{failedPill(file)}</Pill>
          ) : (
            <span>{ended ?? fileStatus(file)}</span>
          )}
        </div>
      </div>
      {at.step === "sending" && (
        // The bar and the words read the same whole percent.
        <div className="file-row__bar">
          <UploadBar
            share={percentOf(at.sent, at.total) / 100}
            height={3}
            label={`Sending ${file.name}`}
          />
        </div>
      )}
      {failed && (
        <p id={why} className="upload-row__why">
          {at.reason}
        </p>
      )}
      {(failed || ended !== null) && (
        <div className="upload-row__buttons">
          {failed && at.again && (
            <Button aria-describedby={why} onClick={() => onRetry(file.id)}>
              Try again
            </Button>
          )}
          <Button
            variant="text"
            aria-label={`Dismiss ${file.name}`}
            onClick={() => onDismiss(file.id)}
          >
            Dismiss
          </Button>
        </div>
      )}
    </Tag>
  );
}

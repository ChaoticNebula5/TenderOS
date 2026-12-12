import { useEffect, useState } from "react";

import {
  ApiError,
  fetchSubmissionPackFile,
  getSubmissionPack,
  presentDocumentFile,
  requestSubmissionPack,
} from "../api/client";
import type { OperationResponse, SubmissionPackResponse } from "../api/client";
import { formatDate } from "../format/date";
import { useTenderOperation } from "../hooks/useTenderOperation";
import { Button } from "./ui/Button";
import { Notice } from "./ui/Notice";

// PR 61 (item 66's B11), minimal until the screens phase: build the bid's
// submission pack and download it, under the sign-off panel. Shown only when
// GET /submission-pack answers; a 403 (a role other than the bid manager and
// the admin) hides the whole block, since the pack holds the pricing
// workbooks and the résumés. The pack's state is shown in words beside the
// link, and "out of date" when a pack built now would differ.

function stateWords(pack: SubmissionPackResponse): string {
  const words: Record<SubmissionPackResponse["state"], string> = {
    signed_off: "signed off",
    changed_since_sign_off: "changed since the sign-off",
    sign_off_unrecorded: "sign-off not recorded",
    not_signed_off: "not signed off",
  };
  const state = words[pack.state];
  return pack.up_to_date ? state : `${state}, out of date`;
}

export function SubmissionPackPanel({ tenderId }: { tenderId: string | undefined }) {
  const [pack, setPack] = useState<SubmissionPackResponse | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  async function refresh(): Promise<void> {
    if (!tenderId) return;
    try {
      setPack(await getSubmissionPack(tenderId));
      setLoaded(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setHidden(true);
      else setError("Failed to load the submission pack");
    }
  }

  useEffect(() => {
    setPack(null);
    setLoaded(false);
    setHidden(false);
    setError(null);
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenderId]);

  const { busy, start } = useTenderOperation(
    tenderId,
    "submission_pack",
    async (operation: OperationResponse) => {
      if (operation.status === "failed") {
        setError(operation.error_message ?? "Building the submission pack failed");
      }
      await refresh();
    },
  );

  async function handleBuild() {
    if (!tenderId) return;
    setError(null);
    try {
      await start(() => requestSubmissionPack(tenderId));
    } catch (err) {
      setError(err instanceof ApiError ? `Build failed (${err.status})` : "Build failed");
    }
  }

  async function handleDownload() {
    if (!tenderId) return;
    setError(null);
    setDownloading(true);
    try {
      presentDocumentFile(await fetchSubmissionPackFile(tenderId));
    } catch (err) {
      setError(err instanceof ApiError ? `Download failed (${err.status})` : "Download failed");
    } finally {
      setDownloading(false);
    }
  }

  if (hidden || !loaded) return null;
  return (
    <section aria-labelledby="submission-pack-heading">
      <h2 id="submission-pack-heading">Submission pack</h2>
      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}
      {pack === null ? (
        <p>No submission pack has been built for this tender yet.</p>
      ) : (
        <p>
          <Button variant="secondary" onClick={handleDownload} busy={downloading}>
            Download the submission pack
          </Button>{" "}
          <span>
            ({stateWords(pack)}; built {formatDate(pack.built_at)})
          </span>
        </p>
      )}
      <div className="action-row">
        <Button variant="primary" onClick={handleBuild} busy={busy} busyLabel="Building...">
          Build the submission pack
        </Button>
      </div>
    </section>
  );
}

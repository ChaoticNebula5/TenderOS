import { useLayoutEffect } from "react";
import type { BidListItemResponse } from "../api/client";
import { Card } from "../components/ui/Card";
import type { Uploads } from "../uploads/uploadsContext";
import { cardTitle, doneSentence } from "../uploads/uploadWords";
import { DropZone } from "./DropZone";
import { UploadList } from "./UploadList";

// Home's "Add the tender documents" card, for a person who may add them
// (bidState gives the card to no one else). It goes through three states:
//
// - waiting: the title, which bid, and the drop zone;
// - sending: "Adding 3 documents", and a line for each file;
// - done: "2 documents added" (or "No documents added"), what happens next,
//   and the lines. A file not added keeps its "Try again".
//
// The tab's uploads go on in the shell (UploadsProvider.tsx); the card shows
// the bid's batch while it is open, and keeps it while Home shows the card.
// While the card is on the page it alone shows the bid's files, sending or
// not added: the line under the header leaves the bid out. The card goes when
// the bid moves on (Home.tsx says when), and the batch with it, unless a file
// in it was not added: the line under the header then keeps that one.

interface AddDocumentsCardProps {
  bid: BidListItemResponse;
  // "Created 1 Dec".
  when: string;
  // "A bid manager or an admin", for a person who cannot start the run; else null.
  starters: string | null;
  uploads: Uploads;
}

export function AddDocumentsCard({ bid, when, starters, uploads }: AddDocumentsCardProps) {
  const { show, add, retry } = uploads;
  const batch = uploads.batches.find((each) => each.tenderId === bid.id);
  // Before the page is painted, so the line never shows the bid for a moment.
  useLayoutEffect(() => show(bid.id), [show, bid.id]);

  const done = batch === undefined ? null : doneSentence(batch, starters);
  // The box is offered while nothing is on its way and nothing has arrived,
  // so the card does not change shape under the pointer mid-batch.
  const offer = batch === undefined || batch.files.every((file) => file.at.step === "failed");
  const which = [bid.name, bid.client_name, when].filter(Boolean).join(" · ");

  return (
    <Card as="li" className="needs-you__card">
      <div className="needs-you__head">
        <h3 className="needs-you__title">
          {batch === undefined ? "Add the tender documents" : cardTitle(batch)}
        </h3>
        <p className="needs-you__meta">{which}</p>
      </div>
      {done !== null && <p className="needs-you__text">{done}</p>}
      {batch !== undefined && <UploadList files={batch.files} onRetry={retry} />}
      {offer && (
        <DropZone
          bidName={bid.name}
          onFiles={(files) =>
            add({ tenderId: bid.id, bidName: bid.name, organizationId: bid.organization_id }, files)
          }
        />
      )}
    </Card>
  );
}

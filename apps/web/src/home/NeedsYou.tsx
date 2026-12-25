import { Link } from "react-router-dom";
import type { BidListItemResponse } from "../api/client";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Card } from "../components/ui/Card";
import { Tally } from "../components/ui/Tally";
import { formatDate, formatDayOf } from "../format/date";
import { gateScreenPath } from "../gates/gateScreens";
import { useUploads } from "../uploads/uploadsContext";
import { AddDocumentsCard } from "./AddDocumentsCard";
import type { BidState, CardKind } from "./bidState";
import {
  complianceTally,
  reviewButton,
  reviewSentence,
  reviewTitle,
  whoCanDecide,
} from "./homeWords";
import "./NeedsYou.css";

// What waits for this person, one card each (DESIGN.md, Card: each is acted
// on as a whole, by its one button). Only bids whose state has a card come
// here, so every button is one the person can use. The section's heading is
// for a screen reader: the page's title already says how many there are.

export interface NeedsYouItem {
  bid: BidListItemResponse;
  state: BidState & { card: CardKind };
}

interface NeedsYouProps {
  items: readonly NeedsYouItem[];
  myId: string | null;
  // "A bid manager or an admin", for a person who cannot start a run. Null
  // when the role table is not to hand, and the sentence is left out.
  starters: string | null;
  canStartRuns: boolean;
}

export function NeedsYou({ items, myId, starters, canStartRuns }: NeedsYouProps) {
  return (
    <section className="needs-you" aria-labelledby="needs-you">
      <h2 id="needs-you" className="visually-hidden">
        Needs you
      </h2>
      <ul className="needs-you__cards">
        {items.map((item) => (
          <NeedsYouCard
            key={`${item.bid.id}-${item.state.card}`}
            item={item}
            myId={myId}
            starters={canStartRuns ? null : starters}
          />
        ))}
      </ul>
    </section>
  );
}

interface CardWords {
  when: string;
  title: string;
  text: string;
  // None on "Add the tender documents" outside the shell, where there is no
  // drop zone to offer (AddDocumentsCard.tsx is the card inside it).
  action?: { words: string; to: string };
  who?: string;
}

function wordsOf(
  { bid, state }: NeedsYouItem,
  myId: string | null,
  starters: string | null,
): CardWords {
  const bidPage = `/tenders/${bid.id}`;
  const created = `Created ${formatDayOf(bid.created_at)}`;
  switch (state.card) {
    case "review": {
      const gate = bid.open_gate!;
      return {
        when: `Waiting since ${formatDate(gate.requested_at)}`,
        title: reviewTitle(gate.gate_type),
        text: reviewSentence(gate),
        action: { words: reviewButton(gate), to: gateScreenPath(bid.id, gate.gate_type) },
        who: whoCanDecide(gate, myId),
      };
    }
    case "add_documents":
      return {
        when: created,
        title: "Add the tender documents",
        text:
          "Add the RFP, its annexures and any corrigenda. TenderOS takes the text out of " +
          "each file as it arrives. It reads the requirements once the run starts, after " +
          "every file is in." +
          (starters === null ? "" : ` ${starters} starts the run.`),
      };
    case "fix_file": {
      const { failed, total } = bid.documents;
      const which =
        total === 1
          ? "The file on this bid"
          : failed === total
            ? `All ${total} files on this bid`
            : `${failed} of the ${total} files on this bid`;
      return {
        when: created,
        title: failed === 1 ? "A file could not be read" : "Files could not be read",
        text: `${which} could not be read, so the run cannot start yet. The bid's page says which, and what to do about it.`,
        action: { words: "Open the bid", to: bidPage },
      };
    }
    case "start_run":
      return {
        when: created,
        title: "Start the run",
        text:
          "Every file is in, with its text taken out. Start the run on the bid's page, and " +
          "TenderOS reads the requirements.",
        action: { words: "Open the bid", to: bidPage },
      };
  }
}

function NeedsYouCard({
  item,
  myId,
  starters,
}: {
  item: NeedsYouItem;
  myId: string | null;
  starters: string | null;
}) {
  const { bid } = item;
  const uploads = useUploads();
  const words = wordsOf(item, myId, starters);
  if (item.state.card === "add_documents" && uploads !== null) {
    return <AddDocumentsCard bid={bid} when={words.when} starters={starters} uploads={uploads} />;
  }
  const tally = item.state.card === "review" ? complianceTally(bid.open_gate!) : null;
  // The title first, then one line of which bid it is and since when: nothing
  // sits above a heading (DESIGN.md, Not the template).
  const which = [bid.name, bid.client_name, words.when].filter(Boolean).join(" · ");
  return (
    <Card as="li" className="needs-you__card">
      <div className="needs-you__head">
        <h3 className="needs-you__title">{words.title}</h3>
        <p className="needs-you__meta">{which}</p>
      </div>
      <p className="needs-you__text">{words.text}</p>
      {tally !== null && tally.length > 0 && <Tally parts={tally} />}
      {words.action !== undefined && (
        <div className="needs-you__act">
          <Link to={words.action.to} className={buttonClassName("primary")}>
            {words.action.words}
          </Link>
          {words.who && <span className="needs-you__who">{words.who}</span>}
        </div>
      )}
    </Card>
  );
}

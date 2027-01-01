import { Button } from "../components/ui/Button";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { DropZone } from "../home/DropZone";
import { UploadList } from "../home/UploadList";
import {
  CHECK_AGAIN,
  PART_FAILED,
  SPEND_TITLE,
  fileLines,
  recordWords,
  spendRows,
  standingRows,
  uploadsTitle,
} from "./bidWords";
import type { Panel, Row, WordFacts } from "./bidWords";
import { AGAINST_TITLE, againstWords } from "./packWords";
import { StartWithThisOne } from "./StartWithThisOne";
import { liveSummary } from "./trail";
import { Whole } from "./Whole";

// What the large line rests on, beside it: one panel, in the form bidWords.ts
// chose for the moment. One place decides which form shows, so two can never
// show at once:
//
//   drop        where the tender documents are dropped
//   uploads     this tab's files on their way
//   files       the bid's files, one line each
//   spend       what the run has spent against its cap
//   standing    one row for each review so far
//   record      the sign-off's record, or a reviewer's note, on paper
//   against     each part of the pack against what was signed off
//   start_with  the item to look at first in a review that is this person's
//
// A panel whose read failed says so in its own place and offers "Check
// again"; the rest of the page still shows.

interface BidPanelProps {
  panel: Panel;
  facts: WordFacts;
  docsFailed: boolean;
  gatesFailed: boolean;
  onFiles: (files: File[]) => void;
  onRetry: (id: string) => void;
  onCheckAgain: () => void;
  // The panel redrew by itself, without the page: a button that had focus may
  // have gone with it.
  onRedrawn: () => void;
}

export function BidPanel(props: BidPanelProps) {
  const body = <PanelBody {...props} />;
  return props.panel.kind === "none" ? null : <div className="bid-panel">{body}</div>;
}

function PanelBody({
  panel,
  facts,
  docsFailed,
  gatesFailed,
  onFiles,
  onRetry,
  onCheckAgain,
  onRedrawn,
}: BidPanelProps) {
  const { bid, docs, gates, batch } = facts;
  const failed = (
    <p className="bid-panel__note">
      {PART_FAILED}{" "}
      <Button variant="text" onClick={onCheckAgain}>
        {CHECK_AGAIN}
      </Button>
    </p>
  );
  const waiting = (
    <div aria-busy="true">
      <SkeletonLines lines={3} />
    </div>
  );

  switch (panel.kind) {
    case "none":
      return null;

    case "drop":
      return <DropZone bidName={bid.name} onFiles={onFiles} beside="Or drop them here" />;

    case "uploads":
      if (batch === null) return null;
      return (
        <>
          <h3>{uploadsTitle(batch)}</h3>
          <UploadList files={batch.files} onRetry={onRetry} />
        </>
      );

    case "files": {
      const lines = docs === null ? null : fileLines(docs, panel.reading);
      return (
        <>
          <h3>{panel.title}</h3>
          {lines === null ? (
            docsFailed ? (
              failed
            ) : (
              waiting
            )
          ) : lines.length === 0 ? (
            <p className="bid-panel__note">Nothing yet.</p>
          ) : (
            <ul className="bid-panel__files">
              {lines.map((line) => (
                <li key={line.id} className="bid-panel__file">
                  <span className="bid-panel__file-name">{line.name}</span>
                  <span
                    className={
                      line.tone === "quiet"
                        ? "bid-panel__file-status"
                        : `bid-panel__file-status bid-panel__file-status--${line.tone}`
                    }
                  >
                    {line.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      );
    }

    case "spend": {
      const spend = spendRows(facts);
      if (spend === null) return null;
      return (
        <>
          <h3>{SPEND_TITLE}</h3>
          <Rows rows={spend.rows} />
          <p className="bid-panel__note">{spend.note}</p>
        </>
      );
    }

    case "standing": {
      const rows = gates === null ? null : standingRows(facts);
      return (
        <>
          <h3>{panel.title}</h3>
          {rows === null ? (
            gatesFailed ? (
              failed
            ) : (
              waiting
            )
          ) : rows.length === 0 ? (
            <p className="bid-panel__note">No review has opened yet.</p>
          ) : (
            <Rows rows={rows} />
          )}
        </>
      );
    }

    case "record": {
      const record = recordWords(facts);
      if (record === null) return null;
      return (
        <div className="paper bid-record">
          <p className="bid-record__title">{record.title}</p>
          {record.quote !== null && (
            <p className="bid-record__quote">
              {"\u201c"}
              {record.quote}
              {"\u201d"}
            </p>
          )}
          {record.withheld !== null && <p className="bid-record__more">{record.withheld}</p>}
          {record.more !== null && <p className="bid-record__more">{record.more}</p>}
          {(record.name !== null || record.by !== null) && (
            <p className="bid-record__who">
              {record.name !== null && <b>{record.name}</b>}
              {record.by !== null && <span className="bid-record__by">{record.by}</span>}
            </p>
          )}
        </div>
      );
    }

    case "against": {
      const pack = facts.pack.pack ?? null;
      if (pack === null) return null;
      const { rows, note } = againstWords(pack);
      return (
        <>
          <h3>{AGAINST_TITLE}</h3>
          <dl className="bid-panel__rows">
            {rows.map((row) => (
              <div
                key={row.label}
                className={`bid-panel__row${row.changed ? " bid-panel__row--changed" : ""}`}
              >
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          {note !== null && <p className="bid-panel__note">{note}</p>}
        </>
      );
    }

    case "start_with": {
      // Not before the reviews are read: the panel reads again when the
      // review's counts move, and the counts it would start from (the bid's
      // own, from when the review opened) may not be the live ones. Starting
      // early would make every one of its reads twice on opening.
      if (gates === null && !gatesFailed) return waiting;
      // The review's counts as they are now: the panel reads again when they
      // move, and not on a round that changes nothing. If the reviews could
      // not be read, the bid's own counts stand in.
      const type = panel.gateType;
      const counts =
        type === "final_readiness"
          ? ""
          : JSON.stringify(liveSummary(type, gates ?? [], bid.open_gate));
      return (
        <StartWithThisOne
          key={bid.open_gate?.gate_id ?? type}
          bidId={bid.id}
          gateType={type}
          gates={gates}
          open={bid.open_gate}
          counts={counts}
          signOff={facts.signOff}
          roles={facts.roles}
          onRedrawn={onRedrawn}
        />
      );
    }
  }
}

function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <dl className="bid-panel__rows">
      {rows.map((row) => (
        <div key={row.label} className="bid-panel__row">
          <dt>
            <Whole words={row.label} />
          </dt>
          <dd>
            <Whole words={row.value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

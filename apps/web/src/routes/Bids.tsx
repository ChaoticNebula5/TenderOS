import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { BidListState } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Chips } from "../components/ui/Chips";
import type { Chip } from "../components/ui/Chips";
import { EmptyState } from "../components/ui/EmptyState";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { BidRows, FirstReadFailed, ListNotices } from "../home/BidListParts";
import { latestDeadlineFirst } from "../home/bidOrder";
import { bidState } from "../home/bidState";
import type { Actions } from "../home/bidState";
import { bidsLine } from "../home/homeWords";
import { useBidList } from "../home/useBidList";
import { usePageTitle } from "../shell/usePageTitle";
import "./Bids.css";

// Every bid of the organisation, open, closed or all, in Home's rows. The
// chip is in the address (/bids?state=closed), so a reload and the way back
// from a bid keep it; Open is the default and has no parameter.

const CHIPS: readonly Chip<BidListState>[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const EMPTY: Record<BidListState, { title: string; text: string }> = {
  open: {
    title: "No open bids",
    text: "Open bids show here, with their deadline and whose move it is.",
  },
  closed: {
    title: "No closed bids",
    text: "A bid shows here once it is submitted, won, lost or withdrawn.",
  },
  all: { title: "No bids yet", text: "Bids show here, with their deadline and whose move it is." },
};

function chipOf(value: string | null): BidListState {
  return value === "closed" || value === "all" ? value : "open";
}

export function Bids() {
  const { meResponse, organizationId } = useAuth();
  usePageTitle("Bids");
  const [params, setParams] = useSearchParams();
  const chip = chipOf(params.get("state"));
  const here = meResponse?.memberships.find((m) => m.organization_id === organizationId);
  const actions: Actions = useMemo(() => new Set(here?.actions ?? []), [here?.actions]);
  const list = useBidList(here?.organization_id ?? null, chip);
  // Closed reads latest deadline first; Open and All keep the server's order.
  const bids = useMemo(
    () => (list.bids !== null && chip === "closed" ? latestDeadlineFirst(list.bids) : list.bids),
    [list.bids, chip],
  );
  const states = useMemo(() => (bids ?? []).map((bid) => bidState(bid, actions)), [bids, actions]);

  // Signing out: RequireAuth is about to leave for the login page.
  if (!meResponse) return null;

  function choose(next: BidListState) {
    setParams(next === "open" ? {} : { state: next }, { replace: true });
  }

  return (
    <main className="bids">
      <div className="bids__head">
        <div className="bids__title">
          <h1>Bids</h1>
          {bids !== null && bids.length > 0 && (
            <p className="bids__count">{bidsLine(bids.length, chip)}</p>
          )}
        </div>
        {actions.has("create_bid") && (
          <Link to="/tenders/new" className={buttonClassName("primary")}>
            New bid
          </Link>
        )}
      </div>
      {here ? (
        <>
          <Chips label="Which bids" chips={CHIPS} value={chip} onChange={choose} />
          {bids === null ? (
            list.failed !== null ? (
              <FirstReadFailed page="Bids" list={list} />
            ) : (
              <div aria-busy="true">
                <SkeletonLines lines={4} />
              </div>
            )
          ) : (
            <>
              <ListNotices page="Bids" list={list} />
              {bids.length === 0 ? (
                <EmptyState title={EMPTY[chip].title}>{EMPTY[chip].text}</EmptyState>
              ) : (
                <BidRows bids={bids} states={states} myId={meResponse.user.id} />
              )}
            </>
          )}
        </>
      ) : (
        <p className="bids__count">You are not in an organisation, so there are no bids to show.</p>
      )}
    </main>
  );
}

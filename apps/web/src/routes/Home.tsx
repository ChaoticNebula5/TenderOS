import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { listRolePermissions } from "../api/client";
import type { MeMembership, MeResponse, RolePermissionsResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { buttonClassName } from "../components/ui/buttonClassName";
import { EmptyState } from "../components/ui/EmptyState";
import { Pill } from "../components/ui/Pill";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { firstName } from "../format/firstName";
import { BidRows, FirstReadFailed, ListNotices } from "../home/BidListParts";
import { bidState } from "../home/bidState";
import type { Actions, BidState, CardKind } from "../home/bidState";
import { FirstTime } from "../home/FirstTime";
import { homeTitle, newCardWords, newsLines, openLine, whoStartsRuns } from "../home/homeWords";
import { NeedsYou } from "../home/NeedsYou";
import type { NeedsYouItem } from "../home/NeedsYou";
import { useBidList } from "../home/useBidList";
import { useAnnounce } from "../shell/announce";
import { useUploads } from "../uploads/uploadsContext";
import type { Batch } from "../uploads/uploadStore";
import { isFinished } from "../uploads/uploadWords";
import { usePageTitle } from "../shell/usePageTitle";
import "./Home.css";

// Home: what needs this person today, then the organisation's open bids,
// closest deadline first. First time instead while the organisation has no bid
// at all. Every card and every row is worked out by bidState, so Home and Bids
// cannot disagree about a bid.

export function Home() {
  const { meResponse, organizationId } = useAuth();
  usePageTitle("Home");
  // Signing out: RequireAuth is about to leave for the login page.
  if (!meResponse) return null;
  const here = meResponse.memberships.find((m) => m.organization_id === organizationId);
  if (!here) return <InNoOrganisation />;
  // A new organisation starts afresh: nothing seen, nothing announced.
  return <HomeIn key={here.organization_id} me={meResponse} here={here} />;
}

function HomeIn({ me, here }: { me: MeResponse; here: MeMembership }) {
  const actions: Actions = useMemo(() => new Set(here.actions), [here.actions]);
  const list = useBidList(here.organization_id, "open", { askFirstTime: true });
  const { bids, checkAgain } = list;
  const states = useMemo(() => (bids ?? []).map((bid) => bidState(bid, actions)), [bids, actions]);
  const batches = useUploads()?.batches;
  const items = useMemo(
    () =>
      (bids ?? []).flatMap((bid, i): NeedsYouItem[] => {
        const state = states[i];
        const card = cardWithUploads(
          state,
          batches?.find((batch) => batch.tenderId === bid.id),
        );
        return card === null ? [] : [{ bid, state: { ...state, card } }];
      }),
    [bids, states, batches],
  );

  // A file arrived on one of this organisation's bids: read the list now, so
  // the bid shows its documents and the poll follows them being read.
  const arrived = (batches ?? [])
    .filter((batch) => batch.organizationId === here.organization_id)
    .flatMap((batch) => batch.files)
    .filter((file) => file.at.step === "added").length;
  useEffect(() => {
    if (arrived > 0) checkAgain();
  }, [arrived, checkAgain]);

  // Who starts a run, for a person who cannot: only read when a sentence on
  // the page needs it.
  const canStartRuns = actions.has("create_bid");
  const needsStarters =
    !canStartRuns &&
    (states.some((state) => state.holder === "failed") ||
      items.some((item) => item.state.card === "add_documents"));
  const starters = useStarters(needsStarters);

  useAnnounceNewCards(bids === null ? null : items);

  if (bids === null) {
    if (list.failed !== null) {
      return (
        <main className="home">
          <FirstReadFailed page="Home" list={list} />
        </main>
      );
    }
    return (
      <main className="home" aria-busy="true">
        <SkeletonLines lines={4} />
      </main>
    );
  }

  const name = firstName(me.user.display_name);
  if (list.firstTime) {
    return (
      <FirstTime
        organizationId={here.organization_id}
        organizationName={here.organization_name}
        name={name}
        actions={actions}
      />
    );
  }

  const title = homeTitle(items.length, name);
  const news = newsLines(bids, states, actions, starters);
  return (
    <main className="home">
      <div className="home__head">
        {/* The space is for whatever reads the title as one line of text. */}
        <h1 className="home__title">
          {title.greeting} <br />
          {title.marked !== null && <mark className="home__marked">{title.marked}</mark>}
          {title.rest}
        </h1>
        {news.length > 0 && (
          <ul className="home__news">
            {news.map((line) => (
              <li key={line.id} className="home__news-line">
                <Pill tone={line.tone}>{line.pill}</Pill> <span>{line.words}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ListNotices page="Home" list={list} />
      {items.length > 0 && (
        <NeedsYou items={items} myId={me.user.id} starters={starters} canStartRuns={canStartRuns} />
      )}
      <section className="home__bids" aria-labelledby="home-bids">
        <div className="home__bids-head">
          <div className="home__bids-title">
            <h2 id="home-bids">Your bids</h2>
            {bids.length > 0 && <p className="home__count">{openLine(bids.length)}</p>}
          </div>
          {canStartRuns && (
            <Link to="/tenders/new" className={buttonClassName("secondary")}>
              New bid
            </Link>
          )}
        </div>
        {bids.length === 0 ? (
          <EmptyState
            title="No open bids"
            action={
              <Link to="/bids?state=all" className={buttonClassName("secondary")}>
                See every bid
              </Link>
            }
          >
            Every bid in this organisation is closed. Each one is on the Bids page.
          </EmptyState>
        ) : (
          <BidRows bids={bids} states={states} myId={me.user.id} />
        )}
      </section>
    </main>
  );
}

// Home's card for a bid, with the tab's uploads (uploads/UploadsProvider.tsx).
// Once a file arrives, the list read next says the bid is preparing, and
// bidState gives it no card; the documents card stays while the bid's files
// are on their way, and after, until the bid moves on from no documents or
// documents being read. Then the bid's own card (Start the run, A file could
// not be read) takes its place.
function cardWithUploads(state: BidState, batch: Batch | undefined): CardKind | null {
  if (batch === undefined) return state.card;
  if (!batch.files.every(isFinished)) return "add_documents";
  return state.holder === "no_documents" || state.holder === "preparing"
    ? "add_documents"
    : state.card;
}

// "A bid manager or an admin", from the served role table, read once when
// first needed. Null until then, and if the read fails: the sentence that
// needs it is left out.
function useStarters(needed: boolean): string | null {
  const [roles, setRoles] = useState<readonly RolePermissionsResponse[] | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!needed || asked.current) return;
    asked.current = true;
    listRolePermissions()
      .then(setRoles)
      .catch(() => undefined);
  }, [needed]);
  return whoStartsRuns(roles);
}

// The status region says when a card appears while the page is open: not the
// cards there when it opened, and each one once.
function useAnnounceNewCards(items: readonly NeedsYouItem[] | null) {
  const announce = useAnnounce();
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (items === null) return;
    const keys = items.map((item) => `${item.bid.id}-${item.state.card}`);
    if (seen.current === null) {
      seen.current = new Set(keys);
      return;
    }
    const known = seen.current;
    const words = items
      .filter((_, i) => !known.has(keys[i]))
      .map((item) => newCardWords(item.bid, item.state));
    keys.forEach((key) => known.add(key));
    if (words.length > 0) announce(words.join(" "));
  }, [items, announce]);
}

function InNoOrganisation() {
  return (
    <main className="home">
      <div className="home__head">
        <h1>You are not in an organisation</h1>
        <p className="home__lead">
          Ask an admin of one to add you, with the email you signed up with.
        </p>
      </div>
      <Link to="/organisation" className={buttonClassName("secondary")}>
        Open Organisation
      </Link>
    </main>
  );
}

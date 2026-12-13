import { useEffect, useRef, useState } from "react";
import { ApiError, traceProposalClaim } from "../api/client";
import type {
  ClaimEvidenceTraceResponse,
  ClaimPersonReason,
  ProposalClaimTraceResponse,
  TextRestrictedTo,
} from "../api/client";
import { humanize } from "../format/humanize";
import { describeStatus, describeVerified } from "../status/statusMap";
import { Button } from "./ui/Button";
import { StatusIcon } from "./ui/icons";
import { Notice } from "./ui/Notice";
import { StatusBadge } from "./ui/StatusBadge";
import "./TraceabilityDrawer.css";

// Screen 16 (Part J). Rendered inline by whichever screen has a claim_id
// to open (screen 13, currently; screen 9's compliance matrix gets its
// own compliance-trace path in §7 step 10, once view_compliance_trace
// lands - not this component, since ComplianceTraceResponse has no
// currently_in_scope_evidence equivalent, see KNOWN_LIMITATIONS.md's
// [B13] compliance-trace entry). Not a route of its own - claimId is the
// only thing the caller needs to know.
//
// This is the first UI in the project able to show a human, for one
// specific claim, whether supporting evidence existed and simply wasn't
// cited - see proposal_service.py's ProposalClaimTrace docstring for the
// mechanism (currently_in_scope_evidence re-runs the drafting node's own
// scoping logic at view time and excludes anything already in `evidence`,
// so the two groups below never overlap).
//
// Restyle batch 5 (DESIGN.md "Traceability drawer"): a modal side panel -
// right edge on wide screens, full screen at phone width - with a scrim.
// Focus moves to Close on open, Tab and Shift+Tab stay inside, Escape or a
// click on the scrim closes, and focus returns to `returnFocusTo` (the "Inspect trace" button
// that opened it). Modal is safe for the E2E: after opening, every locator
// in full-flow.spec.ts (step 10, claim trace) is scoped to this <aside>, and the next
// action on that page is a navigation (step 11, red team) - nothing outside it is
// touched while it is open.
//
// E2E contract: the only <aside> on the page (step 10, claim trace); the "Claim trace"
// heading renders only once the trace has loaded (step 10, claim trace waits for it, then
// :985-987 read the in-scope result immediately - a heading shown during
// loading would let that read run before the result exists); the in-scope
// warning stays role="alert" containing "not cited" (step 10, claim trace); the empty
// sentence stays verbatim (step 10, claim trace).
interface TraceabilityDrawerProps {
  claimId: string;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function TraceabilityDrawer({ claimId, onClose, returnFocusTo }: TraceabilityDrawerProps) {
  const [trace, setTrace] = useState<ProposalClaimTraceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  // The latest onClose, read by the document listener below, so a parent
  // re-render with a new callback never leaves the listener calling a
  // stale one.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let cancelled = false;
    setTrace(null);
    setError(null);
    traceProposalClaim(claimId)
      .then((result) => {
        if (!cancelled) setTrace(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? `Trace failed (${err.status})` : "Trace failed");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [claimId]);

  // Focus in on open; back to the opener on close. The opener is captured
  // once, at open, so a later re-render cannot redirect it.
  useEffect(() => {
    const opener = returnFocusTo ?? (document.activeElement as HTMLElement | null);
    panelRef.current?.querySelector<HTMLElement>(".trace-drawer__close")?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Escape and the Tab trap listen on the document, not on the panel: a
  // click on the scrim (or anywhere outside) moves focus to <body>, and a
  // panel-level handler would then never hear Escape and let Tab walk into
  // the page behind. Focus outside the panel is pulled back in (first
  // element on Tab, last on Shift+Tab); inside, Tab wraps at the ends.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      const panel = panelRef.current;
      if (event.key !== "Tab" || !panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!active || !panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Polish pass (P5): the page behind does not scroll while the modal is
  // open. overflow: hidden on <html>, restored exactly on close. Hiding the
  // page's scrollbar would widen the page and shift it sideways, so the
  // scrollbar's measured width is added as right padding for as long as the
  // lock holds (0 where scrollbars overlay, e.g. phones; and none where
  // nothing is laid out - clientWidth 0 - so no width is invented).
  useEffect(() => {
    const html = document.documentElement;
    const previous = { overflow: html.style.overflow, paddingRight: html.style.paddingRight };
    const scrollbar = html.clientWidth > 0 ? window.innerWidth - html.clientWidth : 0;
    html.style.overflow = "hidden";
    if (scrollbar > 0) html.style.paddingRight = `${scrollbar}px`;
    return () => {
      html.style.overflow = previous.overflow;
      html.style.paddingRight = previous.paddingRight;
    };
  }, []);

  return (
    <>
      {/* Visual only for assistive tech (aria-hidden); a pointer click on it
          closes the drawer, as on any modal backdrop. */}
      <div className="trace-drawer__scrim" aria-hidden="true" onClick={onClose} />
      <aside
        ref={panelRef}
        className="trace-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Claim trace"
      >
        {/* Polish pass (P5): the heading shares the bar with Close instead of
            sitting under an otherwise empty band. It still renders only once
            the trace has loaded (step 10, claim trace, waits for it and reads right
            after), and stays inside the <aside> (step 10, claim trace). */}
        <div className="trace-drawer__bar">
          {trace !== null && <h2>Claim trace</h2>}
          <Button variant="quiet" className="trace-drawer__close" onClick={onClose}>
            Close
          </Button>
        </div>

        {error && (
          <Notice variant="failed" alert>
            {error}
          </Notice>
        )}

        {trace === null && !error && <p className="trace-drawer__loading">Loading trace...</p>}

        {trace !== null && (
          <>
            <p className="trace-drawer__claim">{trace.claim_text}</p>
            <dl className="trace-drawer__meta">
              <div>
                <dt>Type</dt>
                <dd>{humanize(trace.claim_type)}</dd>
              </div>
              <div>
                <dt>Grounding</dt>
                <dd>
                  <StatusBadge {...describeStatus("grounding", trace.grounding_status)} />
                </dd>
              </div>
              <div>
                <dt>Section</dt>
                <dd>{trace.section_name}</dd>
              </div>
            </dl>

            <PeopleBlock trace={trace} />

            <h3>Cited</h3>
            {trace.evidence.length === 0 ? (
              <p className="trace-drawer__none">No evidence cited.</p>
            ) : (
              <ul className="evidence-list">
                {trace.evidence.map((entry) => (
                  <EvidenceEntry key={entry.evidence_link_id} entry={entry} />
                ))}
              </ul>
            )}

            {!trace.section_is_data_gated ? (
              <p className="trace-drawer__none">This section isn't data-gated.</p>
            ) : trace.currently_in_scope_evidence.length === 0 ? (
              <p className="trace-drawer__none">No additional in-scope evidence.</p>
            ) : (
              // Deliberately louder than the "Cited" list above: a non-empty
              // result here means the drafting model had this evidence
              // available for this exact section and chose not to cite it -
              // PRD's own citation-correctness investigation named this the
              // project's largest open quality gap, so it gets a flagged
              // panel rather than a plain list, and the count is stated up
              // front instead of left for a human to count rows. Warning,
              // not failed: a signal worth a reviewer's attention, not
              // proof of an error - the model may have had good reason to
              // prefer other sources.
              <div role="alert" className="trace-drawer__uncited">
                <h3>
                  <StatusIcon tone="warning" className="trace-drawer__uncited-icon" />
                  {trace.currently_in_scope_evidence.length} piece
                  {trace.currently_in_scope_evidence.length === 1 ? "" : "s"} of in-scope evidence
                  not cited
                </h3>
                <ul className="evidence-list">
                  {trace.currently_in_scope_evidence.map((entry) => (
                    <EvidenceEntry key={entry.evidence_link_id} entry={entry} />
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </aside>
    </>
  );
}

// PR 62: the people a claim cites or names, each as the server judges them
// now. A claim grounded on one person's record and selection has no
// evidence under it, so this is what backs it; the server decides, the
// words here only say what it decided. "Backed by" is said only of a
// grounded claim: a record-backed compliance claim can still be at
// needs_review on its requirement's compliance position.
const PERSON_REASON: Record<ClaimPersonReason, string> = {
  not_on_bid: "Not matched to this bid",
  not_selected: "Not selected for a role on this bid",
  missing: "No longer in the library",
  expired: "Record expired",
  withdrawn: "Removed from the roster",
  unverified: "Profile not verified",
};

function PeopleBlock({ trace }: { trace: ProposalClaimTraceResponse }) {
  const people = trace.people ?? [];
  if (people.length === 0) return null;
  const unbacked = trace.unbacked_words ?? [];
  const everyoneCounts = people.every((person) => person.counts);
  return (
    <>
      <h3>People</h3>
      <ul className="evidence-list">
        {people.map((person) => (
          <li key={person.knowledge_item_id} className="evidence">
            <p className="evidence__excerpt">
              {person.name || "Unnamed person"}
              {person.current_title ? `, ${person.current_title}` : ""}
            </p>
            <p className="evidence__source">
              {person.selected_roles.length > 0
                ? `Selected for ${person.selected_roles.join(", ")}`
                : "Not selected on this bid"}
              {person.cited ? "" : " · Named in the text, not cited"}
            </p>
            <p className="evidence__badges">
              <StatusBadge
                {...(person.counts
                  ? { tone: "ready" as const, label: "Counts now" }
                  : {
                      tone: "warning" as const,
                      label: PERSON_REASON[person.reason ?? "not_on_bid"],
                    })}
              />
            </p>
          </li>
        ))}
      </ul>
      {trace.grounding_status === "grounded" &&
      trace.record_checked &&
      everyoneCounts &&
      unbacked.length === 0 ? (
        <p className="trace-drawer__none">
          Backed by the selection and record of {people[0].name || "this person"}.
        </p>
      ) : null}
      {unbacked.length > 0 ? (
        <p className="trace-drawer__none">
          Not in the record, the selection or the cited evidence: {unbacked.join(", ")}.
        </p>
      ) : null}
      {!trace.record_checked && people.length > 1 ? (
        <p className="trace-drawer__none">
          A sentence about more than one person is checked against cited evidence only.
        </p>
      ) : null}
    </>
  );
}

// DESIGN.md Screen patterns, "Evidence view": the excerpt in a sunk well,
// the source as ink-2 metadata, verified and validity as badges - never a
// raw `source_kind:` prefix.
//
// PR 53 (decision 0149): an excerpt the caller's role may not read comes
// back null with text_withheld set. That is not "no excerpt recorded", so
// the well names who can read it, from the server's text_restricted_to (the
// rule itself lives in the API, never here). A resume's excerpt is served
// to every role; when its contact details were replaced, a line says so.
const WITHHELD_TEXT: Record<TextRestrictedTo, string> = {
  pricing: "Only pricing roles can read this text.",
  personal_details: "Only roles that read personal details can read this text.",
  nobody: "This text cannot be shown.",
};

function excerptText(entry: ClaimEvidenceTraceResponse): string {
  if (entry.text_withheld) {
    return WITHHELD_TEXT[entry.text_restricted_to ?? "nobody"];
  }
  return entry.excerpt ?? "No excerpt recorded.";
}

function EvidenceEntry({ entry }: { entry: ClaimEvidenceTraceResponse }) {
  const source = entry.knowledge_item_title ?? entry.document_filename ?? "Unknown source";
  return (
    <li className="evidence">
      <p className="evidence__excerpt">{excerptText(entry)}</p>
      {entry.contact_details_masked && !entry.text_withheld ? (
        <p className="evidence__note">Contact details hidden.</p>
      ) : null}
      <p className="evidence__source">
        {humanize(entry.source_kind)} · {source}
      </p>
      <p className="evidence__badges">
        <StatusBadge {...describeVerified(entry.verified, false)} />
        <StatusBadge {...describeStatus("validity", entry.validity_status)} />
      </p>
    </li>
  );
}

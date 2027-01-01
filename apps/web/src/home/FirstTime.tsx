import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listMembers } from "../api/client";
import { buttonClassName } from "../components/ui/buttonClassName";
import { EmptyState } from "../components/ui/EmptyState";
import { whoStartsABid } from "../organisation/roleFacts";
import { useRoleTable } from "../organisation/useRoleTable";
import type { Actions } from "./bidState";
import "./FirstTime.css";

// Home while the organisation has no bid in any state. Everyone in it sees it,
// each with only the steps they can take, and it goes when the first bid
// exists. Nothing marks a step done: the words are instructions, not a status,
// so they never say something is undone.

interface Step {
  title: string;
  text: string;
  action: string;
  to: string;
}

const COMPANY_RECORD: Step = {
  title: "Add your company's record",
  text:
    "Your capability statements. TenderOS turns each into past projects and capabilities, " +
    "and lists them on Talent for you to check.",
  action: "Add company documents",
  to: "/talent",
};

const PEOPLE: Step = {
  title: "Add your people",
  text:
    "An employee file (CSV or Excel), then their résumés and certifications. TenderOS " +
    "proposes teams from these people, and marks anyone you have not verified.",
  action: "Add people",
  to: "/talent/import",
};

// `before`: how many steps stand before it, which its words count.
function firstBid(before: number): Step {
  const which = before === 1 ? "step 1" : "steps 1 and 2";
  return {
    title: "Start your first bid",
    text:
      "Create the bid, add the tender documents, and start the run. " +
      (before > 0
        ? `You can begin before ${which}, but answers will have little evidence behind them.`
        : "Answers have more evidence behind them once your company's record and your people are in."),
    action: "New bid",
    to: "/tenders/new",
  };
}

/** The steps this person can take, in their order. */
function firstTimeSteps(actions: Actions): Step[] {
  const steps: Step[] = [];
  // The company's papers and people's are two lists of roles.
  if (actions.has("manage_company_papers")) steps.push(COMPANY_RECORD);
  if (actions.has("manage_people_records")) steps.push(PEOPLE);
  if (actions.has("create_bid")) steps.push(firstBid(steps.length));
  return steps;
}

interface FirstTimeProps {
  organizationId: string;
  organizationName: string;
  // firstName's, or null for a blank name.
  name: string | null;
  actions: Actions;
}

// "Welcome, Asha." The greeting is the title; nothing sits above it.
const welcome = (name: string | null) => (name === null ? "Welcome." : `Welcome, ${name}.`);

export function FirstTime({ organizationId, organizationName, name, actions }: FirstTimeProps) {
  const steps = firstTimeSteps(actions);
  if (steps.length === 0) {
    return <NothingToSetUp organizationName={organizationName} name={name} />;
  }
  const numbered = steps.length > 1;
  return (
    <main className="first-time">
      <div className="first-time__head">
        <h1>{welcome(name)}</h1>
        <p className="first-time__lead">
          Here is how to set up {organizationName}. TenderOS answers each tender requirement from
          your own records and checks each claim in the proposal against them. It starts empty: the
          more of your track record you add, the more evidence its answers have.
        </p>
      </div>
      <ol className={`first-time__steps${numbered ? "" : " first-time__steps--one"}`}>
        {steps.map((step, index) => (
          <li key={step.title} className="first-time__step">
            {numbered && (
              <span className="first-time__number" aria-hidden="true">
                {index + 1}
              </span>
            )}
            <div className="first-time__body">
              <h2 className="first-time__title">{step.title}</h2>
              <p className="first-time__text">{step.text}</p>
            </div>
            <Link
              to={step.to}
              className={buttonClassName(
                index === 0 ? "primary" : "secondary",
                "first-time__action",
              )}
            >
              {step.action}
            </Link>
          </li>
        ))}
      </ol>
      {actions.has("manage_users_roles") && <BringYourTeam organizationId={organizationId} />}
      <section className="first-time__bids" aria-labelledby="first-time-bids">
        <h2 id="first-time-bids">Your bids</h2>
        <EmptyState title="No bids yet">
          Your first bid shows here, with its deadline and whose move it is.
        </EmptyState>
      </section>
    </main>
  );
}

// Only for an admin who is the organisation's one member: with anyone else in
// it, the team is already coming in. The members are read once, and a failed
// read leaves the part out, since nothing on it is needed to begin.
function BringYourTeam({ organizationId }: { organizationId: string }) {
  const [alone, setAlone] = useState(false);
  useEffect(() => {
    let current = true;
    setAlone(false);
    listMembers(organizationId)
      .then((members) => current && setAlone(members.length === 1))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [organizationId]);
  if (!alone) return null;
  return (
    <section className="first-time__team" aria-labelledby="first-time-team">
      <h2 id="first-time-team">Bring your team in</h2>
      {/* The button beside the sentence where there is room, under it on a phone. */}
      <div className="first-time__team-row">
        <p className="first-time__text">
          You are the only member, and the admin. Each colleague signs up first, then you add them
          by email and choose their role. There are no invitations yet.
        </p>
        <Link to="/organisation" className={buttonClassName("secondary", "first-time__action")}>
          Open Organisation
        </Link>
      </div>
    </section>
  );
}

// A member who can take none of the steps: nothing to set up, so no steps,
// and who can start a bid from the served role table. Without the table that
// sentence is left out.
function NothingToSetUp({
  organizationName,
  name,
}: {
  organizationName: string;
  name: string | null;
}) {
  const { roles } = useRoleTable();
  const who = roles === null ? null : whoStartsABid(roles);
  return (
    <main className="first-time">
      <div className="first-time__head">
        <h1>{welcome(name)}</h1>
        <p className="first-time__lead">
          {organizationName} has no bids yet. {who && <>{who} </>}Bids show here, with their
          deadline and whose move it is.
        </p>
      </div>
    </main>
  );
}

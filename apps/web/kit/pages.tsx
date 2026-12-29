import { useState } from "react";
import type { ComponentProps } from "react";
import { Button } from "../src/components/ui/Button";
import { buttonClassName } from "../src/components/ui/buttonClassName";
import type { ButtonVariant } from "../src/components/ui/buttonClassName";
import { Card } from "../src/components/ui/Card";
import { Chips } from "../src/components/ui/Chips";
import { Confirm } from "../src/components/ui/Confirm";
import { EmptyState } from "../src/components/ui/EmptyState";
import {
  PasswordField,
  SelectField,
  TextAreaField,
  TextField,
} from "../src/components/ui/FormFields";
import type { PasswordSight } from "../src/components/ui/FormFields";
import { ArrowIcon, PlusIcon } from "../src/components/ui/icons";
import { Notice } from "../src/components/ui/Notice";
import { PhaseBar } from "../src/components/ui/PhaseBar";
import { Pill } from "../src/components/ui/Pill";
import { SegmentedControl } from "../src/components/ui/SegmentedControl";
import { SkeletonLines } from "../src/components/ui/SkeletonLines";
import { TableScroll } from "../src/components/ui/TableScroll";
import { Tally } from "../src/components/ui/Tally";
import { Sample } from "./Sample";

// One gallery page per component (main.tsx). Every state a component has is on
// its page, or a press away from it. The people and bids are made up. The parts
// of a review page are in reviewPages.tsx.
//
// Leave out what only old screens use: the quiet and danger buttons,
// StatusBadge, Field, SkeletonRows and a table's fixed last column.

const BUTTONS: { variant: ButtonVariant; name: string; label: string; busyLabel: string }[] = [
  { variant: "primary", name: "Primary", label: "Approve", busyLabel: "Approving..." },
  { variant: "secondary", name: "Secondary", label: "Add", busyLabel: "Adding..." },
  { variant: "destructive", name: "Destructive", label: "Remove", busyLabel: "Removing..." },
  { variant: "text", name: "Text", label: "Keep mine", busyLabel: "Keeping..." },
  { variant: "text-alarm", name: "Text, alarm", label: "Sign out", busyLabel: "Signing out..." },
];

export function ButtonPage() {
  return (
    <>
      {BUTTONS.map(({ variant, name, label, busyLabel }) => (
        <Sample key={variant} name={`${name}: ready, off, busy`}>
          <div className="kit__row">
            <Button variant={variant}>{label}</Button>
            <Button variant={variant} disabled>
              {label}
            </Button>
            <Button variant={variant} busy busyLabel={busyLabel}>
              {label}
            </Button>
          </div>
        </Sample>
      ))}
      <Sample name="With an icon, and a link that looks like one">
        <div className="kit__row">
          <Button variant="primary">
            Review
            <ArrowIcon />
          </Button>
          <a href="?part=button" className={buttonClassName("secondary")}>
            <PlusIcon />
            New bid
          </a>
        </div>
      </Sample>
    </>
  );
}

export function PillPage() {
  return (
    <>
      <Sample name="On the page">
        <div className="kit__row">
          <Pill tone="amber">Approved</Pill>
          <Pill tone="slate">Partly met</Pill>
          <Pill tone="alarm">Run failed</Pill>
          <Pill tone="neutral">Bid admin</Pill>
          <Pill tone="ink">Needs you</Pill>
          <Pill tone="slate" working>
            TenderOS
          </Pill>
        </div>
      </Sample>
      <Sample name="On the ground of a card">
        <div className="kit__row kit__surface">
          <Pill tone="amber">Approved</Pill>
          <Pill tone="slate">Partly met</Pill>
          <Pill tone="alarm">Run failed</Pill>
          <Pill tone="neutral">Bid admin</Pill>
        </div>
      </Sample>
    </>
  );
}

// What a card is for: each of these is acted on as a whole.
export function CardPage() {
  return (
    <>
      <Sample name="A form">
        <Card as="section" aria-labelledby="add-someone">
          <h3 id="add-someone" className="card__title">
            Add someone
          </h3>
          <p>They need a TenderOS account first.</p>
          <TextField label="Email" type="email" />
          <div className="kit__row">
            <Button>Add</Button>
          </div>
        </Card>
      </Sample>
      <Sample name="A decision">
        <Card as="section" aria-labelledby="price-check">
          <h3 id="price-check" className="card__title">
            The pricing review is waiting for you
          </h3>
          <p>It opened on 14 Dec, 09:10. Karan Bhatia can decide it too.</p>
          <div className="kit__row">
            <Button variant="primary">Review the pricing</Button>
          </div>
        </Card>
      </Sample>
      <Sample name="An item that opens">
        <Card as="article">
          <h3 className="card__title">
            <a href="?part=card">Solar rooftops, Jaipur</a>
          </h3>
          <p>Closes 12 Jan 2027, 15:00</p>
        </Card>
      </Sample>
    </>
  );
}

// The field's caller holds whether the password is shown.
function PasswordExample(props: { label: string } & Partial<ComponentProps<typeof PasswordField>>) {
  const [sight, setSight] = useState<PasswordSight>("away");
  return <PasswordField {...props} sight={sight} onSight={setSight} />;
}

export function FieldPage() {
  const roles = (
    <>
      <option>Bid admin</option>
      <option>Finance reviewer</option>
    </>
  );
  return (
    <>
      <Sample name="Text box">
        <TextField label="Name" />
        <TextField label="Organisation" defaultValue="Rao Infrastructure" />
        <TextField label="Email" type="email" help="We send the invitation here." />
        <TextField
          label="Work email"
          type="email"
          defaultValue="priya"
          error="This is not an email address. It needs an @ and a domain."
        />
        <TextField label="Organisation code" defaultValue="RAO-01" disabled />
      </Sample>
      <Sample name="Password">
        <PasswordExample label="Password" />
        <PasswordExample
          label="New password"
          autoComplete="new-password"
          help="8 more characters."
          error="Use at least 15 characters. This is 7."
        />
      </Sample>
      <Sample name="List">
        <SelectField label="Role">{roles}</SelectField>
        <SelectField label="Second role" help="They can sign off a price.">
          {roles}
        </SelectField>
        <SelectField label="Third role" error="Two people already have this role.">
          {roles}
        </SelectField>
        <SelectField label="Locked role" disabled>
          {roles}
        </SelectField>
      </Sample>
      <Sample name="List, its label not shown">
        <SelectField label="Role of Priya Nair" hideLabel>
          {roles}
        </SelectField>
      </Sample>
      <Sample name="In a card: ready, wrong, off">
        <Card as="section" aria-labelledby="in-a-card">
          <h3 id="in-a-card" className="card__title">
            Add someone
          </h3>
          <TextField label="Their email" type="email" />
          <TextField label="Their phone" defaultValue="98" error="A phone number has ten digits." />
          <TextField label="Their organisation" defaultValue="Rao Infrastructure" disabled />
        </Card>
      </Sample>
      <Sample name="Text area">
        <TextAreaField label="Note" />
        <TextAreaField
          label="Reason"
          defaultValue="The turnover certificate covers two years, and the tender asks for three."
          help="The next reviewer reads this."
        />
        <TextAreaField label="What should change" error="Say what should change." />
        <TextAreaField label="Earlier note" defaultValue="Checked against page 14." disabled />
      </Sample>
    </>
  );
}

const PEOPLE = [
  ["Priya Nair", "Commercial reviewer", "Pricing", "14 March 2026"],
  ["சுப்பிரமணியன் வேங்கடராமன்", "Approver", "Final check, sign-off", "2 April 2026"],
  ["Vikram Menon", "Solution architect", "Requirements, compliance", "9 April 2026"],
];

export function TablePage() {
  return (
    <Sample name="On a phone it scrolls sideways, and the first column stays">
      <TableScroll label="People on the bid">
        <table>
          <thead>
            <tr>
              {["Person", "Role", "Decides", "Since"].map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PEOPLE.map((cells) => (
              <tr key={cells[0]}>
                {cells.map((cell) => (
                  <td key={cell}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Sample>
  );
}

export function ChipPage() {
  const [bids, setBids] = useState<"open" | "closed" | "all">("open");
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  const [asked, setAsked] = useState<"all" | "look">("all");
  return (
    <>
      <Sample name="Chips">
        <Chips
          label="Which bids"
          chips={[
            { value: "open", label: "Open" },
            { value: "closed", label: "Closed" },
            { value: "all", label: "All" },
          ]}
          value={bids}
          onChange={setBids}
        />
      </Sample>
      <Sample name="Chips with a count">
        <Chips
          label="Which requirements"
          chips={[
            { value: "all", label: "All", count: 38 },
            { value: "look", label: "Need a look", count: 2 },
          ]}
          value={asked}
          onChange={setAsked}
        />
      </Sample>
      <Sample name="Segmented control">
        <SegmentedControl
          label="Theme"
          hint="System follows your device."
          segments={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          value={theme}
          onChange={setTheme}
        />
      </Sample>
    </>
  );
}

export function NoticePage() {
  return (
    <>
      <Sample name="Failed, warning, done, information">
        <Notice variant="failed">The requirements could not be read. Try again.</Notice>
        <Notice variant="warning">Live updates stopped. This page checks every 10 seconds.</Notice>
        <Notice variant="done">Priya Nair was added as a finance reviewer.</Notice>
        <Notice variant="info">This person left the organisation on 3 December 2026.</Notice>
      </Sample>
      <Sample name="More than one line, with a link">
        <Notice variant="failed">
          Two mandatory requirements are not met, so this bid cannot be signed off. Open{" "}
          <a href="?part=notice">the compliance matrix</a> to see which, and what each one is
          waiting for.
        </Notice>
      </Sample>
    </>
  );
}

// The first closes and opens as on a screen. The other two stay as they are.
export function ConfirmPage() {
  const [open, setOpen] = useState(false);
  const ignore = () => {};
  return (
    <>
      <Sample name="Working">
        <Confirm
          question="Remove Arjun Mehta?"
          confirmLabel="Remove"
          busyLabel="Removing..."
          keepLabel="Keep them"
          busy
          onConfirm={ignore}
          onKeep={ignore}
        >
          They lose access to every bid now.
        </Confirm>
      </Sample>
      <Sample name="Refused, and nothing taken away">
        <Confirm
          question="Run the price check again?"
          tone="neutral"
          confirmLabel="Run again"
          busyLabel="Starting..."
          keepLabel="Not now"
          error="The check could not start. Try again."
          onConfirm={ignore}
          onKeep={ignore}
        >
          The findings you have now are kept.
        </Confirm>
      </Sample>
      <Sample name="Opened from a button">
        <div className="kit__row">
          <Button onClick={() => setOpen(true)}>Remove Priya</Button>
        </div>
        {open && (
          <Confirm
            question="Remove Priya Nair?"
            confirmLabel="Remove"
            busyLabel="Removing..."
            keepLabel="Keep them"
            onConfirm={() => setOpen(false)}
            onKeep={() => setOpen(false)}
          >
            They lose access to every bid now. What they approved stays approved.
          </Confirm>
        )}
      </Sample>
    </>
  );
}

export function EmptyPage() {
  return (
    <>
      <Sample name="With something to do">
        <EmptyState title="No bids yet" action={<Button variant="primary">New bid</Button>}>
          Upload a tender and TenderOS reads it for you.
        </EmptyState>
      </Sample>
      <Sample name="With nothing to do">
        <EmptyState title="No findings">
          The red team looked at every section and found nothing to raise.
        </EmptyState>
      </Sample>
    </>
  );
}

export function LoadingPage() {
  return (
    <Sample name="Three lines, and one on the ground of a card">
      <div aria-busy="true">
        <SkeletonLines />
      </div>
      <div className="kit__surface" aria-busy="true">
        <SkeletonLines lines={1} />
      </div>
    </Sample>
  );
}

export function BarPage() {
  return (
    <>
      <Sample name="Tally">
        <Tally
          parts={[
            { label: "met", count: 31, tone: "amber" },
            { label: "partly met", count: 6, tone: "slate" },
            { label: "not met", count: 3, tone: "alarm" },
            { label: "not checked", count: 8, tone: "neutral" },
          ]}
        />
      </Sample>
      <Sample name="One part only, and nothing yet">
        <Tally
          parts={[
            { label: "met", count: 12, tone: "amber" },
            { label: "not met", count: 0, tone: "alarm" },
          ]}
        />
        <Tally parts={[{ label: "requirements", count: 0, tone: "neutral" }]} />
      </Sample>
      <Sample name="Phase bar: under way, failed, finished">
        <PhaseBar phases={["done", "now", "later"]} label="2 of 3 · Our response" />
        <PhaseBar phases={["failed", "later", "later"]} label="1 of 3 · Reading stopped" />
        <PhaseBar phases={["done", "done", "done"]} label="Submitted" />
      </Sample>
    </>
  );
}

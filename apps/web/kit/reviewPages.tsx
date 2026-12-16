import { useRef, useState } from "react";
import { Button } from "../src/components/ui/Button";
import { DecisionOption } from "../src/components/ui/DecisionOption";
import { DecisionPanel } from "../src/components/ui/DecisionPanel";
import { EvidenceSlip } from "../src/components/ui/EvidenceSlip";
import { FinishBar } from "../src/components/ui/FinishBar";
import { TextAreaField } from "../src/components/ui/FormFields";
import { nextAfter } from "../src/components/ui/nextAfter";
import { PaperFigure } from "../src/components/ui/PaperFigure";
import { ProgressLine } from "../src/components/ui/ProgressLine";
import { Queue } from "../src/components/ui/Queue";
import type { QueueHandle, QueueItem } from "../src/components/ui/Queue";
import { ReviewLayout } from "../src/components/ui/ReviewLayout";
import { SegmentedControl } from "../src/components/ui/SegmentedControl";
import type { DocumentPlace } from "../src/documents/sourceWords";
import { useOpenDocument } from "../src/documents/useOpenDocument";
import type { DocumentOpener } from "../src/documents/useOpenDocument";
import { Sample } from "./Sample";

// The gallery's pages for the parts of a review, and a whole review page that
// puts them together. Everything on them is made up.

const READY: DocumentOpener = { opening: false, problem: null, open: () => {} };
const OPENING: DocumentOpener = { ...READY, opening: true };
const REFUSED: DocumentOpener = { ...READY, problem: "Only pricing roles can open this file." };

const RFP: DocumentPlace = {
  document_id: "rfp",
  document_filename: "RFP.pdf",
  page_num: 67,
  page_count: 240,
};
const CERTIFICATE: DocumentPlace = {
  document_id: "certificate",
  document_filename: "completion-certificate.pdf",
  page_num: 2,
  page_count: 3,
};
const PERSONNEL =
  "6.1 Key personnel. The signalling lead and two deputies shall each have at least five years of metro signalling experience.\nThe signalling lead shall hold an IRSE licence.";

// Opens for real, through the API. The gallery's browser test answers for it.
function LiveFigure({ place, text }: { place: DocumentPlace; text: string }) {
  return <PaperFigure place={place} text={text} size="rail" opener={useOpenDocument(place)} />;
}

export function PaperPage() {
  return (
    <>
      <Sample name="Figure: a page of the tender">
        <PaperFigure
          place={RFP}
          from="Kaveri Metro Rail Corporation · KMRC/S&T/2026/14"
          text={PERSONNEL}
          opener={READY}
        />
      </Sample>
      <Sample name="In a rail: a sheet of a replaced file, and a Word file">
        <PaperFigure
          place={{
            document_id: "rates",
            document_filename: "Schedule of rates.xlsx",
            sheet_name: "Rates",
            document_superseded: true,
          }}
          text="Supply of axle counters, per set"
          size="rail"
          opener={READY}
        />
        <PaperFigure
          place={{
            document_id: "scope",
            document_filename: "Scope.docx",
            heading_path: ["6 Eligibility", "6.2 Turnover"],
            no_longer_in_file: true,
          }}
          text="Average annual turnover of at least ₹50 crore over the last three years."
          size="rail"
          opener={READY}
        />
      </Sample>
      <Sample name="Not for this role, contact details hidden, and no text">
        <PaperFigure
          place={{ document_id: "boq", document_filename: "BOQ.xlsx", sheet_name: "Summary" }}
          text={null}
          withheldTo="pricing"
          size="rail"
          opener={READY}
        />
        <PaperFigure
          place={{ document_id: "cv", document_filename: "Asha Verma.pdf", page_num: 1 }}
          text="Asha Verma, signalling engineer. [contact hidden]"
          contactHidden
          size="rail"
          opener={READY}
        />
        <PaperFigure
          place={{ document_id: "annexure", document_filename: "Annexure 4.pdf" }}
          text={null}
          size="rail"
          opener={READY}
        />
      </Sample>
      <Sample name="Opening, and refused">
        <PaperFigure place={RFP} text="The bid closes at 3:00 PM." size="rail" opener={OPENING} />
        <PaperFigure
          place={{ document_id: "costs", document_filename: "Costs.pdf", page_num: 4 }}
          text="Rates are firm for 24 months."
          size="rail"
          opener={REFUSED}
        />
      </Sample>
      <Sample name="Evidence slips: valid, expired, not known">
        <EvidenceSlip
          title="Metro line 4, signalling"
          excerpt="Completed in March 2023 to the client's satisfaction, within the contract value."
          place={CERTIFICATE}
          project={{
            client_name: "Kaveri Metro Rail Corporation",
            start_date: "2021-04-01",
            end_date: "2023-03-31",
          }}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="ISO 27001 certificate"
          excerpt="Valid from 14 May 2022 to 13 May 2025."
          place={{ ...CERTIFICATE, document_filename: "iso-27001.pdf", document_superseded: true }}
          state={{ tone: "failed", label: "Expired" }}
          opener={READY}
        />
        <EvidenceSlip
          title="Letter from the auditor"
          excerpt={null}
          place={{ document_id: "letter", document_filename: "auditor-letter.docx" }}
          state={{ tone: "neutral", label: "Unknown" }}
          opener={READY}
        />
      </Sample>
      <Sample name="Slips in Hindi and Tamil: upright, with no italic of their own">
        <EvidenceSlip
          title="मेट्रो लाइन 4, सिग्नलिंग"
          excerpt="कार्य मार्च 2023 में अनुबंध मूल्य के भीतर और ग्राहक की संतुष्टि के अनुसार पूरा किया गया।"
          place={CERTIFICATE}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="மெட்ரோ பாதை 4, சிக்னலிங்"
          excerpt="பணி மார்ச் 2023 இல் ஒப்பந்த மதிப்பிற்குள் முடிக்கப்பட்டது."
          place={CERTIFICATE}
          state={{ tone: "warning", label: "Unverified" }}
          opener={READY}
        />
      </Sample>
      <Sample name="Slips: not for this role, no document, opening, refused">
        <EvidenceSlip
          title="Price summary"
          excerpt={null}
          withheldTo="pricing"
          place={{ document_id: "boq", document_filename: "BOQ.xlsx", sheet_name: "Summary" }}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="Asha Verma"
          excerpt="Eleven years in metro signalling. [contact hidden]"
          contactHidden
          place={null}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="Depot works, Jaipur"
          excerpt="Handed over on 2 June 2024."
          place={CERTIFICATE}
          state={{ tone: "ready", label: "Valid" }}
          opener={OPENING}
        />
        <EvidenceSlip
          title="Rate contract"
          excerpt="Extended to March 2027."
          place={CERTIFICATE}
          state={{ tone: "ready", label: "Valid" }}
          opener={REFUSED}
        />
      </Sample>
      <Sample name="These open a file, as on a screen">
        <LiveFigure
          place={{ document_id: "live-pdf", document_filename: "Corrigendum 2.pdf", page_num: 3 }}
          text="The closing date is 12 January 2027."
        />
        <LiveFigure
          place={{ document_id: "live-sheet", document_filename: "Quantities.xlsx" }}
          text="Cable, 4 core, 1,200 m"
        />
      </Sample>
    </>
  );
}

const ITEMS: readonly QueueItem[] = [
  {
    id: "r-011",
    code: "R-011",
    where: "p. 61",
    note: "Mandatory",
    text: "The bidder shall have completed three metro signalling projects in the last five years, each worth at least ₹20 crore.",
    state: { tone: "amber", label: "Met" },
    done: "Reviewed",
  },
  {
    id: "r-012",
    code: "R-012",
    where: "p. 67",
    note: "Mandatory",
    text: "The signalling lead shall hold an IRSE licence.",
    state: { tone: "slate", label: "Partly met" },
  },
  {
    id: "r-013",
    code: "R-013",
    where: "sheet Rates",
    text: "Average annual turnover of at least ₹50 crore over three years.",
    state: { tone: "alarm", label: "No evidence" },
  },
  {
    id: "r-014",
    code: "R-014",
    text: "A valid ISO 27001 certificate on the date of submission.",
    state: { tone: "alarm", label: "Not met" },
  },
];

const without = (items: readonly QueueItem[], id: string) => items.filter((one) => one.id !== id);

export function QueuePage() {
  const [open, setOpen] = useState<string | null>("r-012");
  const [openWide, setOpenWide] = useState<string | null>("r-011");
  const [left, setLeft] = useState(ITEMS);
  return (
    <>
      <Sample name="One open, one done">
        <Queue
          heading="4 need your judgement"
          items={ITEMS}
          currentId={open}
          onOpen={setOpen}
          emptyWords="Nothing is left."
        />
      </Sample>
      <Sample name="Wide, with one set aside">
        <Queue
          heading="4 requirements"
          items={ITEMS.map((item) => (item.id === "r-013" ? { ...item, setAside: true } : item))}
          currentId={openWide}
          onOpen={setOpenWide}
          emptyWords="Nothing is left."
          wide
        />
      </Sample>
      <Sample name="Rows that somebody else takes away">
        <div className="kit__row">
          <Button onClick={() => setTimeout(() => setLeft((was) => without(was, "r-014")), 700)}>
            Take R-014 in a moment
          </Button>
          <Button onClick={() => setTimeout(() => setLeft([]), 700)}>Take all in a moment</Button>
        </div>
        <Queue
          heading={`${left.length} to check`}
          items={left}
          currentId={null}
          onOpen={() => {}}
          emptyWords="Nothing is left to check."
        />
      </Sample>
    </>
  );
}

export function OptionPage() {
  const [answer, setAnswer] = useState("partly");
  const [finding, setFinding] = useState("fix");
  return (
    <>
      <Sample name="What each answer means">
        <fieldset className="kit__options">
          <legend>Your decision</legend>
          <DecisionOption
            tone="amber"
            chosen={answer === "met"}
            onChoose={() => setAnswer("met")}
            hint="Suggested"
          >
            Met
          </DecisionOption>
          <DecisionOption
            tone="slate"
            chosen={answer === "partly"}
            onChoose={() => setAnswer("partly")}
          >
            Partly met
          </DecisionOption>
          <DecisionOption tone="alarm" chosen={answer === "not"} onChoose={() => setAnswer("not")}>
            Not met
          </DecisionOption>
          <DecisionOption tone="neutral" chosen={false} disabled onChoose={() => {}}>
            Needs a pre-bid reply
          </DecisionOption>
        </fieldset>
      </Sample>
      <Sample name="Neither good nor bad, with what it leads to">
        <fieldset className="kit__options">
          <legend>What to do with this finding</legend>
          <DecisionOption
            tone="neutral"
            chosen={finding === "fix"}
            onChoose={() => setFinding("fix")}
            hint="TenderOS drafts the section again."
          >
            Fix it
          </DecisionOption>
          <DecisionOption
            tone="neutral"
            chosen={finding === "accept"}
            onChoose={() => setFinding("accept")}
            hint="It stays as it is, with your reason."
          >
            Accept it
          </DecisionOption>
        </fieldset>
      </Sample>
      <Sample name="Chosen: met, not met">
        <div className="kit__options">
          <DecisionOption tone="amber" chosen onChoose={() => {}}>
            Meets the clause
          </DecisionOption>
          <DecisionOption tone="alarm" chosen onChoose={() => {}}>
            Does not meet it
          </DecisionOption>
        </div>
      </Sample>
      <Sample name="Locked while an answer is saved">
        <fieldset className="kit__options">
          <legend>One that means something</legend>
          <DecisionOption tone="amber" chosen disabled onChoose={() => {}}>
            Met
          </DecisionOption>
          <DecisionOption tone="alarm" chosen={false} disabled onChoose={() => {}}>
            Not met
          </DecisionOption>
        </fieldset>
        <fieldset className="kit__options">
          <legend>Neither good nor bad</legend>
          <DecisionOption tone="neutral" chosen disabled onChoose={() => {}}>
            Fix it
          </DecisionOption>
          <DecisionOption tone="neutral" chosen={false} disabled onChoose={() => {}}>
            Accept it
          </DecisionOption>
        </fieldset>
      </Sample>
    </>
  );
}

export function ProgressPage() {
  return (
    <>
      <Sample name="None, some, all">
        <ProgressLine done={0} total={4} word="reviewed" />
        <ProgressLine done={1} total={4} word="reviewed" />
        <ProgressLine done={4} total={4} word="roles confirmed" />
      </Sample>
      <Sample name="Nothing to do: no line">
        <ProgressLine done={0} total={0} word="reviewed" />
      </Sample>
      <Sample name="Beside something else">
        <div className="kit__row">
          <ProgressLine done={1} total={4} word="reviewed" />
          <Button>Skip for now</Button>
        </div>
      </Sample>
    </>
  );
}

// One bar, because a page has one. The choice above it is what the bar shows.
export function FinishPage() {
  const [shown, setShown] = useState<"ready" | "sending-back" | "reading">("ready");
  return (
    <>
      <div className="kit__above-bar">
        <SegmentedControl
          label="The bar for"
          segments={[
            { value: "ready", label: "Deciding" },
            { value: "sending-back", label: "Sending back" },
            { value: "reading", label: "Only reading" },
          ]}
          value={shown}
          onChange={setShown}
        />
      </div>
      <FinishBar
        actions={
          shown === "ready" ? (
            <>
              <Button variant="text-alarm">Stop the bid</Button>
              <Button>Send back</Button>
              <Button variant="primary">Finish review</Button>
            </>
          ) : shown === "sending-back" ? (
            <>
              <Button>Keep reviewing</Button>
              <Button variant="primary">Send back</Button>
            </>
          ) : undefined
        }
      >
        {shown === "ready" && (
          <p>
            <b>4 of 4 reviewed.</b> Nothing is open.
          </p>
        )}
        {shown === "sending-back" && <TextAreaField label="What should change" rows={2} />}
        {shown === "reading" && <p>An approver finishes this review.</p>}
      </FinishBar>
    </>
  );
}

const PAGES = [67, 68, 69, 70, 71];
const REASON = { label: "Your reason", missing: null };

// A whole review page, and it works: Confirm marks the item, opens the next one
// that is not done, and focus follows. Send back opens a field in the bar.
export function ReviewPage() {
  const [items, setItems] = useState(ITEMS);
  const [openId, setOpenId] = useState("r-012");
  const [sendingBack, setSendingBack] = useState(false);
  const queue = useRef<QueueHandle>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const item = items.find((one) => one.id === openId)!;

  function confirm() {
    const decided = items.map((one) => (one.id === openId ? { ...one, done: "Reviewed" } : one));
    const next = nextAfter(
      decided.map((one) => one.id),
      openId,
      (id) => !decided.find((one) => one.id === id)!.done,
    );
    setItems(decided);
    if (next !== null) setOpenId(next);
    queue.current!.moveTo(next);
  }

  const toDo = items.filter((one) => !one.done).length;
  return (
    <>
      <ReviewLayout
        queueLabel="Items to review"
        queue={
          <Queue
            ref={queue}
            heading={toDo === 0 ? "All reviewed" : `${toDo} need your judgement`}
            items={items}
            currentId={openId}
            onOpen={setOpenId}
            emptyWords="Nothing is left."
            itemHeading={title}
          />
        }
        railLabel="Your decision"
        rail={
          <>
            <DecisionPanel
              key={openId}
              answers={[
                { value: "met", label: "Met", tone: "amber" },
                { value: "partly", label: "Partly met", tone: "slate" },
                { value: "not", label: "Not met", tone: "alarm" },
              ]}
              suggested="partly"
              noteFor={() => REASON}
              onDecide={confirm}
            />
            <Button>Skip for now</Button>
            <Button>Edit the wording</Button>
            <Button>Set aside</Button>
            <Button variant="text">See the history</Button>
          </>
        }
      >
        <h2 ref={title} className="kit__item" tabIndex={-1}>
          {item.text}
        </h2>
        {PAGES.map((page) => (
          <PaperFigure
            key={page}
            place={{ ...RFP, page_num: page }}
            text={PERSONNEL}
            opener={READY}
          />
        ))}
      </ReviewLayout>
      <FinishBar
        actions={
          <>
            <Button variant="text-alarm">Stop the bid</Button>
            <Button onClick={() => setSendingBack((was) => !was)}>Send back</Button>
            <Button variant="primary">Finish review</Button>
          </>
        }
      >
        {sendingBack ? (
          <TextAreaField label="What should change" rows={2} />
        ) : (
          <p>
            <b>{items.length - toDo} of 4 reviewed.</b> Finish when each has an answer.
          </p>
        )}
      </FinishBar>
    </>
  );
}

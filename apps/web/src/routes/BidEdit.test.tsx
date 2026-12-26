import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  cancelWorkflowRun,
  getTender,
  listRolePermissions,
  updateTender,
} from "../api/client";
import type { BidListItemResponse, PermissionAction, TenderUpdateRequest } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { DECIDER, bid, run } from "../home/testBids";
import { forgetRoleTable } from "../organisation/roleTableOnce";
import { ROLE_TABLE } from "../organisation/testServer";
import { AnnounceContext } from "../shell/announce";
import { BidEdit } from "./BidEdit";

// Edit details as a person meets it. The rules of a change are
// bidChanges.test.ts's, the order of a save saveDetails.test.ts's, and each
// sentence editWords.test.ts's; here they are together on the page. The api is
// a made-up bid that holds what was saved.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getTender: vi.fn(),
    updateTender: vi.fn(),
    cancelWorkflowRun: vi.fn(),
    listRolePermissions: vi.fn(),
  };
});

const read = vi.mocked(getTender);
const update = vi.mocked(updateTender);
const cancel = vi.mocked(cancelWorkflowRun);

// Tuesday 5 Jan 2027, 12:00 IST. Only the clocks are held; timers run as usual.
const NOW = new Date("2027-01-05T06:30:00Z");
// Long enough to have read something new: no longer one double click.
const aMomentLater = () => vi.advanceTimersByTime(600);

const SERVED = bid({
  id: "b1",
  name: "Signalling and telecom works, Phase 2",
  client_name: "Kaveri Metro",
  tender_number: "KM/14",
  submission_due_at: "2027-01-08T15:00:00+05:30",
  submission_due_date: "2027-01-08",
  due_time_set: true,
  estimated_value: "960000000.00",
});

const SIGN_OFF: Partial<BidListItemResponse> = {
  run: run({ step: "awaiting_final_approval", status: "waiting_for_human" }),
  open_gate: {
    gate_id: "g1",
    gate_type: "final_readiness",
    requested_at: "2027-01-05T05:00:00Z",
    deciders: [DECIDER],
    can_decide: false,
    summary: { ready: true, blocker_count: 0, counts: null },
  },
};

let served: BidListItemResponse;

function Address() {
  const { pathname, state } = useLocation();
  return (
    <>
      <output aria-label="address">{pathname}</output>
      <output aria-label="handed on">{JSON.stringify(state)}</output>
    </>
  );
}

const MAY: PermissionAction[] = ["create_bid", "cancel_workflow_run"];

async function open({ actions = MAY, announce = vi.fn() } = {}) {
  render(
    <MemoryRouter initialEntries={["/tenders/b1/edit"]}>
      <AuthContext.Provider
        value={{
          meResponse: person({}, [
            membership({ organization_name: "Konark Infra Systems", actions }),
          ]),
          organizationId: "org-1",
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <AnnounceContext.Provider value={announce}>
          <Routes>
            <Route path="/tenders/:tenderId/edit" element={<BidEdit />} />
            <Route path="*" element={null} />
          </Routes>
          <Address />
        </AnnounceContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { level: 1 });
  return { announce };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance"], now: NOW });
  forgetRoleTable();
  served = SERVED;
  read.mockImplementation(async () => served);
  update.mockImplementation(async (_id: string, body: TenderUpdateRequest) => {
    served = { ...served, ...body } as BidListItemResponse;
    return served;
  });
  vi.mocked(listRolePermissions).mockResolvedValue(ROLE_TABLE);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: /^Save the change/ }));
const changing = () => screen.getByRole("heading", { level: 2, name: /changing|changed/ });
const address = () => screen.getByLabelText("address").textContent;
const handedOn = () => JSON.parse(screen.getByLabelText("handed on").textContent).bidArrival;
const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement!;

describe("the form", () => {
  it("opens with what is stored, and nothing changed", async () => {
    const { announce } = await open();
    // Set in an effect, which can run just after the heading is there.
    await waitFor(() => expect(document.title).toBe("Edit details, TenderOS"));
    expect(field("Bid name").value).toBe("Signalling and telecom works, Phase 2");
    expect(field(/^Client/).value).toBe("Kaveri Metro");
    expect(field(/^Due date/).value).toBe("2027-01-08");
    expect(field(/^Time, IST/).value).toBe("15:00");
    expect(field(/^Estimated value/).value).toBe("96,00,00,000");
    expect(changing()).toHaveTextContent("Nothing is changed yet");
    expect(screen.getByRole("link", { name: SERVED.name })).toHaveAttribute("href", "/tenders/b1");

    save();
    expect(announce).toHaveBeenCalledWith("Nothing is changed yet.");
    expect(read).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(address()).toBe("/tenders/b1/edit");
  });

  it("shows the old value and the new one, and says which is which", async () => {
    await open();
    type(/^Due date/, "2027-01-15");
    expect(changing()).toHaveTextContent("You are changing one thing");
    const deadline = row("Deadline");
    expect(deadline).toHaveTextContent(
      "Deadline" + "Was 8 Jan 2027, 15:00 IST" + "Now 15 Jan 2027, 15:00 IST" + "Seven days more.",
    );
    expect(within(deadline).getByText("8 Jan 2027, 15:00 IST").tagName).toBe("S");

    type(/^Client/, "");
    expect(changing()).toHaveTextContent("You are changing two things");
    expect(row("Client")).toHaveTextContent("Was Kaveri MetroNow None");
  });

  it("says nothing to a person passing through, and reads back what changed", async () => {
    const { announce } = await open();
    fireEvent.blur(field(/^Due date/), { relatedTarget: field(/^Time, IST/) });
    fireEvent.blur(field(/^Time, IST/));
    fireEvent.blur(field(/^Estimated value/));
    expect(announce).not.toHaveBeenCalled();

    type(/^Due date/, "2027-01-15");
    fireEvent.blur(field(/^Time, IST/));
    expect(announce).toHaveBeenLastCalledWith(
      "Due date read as 10 days from now, Friday, 15 Jan 2027, 15:00 IST.",
    );
    type(/^Estimated value/, "97 crore");
    fireEvent.blur(field(/^Estimated value/));
    expect(announce).toHaveBeenLastCalledWith(
      "Estimated value read as ₹97,00,00,000, ninety-seven crore rupees.",
    );

    // Put back as they were: a change from what was said last.
    type(/^Due date/, "2027-01-08");
    fireEvent.blur(field(/^Time, IST/));
    expect(announce).toHaveBeenLastCalledWith(
      "Due date read as 3 days from now, Friday, 8 Jan 2027, 15:00 IST.",
    );
    type(/^Estimated value/, "96,00,00,000");
    fireEvent.blur(field(/^Estimated value/));
    expect(announce).toHaveBeenLastCalledWith(
      "Estimated value read as ₹96,00,00,000, ninety-six crore rupees.",
    );
    expect(announce).toHaveBeenCalledTimes(4);
  });

  it("warns that the final check runs again, with no link that would lose the change", async () => {
    served = { ...SERVED, ...SIGN_OFF };
    await open();
    expect(screen.queryByText(/final check has to run again/)).toBeNull();
    type(/^Time, IST/, "17:00");
    expect(screen.queryByText(/final check has to run again/)).toBeNull();
    type(/^Due date/, "2027-01-15");
    expect(screen.getByText("The final check has to run again")).toBeVisible();
    expect(screen.getByText(/it blocks the sign-off that Meera Iyer has open\./)).toBeVisible();
    expect(
      screen.getByText(/Once this is saved, run it again on the final check's page\.$/),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: /final check/ })).toBeNull();
  });

  it("does not judge a stored name that nobody changed", async () => {
    served = { ...SERVED, name: "Two\u2028lines" };
    await open();
    type(/^Tender number/, "KM/15");
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledExactlyOnceWith("b1", { tender_number: "KM/15" });
  });

  it("stops at a name that is refused, says how long it is, and goes to it", async () => {
    await open();
    type("Bid name", "x".repeat(352));
    // Not counted while it is refused, and nothing said until it is sent.
    expect(changing()).toHaveTextContent("Nothing is changed yet");
    save();
    expect(
      screen.getByText("A bid's name can be up to 300 characters. This is 352."),
    ).toBeVisible();
    expect(field("Bid name")).toHaveFocus();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("says that a passed date can be saved only once it is changed", async () => {
    served = {
      ...SERVED,
      submission_due_at: "2026-12-01T15:00:00+05:30",
      submission_due_date: "2026-12-01",
    };
    await open();
    expect(screen.getByText("Already passed")).toBeVisible();
    expect(screen.queryByText(/It can still be saved/)).toBeNull();
    type(/^Due date/, "2026-12-02");
    expect(screen.getByText(/It can still be saved\./)).toBeVisible();
  });
});

describe("saving", () => {
  it("sends what changed, and opens the bid with one thing to say", async () => {
    await open();
    type(/^Due date/, "2027-01-15");
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledExactlyOnceWith("b1", {
      submission_due_at: "2027-01-15T15:00:00+05:30",
    });
    expect(handedOn()).toEqual({ say: "Saved.", notice: false });
  });

  it("hands on what the save did to the final check, to stay on the bid's page", async () => {
    served = { ...SERVED, ...SIGN_OFF };
    await open();
    type(/^Due date/, "2027-01-15");
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(handedOn()).toEqual({
      say: "Saved. The final check has to run again before the sign-off.",
      notice: true,
    });
  });

  it("stops at a warning that was not on the form, goes to it, and saves on the next press", async () => {
    await open();
    type(/^Due date/, "2027-01-15");
    expect(screen.queryByText(/final check/)).toBeNull();
    served = { ...SERVED, ...SIGN_OFF };
    save();
    const stop = await screen.findByRole("group", {
      name: /^The bid moved on while you were here\. Nothing is saved yet\. ?The final check has to run again ?It looked at this bid/,
    });
    expect(stop).toHaveFocus();
    expect(screen.getAllByText("The final check has to run again")).toHaveLength(1);
    expect(update).not.toHaveBeenCalled();
    expect(field(/^Due date/).value).toBe("2027-01-15");

    // The second press of a double click has not read it, and does not take
    // the focus from it (a mouse press that is stopped answers false).
    expect(fireEvent.mouseDown(field(/^Due date/))).toBe(false);
    save();
    expect(read).toHaveBeenCalledTimes(2);
    aMomentLater();
    expect(fireEvent.mouseDown(field(/^Due date/))).toBe(true);
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(handedOn()).toMatchObject({ notice: true });
  });

  it("shows somebody else's change and the new warning in one stop", async () => {
    await open();
    type(/^Due date/, "2027-01-15");
    served = {
      ...SERVED,
      ...SIGN_OFF,
      submission_due_at: "2027-01-12T15:00:00+05:30",
      submission_due_date: "2027-01-12",
    };
    save();
    const stop = await screen.findByRole("group", {
      name: /^The deadline was changed to 12 Jan 2027, 15:00 IST while you were here\. The bid has moved on too\. Nothing is saved yet\./,
    });
    expect(stop).toHaveFocus();
    expect(within(stop).getByText("The final check has to run again")).toBeVisible();
    expect(within(stop).getByRole("button", { name: "Keep 12 Jan 2027" })).toBeVisible();
    aMomentLater();
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("does not stop when the check has only finished since the form said it may have to", async () => {
    served = { ...SERVED, run: run({ step: "red_teaming" }) };
    await open();
    type(/^Due date/, "2027-01-15");
    expect(screen.getByText("The final check may have to run again")).toBeVisible();
    served = { ...SERVED, ...SIGN_OFF };
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(handedOn()).toMatchObject({
      say: "Saved. The final check has to run again before the sign-off.",
    });
  });

  it("still says what an unanswered save did, when the next press finds it saved", async () => {
    served = { ...SERVED, ...SIGN_OFF };
    await open();
    type(/^Due date/, "2027-01-15");
    // The save arrives, its answer does not, and the bid cannot be asked.
    update.mockImplementationOnce(async (_id, body) => {
      served = { ...served, ...body, submission_due_date: "2027-01-15" } as BidListItemResponse;
      read.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      throw new TypeError("Failed to fetch");
    });
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("it is not known whether");
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(handedOn()).toMatchObject({ notice: true });
  });

  it("does not save over somebody else's change to the same detail", async () => {
    await open();
    type(/^Due date/, "2027-01-15");
    served = {
      ...SERVED,
      client_name: "Kaveri Rail",
      submission_due_at: "2027-01-12T15:00:00+05:30",
      submission_due_date: "2027-01-12",
    };
    save();
    const words = await screen.findByText(
      /The deadline was changed to 12 Jan 2027, 15:00 IST while you were here\. Nothing is saved yet\./,
    );
    expect(update).not.toHaveBeenCalled();
    expect(words.closest("[tabindex]")).toHaveFocus();
    expect(row("Deadline")).toHaveTextContent("Was 12 Jan 2027, 15:00 ISTNow 15 Jan 2027");
    // Their change to a field this person did not touch shows here too.
    expect(field(/^Client/).value).toBe("Kaveri Rail");
    expect(changing()).toHaveTextContent("one thing");

    // Having seen both, a second press saves this person's.
    aMomentLater();
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledExactlyOnceWith("b1", {
      submission_due_at: "2027-01-15T15:00:00+05:30",
    });
  });

  it("takes theirs with one press, and puts focus on what is changing now", async () => {
    await open();
    type(/^Due date/, "2027-01-15");
    served = {
      ...SERVED,
      submission_due_at: "2027-01-12T15:00:00+05:30",
      submission_due_date: "2027-01-12",
    };
    save();
    fireEvent.click(await screen.findByRole("button", { name: "Keep 12 Jan 2027" }));
    expect(field(/^Due date/).value).toBe("2027-01-12");
    expect(screen.queryByText(/while you were here/)).toBeNull();
    expect(changing()).toHaveTextContent("Nothing is changed yet");
    expect(changing()).toHaveFocus();
  });

  it("keeps what was typed when the save fails, and says why once", async () => {
    await open();
    type("Bid name", "Phase 3");
    update.mockRejectedValueOnce(new ApiError(500, null));
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "TenderOS had a problem saving this (500). Try again.",
    );
    expect(field("Bid name").value).toBe("Phase 3");
    expect(field("Bid name")).not.toHaveAttribute("readonly");
    save();
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
  });

  it("saves once for two presses, with the fields held meanwhile", async () => {
    await open();
    type("Bid name", "Phase 3");
    save();
    expect(field("Bid name")).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("button", { name: "Saving..." }));
    await waitFor(() => expect(address()).toBe("/tenders/b1"));
    expect(update).toHaveBeenCalledTimes(1);
  });
});

// The order of ending a bid, and each failure, is closeBid.test.ts's, and the
// questions' words closeWords.test.ts's.
describe("finished with this bid?", () => {
  const GOING: Partial<BidListItemResponse> = { run: run() };
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const question = (name: string) => screen.getByRole("group", { name });
  const noQuestion = () => expect(screen.queryByRole("group", { name: /this bid/i })).toBeNull();
  const onTheBid = () => waitFor(() => expect(address()).toBe("/tenders/b1"));
  const cancelWorks = () =>
    cancel.mockImplementation(async () => {
      served = { ...served, run: { ...served.run!, status: "cancelled" }, open_gate: null };
      return { status: "cancelled" } as never;
    });

  it("marks it submitted with one press when nothing is lost by it", async () => {
    await open();
    press("We already sent it in");
    noQuestion();
    await onTheBid();
    expect(update.mock.calls).toEqual([["b1", { status: "submitted" }]]);
    expect(cancel).not.toHaveBeenCalled();
    // The Bid page takes focus and says its own new line.
    expect(handedOn()).toEqual({ say: null, notice: false });
  });

  it("always asks before it withdraws, with the safe answer first and focused", async () => {
    await open();
    screen.getByRole("button", { name: "Withdraw the bid" }).focus();
    press("Withdraw the bid");
    const asked = question("Withdraw this bid?");
    expect(asked).toHaveTextContent("Everything on it stays, and you can open it again.");
    expect(
      within(asked)
        .getAllByRole("button")
        .map((one) => one.textContent),
    ).toEqual(["Keep it open", "Withdraw it"]);
    expect(within(asked).getByRole("button", { name: "Keep it open" })).toHaveFocus();
    press("Keep it open");
    noQuestion();
    expect(screen.getByRole("button", { name: "Withdraw the bid" })).toHaveFocus();
    expect(read).toHaveBeenCalledTimes(1);

    press("Withdraw the bid");
    press("Withdraw it");
    await onTheBid();
    expect(update.mock.calls).toEqual([["b1", { status: "withdrawn" }]]);
  });

  it("asks about a run that is going, cancels it, and only then sets the status", async () => {
    served = { ...SERVED, ...GOING };
    cancelWorks();
    await open();
    press("We already sent it in");
    expect(question("Mark this bid submitted?")).toHaveTextContent(
      "TenderOS is still working on it, so this cancels the run too.",
    );
    press("Mark it submitted and cancel the run");
    await onTheBid();
    expect(cancel).toHaveBeenCalledExactlyOnceWith("run-1");
    expect(update).toHaveBeenCalledExactlyOnceWith("b1", { status: "submitted" });
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]);
  });

  it("asks when something typed would be lost, a refused field too", async () => {
    await open();
    press("Withdraw the bid");
    expect(question("Withdraw this bid?")).not.toHaveTextContent("is not saved");
    press("Keep it open");

    type("Bid name", "x".repeat(352));
    press("We already sent it in");
    expect(question("Mark this bid submitted?")).toHaveTextContent(
      "What you changed above is not saved.",
    );
    expect(update).not.toHaveBeenCalled();
    press("Mark it submitted");
    await onTheBid();
    // Only the status: what was typed is lost, as the question said.
    expect(update.mock.calls).toEqual([["b1", { status: "submitted" }]]);
  });

  it("stays at the question when the run is cancelled and the bid is not withdrawn", async () => {
    served = { ...SERVED, ...SIGN_OFF };
    cancelWorks();
    await open();
    type(/^Due date/, "2027-01-15");
    expect(screen.getByText("The final check has to run again")).toBeVisible();
    press("Withdraw the bid");
    expect(question("Withdraw this bid?")).toHaveTextContent(
      "Its run is waiting at the sign-off, so this cancels the run and closes that review.",
    );
    update.mockRejectedValueOnce(new ApiError(500, null));
    press("Withdraw it and cancel the run");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The run is cancelled, but the bid is not withdrawn yet. Try again.",
    );
    // The run is known to be cancelled: the question and the warning know too,
    // and what was typed is still here.
    expect(question("Withdraw this bid?")).toHaveTextContent(
      "Everything on it stays, and you can open it again.",
    );
    expect(screen.queryByText("The final check has to run again")).toBeNull();
    expect(field(/^Due date/).value).toBe("2027-01-15");

    press("Withdraw it");
    await onTheBid();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(2);
  });

  const WHY = "Its run moved on while this was open, so this is a new question.";

  it("asks again when a run began meanwhile, says why, and has sent nothing", async () => {
    const { announce } = await open();
    served = { ...SERVED, ...GOING };
    press("We already sent it in");
    await waitFor(() =>
      expect(question("Mark this bid submitted?")).toHaveTextContent(
        "TenderOS is still working on it",
      ),
    );
    expect(question("Mark this bid submitted?")).toHaveTextContent(WHY);
    expect(screen.getByRole("button", { name: "Keep going" })).toHaveFocus();
    expect(announce.mock.calls).toEqual([[WHY]]);
    expect(cancel).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["Withdraw the bid", "Withdraw this bid?", "Withdraw it and cancel the run", "withdrawn"],
    [
      "We already sent it in",
      "Mark this bid submitted?",
      "Mark it submitted and cancel the run",
      "submitted",
    ],
  ])(
    "%s: a run that moved on makes a new question, which a double click does not answer",
    async (opener, asks, yes, status) => {
      served = { ...SERVED, ...GOING };
      cancelWorks();
      const { announce } = await open();
      screen.getByRole("button", { name: opener }).focus();
      press(opener);
      expect(question(asks)).not.toHaveTextContent(WHY);
      screen.getByRole("button", { name: yes }).focus();
      served = { ...SERVED, ...SIGN_OFF };
      press(yes);
      await waitFor(() => expect(question(asks)).toHaveTextContent("waiting at the sign-off"));
      expect(question(asks)).toHaveTextContent(WHY);
      expect(screen.getByRole("button", { name: "Keep going" })).toHaveFocus();
      expect(announce.mock.calls).toEqual([[WHY]]);

      // The second press of a double click, wherever it lands. It does not take
      // the focus from the safe button either.
      const down = () => fireEvent.mouseDown(screen.getByRole("button", { name: yes }));
      expect(down()).toBe(false);
      press(yes);
      press("Keep going");
      expect(question(asks)).toHaveTextContent(WHY);
      expect(cancel).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledTimes(2);

      aMomentLater();
      expect(down()).toBe(true);
      press("Keep going");
      noQuestion();
      // Closed from inside, it gives focus back to the button that asked.
      expect(screen.getByRole("button", { name: opener })).toHaveFocus();
      // Asked from the start, it is not a new question any more.
      press(opener);
      expect(question(asks)).not.toHaveTextContent(WHY);
      press(yes);
      await onTheBid();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(update.mock.calls).toEqual([["b1", { status }]]);
    },
  );

  it("is a new question too when the cancel failed and the run had moved on", async () => {
    served = { ...SERVED, ...GOING };
    const { announce } = await open();
    press("Withdraw the bid");
    cancel.mockImplementationOnce(async () => {
      served = { ...SERVED, ...SIGN_OFF };
      throw new ApiError(500, null);
    });
    press("Withdraw it and cancel the run");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "TenderOS could not cancel the run just now, so the bid is not withdrawn. Try again.",
    );
    expect(question("Withdraw this bid?")).toHaveTextContent("waiting at the sign-off");
    expect(question("Withdraw this bid?")).toHaveTextContent(WHY);
    expect(announce).toHaveBeenCalledExactlyOnceWith(WHY);
    press("Withdraw it and cancel the run");
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("is the same question when the cancel failed and the run is where it was", async () => {
    served = { ...SERVED, ...GOING };
    const { announce } = await open();
    press("Withdraw the bid");
    cancel.mockRejectedValueOnce(new ApiError(500, null));
    press("Withdraw it and cancel the run");
    await screen.findByRole("alert");
    expect(question("Withdraw this bid?")).not.toHaveTextContent(WHY);
    expect(announce).not.toHaveBeenCalled();
  });

  it("opens the bid when somebody else has marked it, and overwrites nothing", async () => {
    await open();
    served = { ...SERVED, status: "won" };
    press("We already sent it in");
    await onTheBid();
    expect(update).not.toHaveBeenCalled();
  });

  it("holds the form and both buttons while it works", async () => {
    let answer = () => {};
    update.mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve(SERVED as never))),
    );
    await open();
    press("We already sent it in");
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(field("Bid name")).toHaveAttribute("readonly");
    press("Marking it submitted");
    press("Withdraw the bid");
    noQuestion();
    save();
    expect(update).toHaveBeenCalledTimes(1);
    answer();
    await onTheBid();
  });

  it("is not there on a bid that is closed, whose details can still be edited", async () => {
    served = { ...SERVED, status: "lost" };
    await open();
    expect(screen.queryByText("Finished with this bid?")).toBeNull();
    expect(field("Bid name")).toBeVisible();
  });
});

describe("who it opens for", () => {
  it("tells a person who may not edit who can, with no form", async () => {
    await open({ actions: ["upload_client_docs"] });
    expect(
      await screen.findByText(
        "Your role in Konark Infra Systems cannot edit a bid. Only a bid manager or an admin can.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: SERVED.name })).toBeVisible();
  });

  it("says so for a bid that is not here, or could not be read", async () => {
    read.mockRejectedValueOnce(new ApiError(404, null));
    await open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This bid is not here");
    cleanup();

    read.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "This bid could not be opened",
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByLabelText("Bid name")).toBeVisible();
    expect(cancel).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import type { BidListItemResponse, RunStep } from "../api/client";
import { readForm } from "../bidform/bidForm";
import type { BidForm } from "../bidform/bidForm";
import { DECIDER, bid, complianceGate, outcome, run } from "../home/testBids";
import {
  bodyOf,
  changesOf,
  formOf,
  putBack,
  settle,
  storedDetails,
  warningFor,
} from "./bidChanges";

// What Edit details counts as a change, what it sends, what it does when
// somebody else was there first, and which warning a change brings. Every bid
// is made up. The suite runs in UTC, so a day read through the computer's zone
// would be a day out here.

const STORED: Partial<BidListItemResponse> = {
  name: "Signalling and telecom works",
  client_name: "Kaveri Metro",
  tender_number: "KM/14",
  submission_due_at: "2027-01-08T15:00:00+05:30",
  submission_due_date: "2027-01-08",
  due_time_set: true,
  estimated_value: "960000000.00",
};
const stored = (over: Partial<BidListItemResponse> = {}) => bid({ id: "b1", ...STORED, ...over });

const typed = (form: BidForm, halfTyped = false) => ({ read: readForm(form), halfTyped });
const over = (from: BidListItemResponse, change: Partial<BidForm>): BidForm => ({
  ...formOf(from),
  ...change,
});
const changes = (from: BidListItemResponse, change: Partial<BidForm>, halfTyped = false) =>
  changesOf(storedDetails(from), typed(over(from, change), halfTyped));

describe("the stored bid as the form's texts", () => {
  it("fills each field from what is stored, the time in India's own clock", () => {
    expect(formOf(stored())).toEqual({
      name: "Signalling and telecom works",
      client: "Kaveri Metro",
      tenderNumber: "KM/14",
      date: "2027-01-08",
      time: "15:00",
      value: "96,00,00,000",
    });
  });

  it("leaves the time empty for a deadline given as a date alone", () => {
    const form = formOf(
      stored({ submission_due_at: "2027-01-08T23:59:59+05:30", due_time_set: false }),
    );
    expect(form).toMatchObject({ date: "2027-01-08", time: "" });
  });

  it("keeps the India day of a deadline just after midnight there", () => {
    const form = formOf(
      stored({
        submission_due_at: "2027-01-09T00:01:00+05:30",
        submission_due_date: "2027-01-09",
      }),
    );
    expect(form).toMatchObject({ date: "2027-01-09", time: "00:01" });
  });

  it("shows paise only when there are any, and empty fields for nothing", () => {
    expect(formOf(stored({ estimated_value: "1250000.50" })).value).toBe("12,50,000.50");
    expect(formOf(bid({ name: "A" }))).toEqual({
      name: "A",
      client: "",
      tenderNumber: "",
      date: "",
      time: "",
      value: "",
    });
  });
});

describe("what is a change", () => {
  it("is nothing on a form nobody touched, whatever is stored in it", () => {
    for (const one of [
      stored(),
      stored({ name: "Two\nlines" }),
      stored({ name: "x".repeat(400) }),
      stored({ client_name: "Tab\there" }),
      stored({ submission_due_at: "2027-01-08T23:59:59+05:30", due_time_set: false }),
      // Seconds are not kept by the form, and are no change either.
      stored({ submission_due_at: "2027-01-08T15:00:30+05:30" }),
      bid({ name: "Nothing else" }),
    ]) {
      expect(changes(one, {})).toEqual([]);
    }
  });

  it("goes by how a field reads, not by its text", () => {
    expect(changes(stored(), { value: "96 crore" })).toEqual([]);
    expect(changes(stored(), { name: "  Signalling and telecom works " })).toEqual([]);
    expect(changes(stored(), { client: " Kaveri Metro" })).toEqual([]);
  });

  it.each([
    ["name", { name: "New name" }, "Signalling and telecom works", "New name", "name"],
    ["client", { client: "Someone else" }, "Kaveri Metro", "Someone else", "client_name"],
    ["client", { client: "  " }, "Kaveri Metro", null, "client_name"],
    ["number", { tenderNumber: "KM/15" }, "KM/14", "KM/15", "tender_number"],
    ["number", { tenderNumber: "" }, "KM/14", null, "tender_number"],
    [
      "due",
      { date: "2027-01-15" },
      "2027-01-08T15:00:00+05:30",
      "2027-01-15T15:00:00+05:30",
      "submission_due_at",
    ],
    ["due", { time: "" }, "2027-01-08T15:00:00+05:30", "2027-01-08", "submission_due_at"],
    ["due", { date: "", time: "" }, "2027-01-08T15:00:00+05:30", null, "submission_due_at"],
    ["value", { value: "1 crore" }, "960000000.00", "10000000.00", "estimated_value"],
    ["value", { value: "" }, "960000000.00", null, "estimated_value"],
  ] as const)("counts a changed %s, and sends only that", (key, change, was, now, field) => {
    const found = changes(stored(), change);
    expect(found).toEqual([{ key, was, now }]);
    // Exactly one field in the body: a colleague's change to another one stands.
    expect(bodyOf(found)).toEqual({ [field]: now });
  });

  it("does not count a field that is refused, or half typed", () => {
    expect(changes(stored(), { name: "" })).toEqual([]);
    expect(changes(stored(), { name: "x".repeat(301) })).toEqual([]);
    expect(changes(stored(), { client: "x".repeat(301) })).toEqual([]);
    expect(changes(stored(), { date: "0002-01-15" })).toEqual([]);
    expect(changes(stored(), { date: "" })).toEqual([]);
    expect(changes(stored(), { value: "96 crores or so" })).toEqual([]);
    // The browser gives no text for a date with only its day typed.
    expect(changes(stored(), { date: "", time: "" }, true)).toEqual([]);
    // Another field is still counted beside it.
    expect(changes(stored(), { name: "", value: "1 crore" }).map(({ key }) => key)).toEqual([
      "value",
    ]);
  });
});

describe("somebody else, meanwhile", () => {
  const settled = (latest: Partial<BidListItemResponse>, change: Partial<BidForm>) => {
    const opened = stored();
    const form = over(opened, change);
    return settle(opened, form, typed(form), stored(latest));
  };

  it("goes on when nothing moved", () => {
    const { changes: left, conflicts, form } = settled({}, { name: "New name" });
    expect(conflicts).toEqual([]);
    expect(left).toEqual([{ key: "name", was: "Signalling and telecom works", now: "New name" }]);
    expect(form.name).toBe("New name");
  });

  it("stops when the same detail moved, with both values", () => {
    const result = settled(
      { submission_due_at: "2027-01-12T15:00:00+05:30", submission_due_date: "2027-01-12" },
      { date: "2027-01-15" },
    );
    expect(result.conflicts).toEqual([
      { key: "due", theirs: "2027-01-12T15:00:00+05:30", mine: "2027-01-15T15:00:00+05:30" },
    ]);
    // Counted against theirs from now on, with what this person typed kept.
    expect(result.changes).toEqual([
      { key: "due", was: "2027-01-12T15:00:00+05:30", now: "2027-01-15T15:00:00+05:30" },
    ]);
    expect(result.form).toMatchObject({ date: "2027-01-15", time: "15:00" });
  });

  it("takes their change to another detail, and still saves this one", () => {
    const result = settled({ client_name: "Kaveri Rail" }, { name: "New name" });
    expect(result.conflicts).toEqual([]);
    expect(result.form).toMatchObject({ client: "Kaveri Rail", name: "New name" });
    expect(bodyOf(result.changes)).toEqual({ name: "New name" });
  });

  it("drops a change they have already made", () => {
    const result = settled(
      { name: "New name", estimated_value: "10000000.00" },
      { name: "New name", value: "2 crore" },
    );
    expect(result.changes.map(({ key }) => key)).toEqual(["value"]);
    expect(result.conflicts).toEqual([
      { key: "value", theirs: "10000000.00", mine: "20000000.00" },
    ]);
  });

  it("puts one detail back to what is stored, and only that one", () => {
    const now = stored({
      submission_due_at: "2027-01-12T10:00:00+05:30",
      submission_due_date: "2027-01-12",
    });
    const form = over(stored(), { date: "2027-01-15", name: "New name" });
    expect(putBack(form, now, "due")).toEqual({ ...form, date: "2027-01-12", time: "10:00" });
    expect(putBack(form, now, "number")).toEqual(form);
  });
});

describe("what a change does to the final check and the pack", () => {
  const NEW_DAY = { date: "2027-01-15" };
  const NEW_TIME = { time: "17:00" };
  const NEW_NAME = { name: "New name" };
  const VALUE_CLIENT_NUMBER = { value: "1 crore", client: "X", tenderNumber: "KM/15" };

  const at = (step: RunStep, over: Partial<BidListItemResponse> = {}) =>
    stored({
      run: run({ step, status: step.startsWith("awaiting_") ? "waiting_for_human" : "running" }),
      ...over,
    });
  const warn = (one: BidListItemResponse, change: Partial<BidForm>, myId: string | null = "me") =>
    warningFor(one, changes(one, change), myId);

  const signOff = (deciders = [DECIDER]) =>
    at("awaiting_final_approval", {
      open_gate: {
        gate_id: "g",
        gate_type: "final_readiness",
        requested_at: "2027-01-05T05:00:00Z",
        deciders,
        can_decide: false,
        summary: { ready: true, blocker_count: 0, counts: null },
      },
    });

  it("says nothing before the final check, and while a draft is revised", () => {
    for (const step of [
      "awaiting_commercial_approval",
      "awaiting_compliance_review",
      "awaiting_cost_budget_review",
      "awaiting_requirement_review",
      "awaiting_resource_selection",
      "drafting",
      "extracting_requirements",
      "planning",
      "running_specialists",
    ] as const) {
      expect(warn(at(step), NEW_DAY)).toBeNull();
      // Revising: phase 3, and one of the steps before the check.
      expect(warn(at(step, { phase: { number: 3, label: "Submission" } }), NEW_DAY)).toBeNull();
    }
    expect(warn(stored(), NEW_DAY)).toBeNull();
  });

  it.each(["projecting_graph", "red_teaming"] as const)(
    "says at %s that the check may not count it",
    (step) => {
      expect(warn(at(step), NEW_DAY)).toEqual({ kind: "check_running" });
      expect(warn(at(step), NEW_NAME)).toEqual({ kind: "check_running" });
      expect(warn(at(step), NEW_TIME)).toBeNull();
      expect(warn(at(step), VALUE_CLIENT_NUMBER)).toBeNull();
    },
  );

  it.each([
    "awaiting_final_approval",
    "awaiting_finding_resolution",
    "generating_readiness",
  ] as const)("says at %s that the check has to run again", (step) => {
    expect(warn(at(step), NEW_DAY)).toEqual({
      kind: "check_again",
      because: "due",
      signOffWith: null,
    });
    expect(warn(at(step), { date: "", time: "" })).toMatchObject({ because: "due_cleared" });
    expect(warn(at(step), NEW_NAME)).toMatchObject({ because: "name" });
    expect(warn(at(step), { ...NEW_NAME, ...NEW_DAY })).toMatchObject({ because: "due" });
    expect(warn(at(step), NEW_TIME)).toBeNull();
    // Dropping the time keeps the day.
    expect(warn(at(step), { time: "" })).toBeNull();
    expect(warn(at(step), VALUE_CLIENT_NUMBER)).toBeNull();
  });

  it("counts a deadline given for the first time as a new day", () => {
    const none = at("awaiting_final_approval", {
      submission_due_at: null,
      submission_due_date: null,
      due_time_set: false,
    });
    expect(warn(none, NEW_DAY)).toMatchObject({ kind: "check_again", because: "due" });
  });

  it("names one or two people who have the sign-off open, and no more", () => {
    const dev = { user_id: "u3", display_name: "Dev Kapoor", role: "admin" };
    const pat = { user_id: "u4", display_name: "Pat Rao", role: "admin" };
    const who = (deciders: (typeof DECIDER)[], myId = "me") =>
      warn(signOff(deciders), NEW_DAY, myId);
    expect(who([DECIDER])).toMatchObject({ signOffWith: "Meera Iyer" });
    expect(who([DECIDER, dev])).toMatchObject({ signOffWith: "Meera Iyer and Dev Kapoor" });
    expect(who([DECIDER, dev], "u3")).toMatchObject({ signOffWith: "you and Meera Iyer" });
    expect(who([DECIDER], "u2")).toMatchObject({ signOffWith: "you" });
    expect(who([DECIDER, dev, pat])).toMatchObject({ signOffWith: null });
    expect(who([])).toMatchObject({ signOffWith: null });
    // Another review is not the sign-off, whoever can decide it.
    const other = at("awaiting_finding_resolution", { open_gate: complianceGate() });
    expect(warn(other, NEW_DAY)).toMatchObject({ signOffWith: null });
  });

  it("says nothing once the run has ended without a sign-off", () => {
    for (const kind of ["cancelled", "failed", "stopped"] as const) {
      const ended = at("awaiting_final_approval", {
        run: run({ step: "awaiting_final_approval", status: kind }),
        outcome: outcome(kind),
      });
      expect(warn(ended, NEW_DAY)).toBeNull();
    }
  });

  it("speaks of the pack after a sign-off, for the name and the number alone", () => {
    const signed = (over: Partial<BidListItemResponse> = {}) =>
      at("awaiting_final_approval", {
        run: run({ step: "awaiting_final_approval", status: "completed" }),
        outcome: outcome("signed_off"),
        ...over,
      });
    expect(warn(signed(), NEW_NAME)).toEqual({ kind: "pack_differs", what: "name" });
    expect(warn(signed(), { tenderNumber: "" })).toEqual({ kind: "pack_differs", what: "number" });
    expect(warn(signed(), { ...NEW_NAME, tenderNumber: "KM/15" })).toEqual({
      kind: "pack_differs",
      what: "both",
    });
    expect(warn(signed(), { ...NEW_DAY, client: "X", value: "1 crore" })).toBeNull();
    expect(warn(signed({ status: "submitted" }), NEW_NAME)).toBeNull();
  });

  it("says nothing on a closed bid, whatever its run does", () => {
    expect(warn(at("awaiting_final_approval", { status: "won" }), NEW_DAY)).toBeNull();
    expect(warn(at("red_teaming", { status: "withdrawn" }), NEW_DAY)).toBeNull();
  });
});

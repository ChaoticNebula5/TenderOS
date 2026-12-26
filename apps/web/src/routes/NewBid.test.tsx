import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, createTender, listRolePermissions } from "../api/client";
import type { MeResponse, TenderCreateRequest, TenderResponse } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { actionsOf } from "../home/testBids";
import { ROLE_TABLE } from "../organisation/testServer";
import { AnnounceContext } from "../shell/announce";
import { UploadsContext } from "../uploads/uploadsContext";
import type { Uploads } from "../uploads/uploadsContext";
import { NewBid } from "./NewBid";

// New bid, as a person meets it: what stops the form, what is read back, the
// files held, the order of creating, and what stays when creating fails. The
// api is mocked at createTender, so each test sees the body and the key a try
// carries. Every name, amount and file is made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, createTender: vi.fn(), listRolePermissions: vi.fn() };
});

const create = vi.mocked(createTender);

// Monday 30 Nov 2026, 14:00 IST. Only the date is held; timers run as usual.
const NOW = new Date("2026-11-30T08:30:00Z");

function Address() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="address">{location.pathname}</output>
      <button type="button" onClick={() => navigate(-1)}>
        test: back
      </button>
    </>
  );
}

type Role = Parameters<typeof actionsOf>[0];

function uploadsWith(add: Uploads["add"] = vi.fn()): Uploads {
  return {
    batches: [],
    onCard: new Set(),
    add,
    replace: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    show: vi.fn(() => () => {}),
    drag: null,
  };
}

function renderNewBid({
  role = "bid_manager" as Role,
  me,
  add = vi.fn(),
  announce = vi.fn(),
}: {
  role?: Role;
  me?: MeResponse;
  add?: Uploads["add"];
  announce?: (words: string) => void;
} = {}) {
  const who =
    me ??
    person({}, [membership({ organization_name: "Kaveri Infra", role, actions: actionsOf(role) })]);
  const view = render(
    <MemoryRouter initialEntries={["/bids", "/tenders/new"]} initialIndex={1}>
      <AuthContext.Provider
        value={{
          meResponse: who,
          organizationId: "org-1",
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <AnnounceContext.Provider value={announce}>
          <UploadsContext.Provider value={uploadsWith(add)}>
            <Routes>
              <Route path="/tenders/new" element={<NewBid />} />
              <Route path="*" element={null} />
            </Routes>
            <Address />
          </UploadsContext.Provider>
        </AnnounceContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  return { ...view, add, announce };
}

// The api's answer to a create: the body's facts on a new bid.
function created(body: TenderCreateRequest, id = "bid-9"): TenderResponse {
  return {
    id,
    organization_id: "org-1",
    name: body.name,
    client_name: body.client_name ?? null,
    status: "created",
    state_version: 1,
    created_by: "u1",
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
  };
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const address = () => screen.getByLabelText("address").textContent;
const chooser = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>("input[type=file]")!;
const choose = (container: HTMLElement, files: File[]) =>
  fireEvent.change(chooser(container), { target: { files } });

const pdf = (name: string, body = "%PDF-1.7 made up") => new File([body], name);
const rfp = pdf("rfp volume 1.pdf");
const scope = pdf("scope of work.docx");
const boq = pdf("bill of quantities.xlsx");
const photo = pdf("site photo.png");

const VALUE = "Estimated value in rupees (optional)";
const DATE = "Due date (optional)";
const TIME = "Time, IST (optional)";
const SIX_FIELDS = ["Bid name", "Client (optional)", "Tender number (optional)", DATE, TIME, VALUE];

// The start of each sentence a value is refused with (newbid/bidValue.ts).
const ANY_REFUSAL =
  /The commas are not where|could not read this as an amount|finer than a paisa|more than TenderOS can hold/;
const COMMAS =
  "The commas are not where an amount has them. Write it like 3,84,00,000, or leave the commas out.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  // Reset, not only cleared: an answer a failed test queued and never used
  // would otherwise go to the next test.
  create.mockReset();
  create.mockImplementation(async (_org, body) => created(body));
  vi.mocked(listRolePermissions).mockResolvedValue(ROLE_TABLE);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("New bid: the form", () => {
  it("is titled New bid, and only the name is not marked optional", () => {
    renderNewBid();
    expect(screen.getByRole("heading", { level: 1, name: "New bid" })).toBeInTheDocument();
    expect(screen.getAllByRole("textbox").map((box) => box.getAttribute("placeholder"))).toEqual([
      "What your team will call it",
      "Who issued the tender",
      "As on the notice",
      "38.4 crore, 50 lakh or 3,84,00,000",
    ]);
    for (const label of ["Client (optional)", "Tender number (optional)", DATE, TIME, VALUE]) {
      expect(field(label)).toBeInTheDocument();
    }
    expect(field("Bid name")).toBeInTheDocument();
    expect(field(DATE).type).toBe("date");
    expect(field(TIME).type).toBe("time");
    // Typed as text: "38.4 crore" is not a number a number field would take.
    expect(field(VALUE).type).toBe("text");
  });

  it("sets the name's field apart as the bid's title", () => {
    renderNewBid();
    expect(field("Bid name").closest(".bid-fields__name")).not.toBeNull();
    expect(field("Client (optional)").closest(".bid-fields__name")).toBeNull();
  });

  it("refuses a blank name itself, beside the field, and sends nothing", async () => {
    renderNewBid();
    type("Bid name", "   ");
    fireEvent.click(button("Create bid"));
    expect(field("Bid name")).toHaveAccessibleDescription("Give the bid a name.");
    expect(field("Bid name")).toHaveAttribute("aria-invalid", "true");
    expect(field("Bid name")).toHaveFocus();
    expect(create).not.toHaveBeenCalled();
    expect(address()).toBe("/tenders/new");

    // The message goes as soon as there is a name.
    type("Bid name", "Port operations platform");
    expect(field("Bid name")).not.toHaveAttribute("aria-invalid");
  });

  it("refuses a name and a client that are too long, sends nothing, and cuts nothing", async () => {
    renderNewBid();
    const long = "Port operations platform ".repeat(13).trim(); // 324 characters
    type("Bid name", long);
    type("Client (optional)", long);
    // Not while it is typed.
    expect(field("Bid name")).not.toHaveAttribute("aria-invalid");
    fireEvent.click(button("Create bid"));
    expect(field("Bid name")).toHaveAccessibleDescription(
      "A bid's name can be up to 300 characters. This is 324.",
    );
    expect(field("Bid name")).toHaveFocus();
    expect(field("Client (optional)")).toHaveAccessibleDescription(
      "A client's name can be up to 300 characters. This is 324.",
    );
    expect(field("Bid name")).toHaveValue(long);
    expect(field("Client (optional)")).toHaveValue(long);
    // No field stops the typing or the pasting short.
    expect(field("Bid name")).not.toHaveAttribute("maxlength");
    expect(field("Client (optional)")).not.toHaveAttribute("maxlength");
    expect(create).not.toHaveBeenCalled();

    type("Bid name", "Port operations platform");
    expect(field("Bid name")).not.toHaveAttribute("aria-invalid");
    type("Client (optional)", "Kaveri Port Trust");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
  });

  it("does not say a field is wrong before the form is sent or the field is left", () => {
    renderNewBid();
    type(VALUE, "38,4 crore");
    expect(field("Bid name")).not.toHaveAttribute("aria-invalid");
    expect(field(VALUE)).not.toHaveAttribute("aria-invalid");
  });

  it("sends the name alone, and opens the bid in place of this page", async () => {
    renderNewBid();
    type("Bid name", "  Port operations platform ");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-9"));
    expect(create).toHaveBeenCalledExactlyOnceWith(
      "org-1",
      {
        name: "Port operations platform",
        client_name: null,
        tender_number: null,
        estimated_value: null,
        submission_due_at: null,
      },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    );
    // Back from the bid goes to where the person was before New bid.
    fireEvent.click(button("test: back"));
    expect(address()).toBe("/bids");
  });

  it("sends every fact: the value as the api's text, the due in IST", async () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    type("Client (optional)", " Kaveri Port Trust ");
    type("Tender number (optional)", " KPT/2026/114 ");
    type(DATE, "2026-12-31");
    type(TIME, "15:00");
    type(VALUE, "38.4 crore");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][1]).toEqual({
      name: "Port operations platform",
      client_name: "Kaveri Port Trust",
      tender_number: "KPT/2026/114",
      estimated_value: "384000000.00",
      submission_due_at: "2026-12-31T15:00:00+05:30",
    });
  });

  it("is sent by Enter in a field, with no pointer", async () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    fireEvent.submit(field("Bid name").closest("form")!);
    await waitFor(() => expect(address()).toBe("/tenders/bid-9"));
  });

  it("has Cancel as a link to Home", () => {
    renderNewBid();
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/");
  });
});

describe("New bid: what is read back", () => {
  it("reads the value back in figures and in words as it is typed", () => {
    renderNewBid();
    type(VALUE, "38.4 crore");
    expect(field(VALUE)).toHaveAccessibleDescription(
      "₹38,40,00,000 thirty-eight crore forty lakh rupees",
    );
    const figure = screen.getByText("₹38,40,00,000");
    expect(figure).toHaveClass("bid-fields__figure", { exact: true });
    expect(field(VALUE)).not.toHaveAttribute("aria-invalid");
  });

  it("reads the date back as days left, with the date in full", () => {
    renderNewBid();
    type(DATE, "2026-12-31");
    expect(field(DATE)).toHaveAccessibleDescription(
      "31 days from now Thursday, 31 Dec 2026, time not set",
    );
    type(TIME, "15:00");
    expect(field(DATE)).toHaveAccessibleDescription(
      "31 days from now Thursday, 31 Dec 2026, 15:00 IST",
    );
    // The read-back belongs to the time too.
    expect(field(TIME)).toHaveAccessibleDescription(
      "31 days from now Thursday, 31 Dec 2026, 15:00 IST",
    );
  });

  it("sets a near date and one due today in ink, and one already passed in alarm", async () => {
    const { container } = renderNewBid();
    // Under the fields: the preview's row says "Due today" too.
    const details = within(container.querySelector<HTMLElement>(".bid-fields")!);
    type(DATE, "2026-12-02");
    expect(details.getByText("2 days from now")).toHaveClass("bid-fields__figure", { exact: true });
    type(DATE, "2026-11-30");
    expect(details.getByText("Due today")).toHaveClass("bid-fields__figure", { exact: true });
    type(DATE, "2026-11-29");
    // The colour is the class's (newbid/newBidLook.test.ts).
    expect(details.getByText("Already passed")).toHaveClass(
      "bid-fields__figure bid-fields__figure--passed",
      { exact: true },
    );
    // The date beside it is not in alarm, and the field is not marked wrong.
    expect(details.getByText(/The bid can still be created\.$/)).toHaveClass("bid-fields__full", {
      exact: true,
    });
    expect(field(DATE)).not.toHaveAttribute("aria-invalid");

    // A date already passed does not stop the form.
    type("Bid name", "A late record");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][1].submission_due_at).toBe("2026-11-29");
  });

  // An amount is not wrong while it is still being written: "3,84,0" is on
  // its way to "3,84,00,000". Nothing is refused until the field is left or
  // the form is sent, and nothing under the field moves in between.
  it.each(["3,84,00,000", "38.4 crore", "₹ 3,84,00,000/-"])(
    "shows no refusal at any key while %s is typed",
    (amount) => {
      renderNewBid();
      for (let keys = 1; keys <= amount.length; keys += 1) {
        const soFar = amount.slice(0, keys);
        type(VALUE, soFar);
        expect(field(VALUE), soFar).not.toHaveAttribute("aria-invalid");
        expect(screen.queryByText(ANY_REFUSAL), soFar).toBeNull();
      }
      expect(field(VALUE)).toHaveAccessibleDescription(/^₹[0-9,]+ [a-z -]+ rupees$/);
    },
  );

  it("reads back what can be read so far, and keeps an empty line of the figure's height when it cannot", () => {
    const { container } = renderNewBid();
    const kept = () => container.querySelector('.bid-fields__said[aria-hidden="true"]');
    // No text, no line.
    expect(kept()).toBeNull();

    type(VALUE, "3");
    expect(field(VALUE)).toHaveAccessibleDescription("₹3 three rupees");
    expect(kept()).toBeNull();

    // "3," cannot be read yet. Nothing is said, the field is described by
    // nothing, and the line under it is held open by an empty figure.
    type(VALUE, "3,");
    expect(field(VALUE)).not.toHaveAttribute("aria-describedby");
    expect(kept()).not.toBeNull();
    expect(kept()).not.toHaveAttribute("id");
    expect(kept()!.textContent!.trim()).toBe("");
    expect(kept()!.querySelector(".bid-fields__figure")).not.toBeNull();

    type(VALUE, "3,840");
    expect(field(VALUE)).toHaveAccessibleDescription(
      "₹3,840 three thousand eight hundred forty rupees",
    );
    expect(kept()).toBeNull();

    type(VALUE, "");
    expect(kept()).toBeNull();
    expect(field(VALUE)).not.toHaveAttribute("aria-describedby");
  });

  it("says what is wrong with a value once the field is left, as the field's error", () => {
    const { container, announce } = renderNewBid();
    type(VALUE, "38,4 crore");
    expect(screen.queryByText(COMMAS)).toBeNull();

    fireEvent.blur(field(VALUE));
    expect(field(VALUE)).toHaveAttribute("aria-invalid", "true");
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);
    expect(screen.getByText(COMMAS).closest(".form-field__error")).not.toBeNull();
    expect(announce).toHaveBeenCalledExactlyOnceWith(COMMAS);
    // The error has the line: no empty one is kept under it.
    expect(container.querySelector('.bid-fields__said[aria-hidden="true"]')).toBeNull();
  });

  it("says what is wrong with a value still being typed when the form is sent", () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    type(VALUE, "3,84,0");
    expect(screen.queryByText(COMMAS)).toBeNull();
    fireEvent.click(button("Create bid"));
    expect(create).not.toHaveBeenCalled();
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);
    expect(field(VALUE)).toHaveFocus();
  });

  it("keeps a refusal that is showing until the amount can be read, and shows no new one while it is typed", () => {
    renderNewBid();
    type(VALUE, "3,84,0");
    fireEvent.blur(field(VALUE));
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);

    // Still not an amount: the sentence stays as it is, whatever is wrong now.
    type(VALUE, "3,84,00");
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);
    type(VALUE, "3,84,00 or so");
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);
    expect(field(VALUE)).toHaveAttribute("aria-invalid", "true");

    // It can be read: the refusal goes, and what was understood takes its place.
    type(VALUE, "3,84,00,000");
    expect(field(VALUE)).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(ANY_REFUSAL)).toBeNull();
    expect(field(VALUE)).toHaveAccessibleDescription(
      "₹3,84,00,000 three crore eighty-four lakh rupees",
    );

    // Typed on from there, it is not refused again until the field is left.
    type(VALUE, "3,84,00,0000");
    expect(field(VALUE)).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(ANY_REFUSAL)).toBeNull();
    fireEvent.blur(field(VALUE));
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);
  });

  it("says what is wrong now when the field is left again, and nothing once it is emptied", () => {
    renderNewBid();
    type(VALUE, "3,84,0");
    fireEvent.blur(field(VALUE));
    type(VALUE, "about 4 crore");
    expect(field(VALUE)).toHaveAccessibleDescription(COMMAS);
    fireEvent.blur(field(VALUE));
    expect(field(VALUE)).toHaveAccessibleDescription(
      /^TenderOS could not read this as an amount\./,
    );
    expect(screen.queryByText(COMMAS)).toBeNull();

    type(VALUE, "");
    expect(field(VALUE)).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(ANY_REFUSAL)).toBeNull();
  });

  it.each([
    ["38,4 crore", /^The commas are not where an amount has them\./],
    ["0.005", /^This is finer than a paisa\./],
    ["100000000000000", /^This is more than TenderOS can hold\./],
    ["about 4 crore", /^TenderOS could not read this as an amount\./],
  ])("does not send a value of %s: it says why and goes to the field", (typed, reason) => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    type(VALUE, typed);
    fireEvent.click(button("Create bid"));
    expect(create).not.toHaveBeenCalled();
    expect(field(VALUE)).toHaveFocus();
    expect(field(VALUE)).toHaveAttribute("aria-invalid", "true");
    expect(field(VALUE).getAttribute("aria-describedby")).not.toBeNull();
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it("tells a screen reader what was understood once the field is left, once", () => {
    const { announce } = renderNewBid();
    type(VALUE, "50 lakh");
    fireEvent.blur(field(VALUE));
    fireEvent.blur(field(VALUE));
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "Estimated value read as ₹50,00,000, fifty lakh rupees.",
    );

    type(DATE, "2026-12-31");
    // From the date to the time is not leaving them.
    fireEvent.blur(field(DATE), { relatedTarget: field(TIME) });
    expect(announce).toHaveBeenCalledTimes(1);
    fireEvent.blur(field(TIME));
    expect(announce).toHaveBeenLastCalledWith(
      "Due date read as 31 days from now, Thursday, 31 Dec 2026, time not set.",
    );
  });

  it("asks for the date when only a time is given, and stops the form on it", () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    type(TIME, "15:00");
    expect(screen.getByText("Add the date for this time.")).toHaveClass("bid-fields__said", {
      exact: true,
    });
    fireEvent.click(button("Create bid"));
    expect(create).not.toHaveBeenCalled();
    expect(field(DATE)).toHaveFocus();
    expect(field(DATE)).toHaveAccessibleDescription(
      "Add the date for this time, or clear the time.",
    );
  });

  it("keeps the time when the date is cleared", () => {
    renderNewBid();
    type(DATE, "2026-12-31");
    type(TIME, "15:00");
    type(DATE, "");
    expect(field(TIME).value).toBe("15:00");
  });

  // A date field with only some of its parts typed gives no text at all, so
  // it would be dropped without a word. The browser is asked instead.
  it("does not send a date that is only half typed", () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    Object.defineProperty(field(DATE), "validity", {
      configurable: true,
      value: { badInput: true },
    });
    fireEvent.click(button("Create bid"));
    expect(create).not.toHaveBeenCalled();
    expect(field(DATE)).toHaveFocus();
    expect(field(DATE)).toHaveAccessibleDescription(
      "This date is not complete. Give the day, the month and all four digits of the year, or clear it.",
    );
  });

  it("does not send a year still being typed", () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    type(DATE, "0002-12-31");
    expect(screen.queryByText(/from now|passed/)).toBeNull();
    fireEvent.click(button("Create bid"));
    expect(create).not.toHaveBeenCalled();
    expect(field(DATE)).toHaveAttribute("aria-invalid", "true");
  });

  it("goes to the first field that is wrong, in the page's order", () => {
    renderNewBid();
    type(VALUE, "38,4 crore");
    type(TIME, "15:00");
    fireEvent.click(button("Create bid"));
    expect(field("Bid name")).toHaveFocus();
    expect(field(DATE)).toHaveAttribute("aria-invalid", "true");
    expect(field(VALUE)).toHaveAttribute("aria-invalid", "true");
  });
});

describe("New bid: the preview", () => {
  const preview = () => screen.getByRole("group", { name: "How it will look on Home" });

  it("is the row Home will show, filled in as the fields are", () => {
    renderNewBid();
    expect(within(preview()).getByText("Bid name")).toHaveClass("bid-row__name--none");
    expect(preview()).toHaveTextContent("value not set");
    expect(preview()).toHaveTextContent("No deadline set");

    type("Bid name", "Port operations platform");
    type("Client (optional)", "Kaveri Port Trust");
    type(VALUE, "38.4 crore");
    type(DATE, "2026-12-31");
    type(TIME, "15:00");
    expect(within(preview()).getByText("Port operations platform")).toHaveClass("bid-row__name", {
      exact: true,
    });
    expect(preview()).toHaveTextContent("Kaveri Port Trust · ₹38.4 crore");
    expect(preview()).toHaveTextContent("31 days");
    expect(preview()).toHaveTextContent("31 Dec, 15:00");
    // No documents yet, for a person who may add them.
    expect(preview()).toHaveTextContent("Needs you");
    expect(preview()).toHaveTextContent("Add the tender documents");
  });

  it("is not a link, and holds nothing that takes focus", () => {
    renderNewBid();
    type("Bid name", "Port operations platform");
    expect(within(preview()).queryByRole("link")).toBeNull();
    expect(preview().querySelector("a, button, input, [tabindex]")).toBeNull();
  });

  it("counts the files that will be sent as the bid's documents", () => {
    const { container } = renderNewBid();
    choose(container, [rfp, photo, scope]);
    expect(preview()).toHaveTextContent("Preparing the files, 0 of 2 done");
  });

  it("leaves out a value that would not be sent", () => {
    renderNewBid();
    type(VALUE, "38,4 crore");
    expect(preview()).toHaveTextContent("value not set");
  });
});

describe("New bid: the documents", () => {
  const docs = () => screen.getByRole("group", { name: "Tender documents (optional)" });
  const lines = () => within(docs()).queryAllByRole("listitem");

  it("offers the drop zone, and says the files are sent once the bid is created", () => {
    renderNewBid();
    expect(docs()).toHaveTextContent("Drop the tender documents here");
    expect(docs()).toHaveTextContent("They are sent once the bid is created.");
    expect(lines()).toEqual([]);
    expect(button("Create bid")).toBeInTheDocument();
  });

  it("holds each file with its size and a Remove, and sends none", () => {
    const { container, add } = renderNewBid();
    choose(container, [rfp, scope]);
    choose(container, [boq]);
    expect(lines().map((line) => line.textContent)).toEqual([
      "rfp volume 1.pdf16 bytesRemove",
      "scope of work.docx16 bytesRemove",
      "bill of quantities.xlsx16 bytesRemove",
    ]);
    expect(add).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("checks a file as it is added, and says why one will not be sent", () => {
    const { container, announce } = renderNewBid();
    choose(container, [rfp, photo]);
    const refused = lines()[1];
    expect(within(refused).getByText("Will not be sent")).toHaveClass("pill pill--alarm");
    expect(refused).toHaveTextContent(
      "TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files. This one will not be sent.",
    );
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "site photo.png: TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files. This one will not be sent. rfp volume 1.pdf will be sent once the bid is created.",
    );
  });

  it("counts on the button only the files that will go", () => {
    const { container } = renderNewBid();
    choose(container, [rfp]);
    expect(button("Create bid and send 1 document")).toBeInTheDocument();
    choose(container, [photo, scope, boq]);
    expect(button("Create bid and send 3 documents")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /send 4/ })).toBeNull();
  });

  it("says Create bid when every file held is refused", () => {
    const { container } = renderNewBid();
    choose(container, [photo, new File([], "empty.pdf")]);
    expect(lines()).toHaveLength(2);
    expect(button("Create bid")).toBeInTheDocument();
  });

  it("does not hold the same file twice, and says so", () => {
    const { container, announce } = renderNewBid();
    choose(container, [rfp]);
    choose(container, [rfp]);
    expect(lines()).toHaveLength(1);
    expect(announce).toHaveBeenLastCalledWith("Those files are already here.");
  });

  it("names each Remove by its label alone, and describes it by its file", () => {
    const { container } = renderNewBid();
    choose(container, [rfp, scope]);
    const removes = within(docs()).getAllByRole("button", { name: "Remove" });
    expect(removes).toHaveLength(2);
    expect(removes[1]).toHaveAccessibleDescription("scope of work.docx");
  });

  it("removes a file, and puts focus on the line that takes its place", () => {
    const { container, announce } = renderNewBid();
    choose(container, [rfp, scope, boq]);
    const removes = () => within(docs()).getAllByRole("button", { name: "Remove" });

    fireEvent.click(removes()[0]);
    expect(lines().map((line) => line.textContent)).toEqual([
      "scope of work.docx16 bytesRemove",
      "bill of quantities.xlsx16 bytesRemove",
    ]);
    expect(removes()[0]).toHaveFocus();
    expect(announce).toHaveBeenLastCalledWith("rfp volume 1.pdf removed.");
    expect(button("Create bid and send 2 documents")).toBeInTheDocument();

    // The last line gone: focus goes to the line before.
    fireEvent.click(removes()[1]);
    expect(removes()[0]).toHaveFocus();
    // No line left: focus goes to the drop zone's own button.
    fireEvent.click(removes()[0]);
    expect(lines()).toEqual([]);
    expect(within(docs()).getByRole("button", { name: "browse" })).toHaveFocus();
    expect(button("Create bid")).toBeInTheDocument();
  });

  it("uses the bid's name on the zone while files are dragged, once there is one", () => {
    const view = render(
      <MemoryRouter initialEntries={["/tenders/new"]}>
        <AuthContext.Provider
          value={{
            meResponse: person({}, [membership({ actions: actionsOf("bid_manager") })]),
            organizationId: "org-1",
            selectOrganization: () => {},
            refresh: async () => {},
            logout: async () => {},
            loggedOut: false,
          }}
        >
          <UploadsContext.Provider value={{ ...uploadsWith(), drag: { count: 2 } }}>
            <NewBid />
          </UploadsContext.Provider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    const zone = view.container.querySelector(".drop-zone")!;
    expect(zone).toHaveTextContent("Drop to add them to this bid");
    type("Bid name", "Port operations platform");
    expect(zone).toHaveTextContent("Drop to add them to Port operations platform");
  });
});

describe("New bid: creating", () => {
  // A create that answers when the test says.
  function held() {
    let answer!: (bid: TenderResponse) => void;
    let fail!: (error: unknown) => void;
    create.mockImplementationOnce(
      () =>
        new Promise<TenderResponse>((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    return { answer: (bid: TenderResponse) => answer(bid), fail: (error: unknown) => fail(error) };
  }

  it("creates the bid, then gives the files that can go to the upload store, then opens the bid", async () => {
    const order: string[] = [];
    const add = vi.fn(() => {
      order.push(`add at ${address()}`);
    });
    const { container } = renderNewBid({ add });
    const going = held();
    type("Bid name", "Port operations platform");
    choose(container, [rfp, photo, scope, boq]);
    fireEvent.click(button("Create bid and send 3 documents"));

    // While the bid is being created, no file has gone anywhere.
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(add).not.toHaveBeenCalled();
    expect(button("Creating...")).toHaveAttribute("aria-busy", "true");
    expect(address()).toBe("/tenders/new");

    order.push("created");
    going.answer(created(create.mock.calls[0][1], "bid-42"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-42"));
    // The store is given the files while this page is still open, with the
    // bid the api made. The refused file is not among them.
    expect(order).toEqual(["created", "add at /tenders/new"]);
    expect(add).toHaveBeenCalledExactlyOnceWith(
      { tenderId: "bid-42", bidName: "Port operations platform", organizationId: "org-1" },
      [rfp, scope, boq],
    );
  });

  it("does not call the upload store for a bid with no file to send", async () => {
    const { container, add } = renderNewBid();
    type("Bid name", "Port operations platform");
    choose(container, [photo]);
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-9"));
    expect(add).not.toHaveBeenCalled();
  });

  it("makes one request however often the button is pressed while it works", async () => {
    renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    fireEvent.click(button("Creating..."));
    fireEvent.submit(field("Bid name").closest("form")!);
    expect(create).toHaveBeenCalledTimes(1);
    going.answer(created(create.mock.calls[0][1]));
    await waitFor(() => expect(address()).toBe("/tenders/bid-9"));
  });

  it("keeps everything typed and every file when creating fails, and sends no file", async () => {
    const { container, add } = renderNewBid();
    create.mockRejectedValueOnce(new ApiError(500, { error: { code: "INTERNAL_ERROR" } }));
    type("Bid name", "Port operations platform");
    type("Client (optional)", "Kaveri Port Trust");
    type("Tender number (optional)", "KPT/2026/114");
    type(DATE, "2026-12-31");
    type(TIME, "15:00");
    type(VALUE, "38.4 crore");
    choose(container, [rfp, photo, scope]);
    fireEvent.click(button("Create bid and send 2 documents"));

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent(
      "TenderOS had a problem creating the bid (500). What you typed and the files you added are still here. Try again: the same details will not make a second bid.",
    );
    expect(address()).toBe("/tenders/new");
    expect(add).not.toHaveBeenCalled();
    expect(field("Bid name").value).toBe("Port operations platform");
    expect(field("Client (optional)").value).toBe("Kaveri Port Trust");
    expect(field("Tender number (optional)").value).toBe("KPT/2026/114");
    expect(field(DATE).value).toBe("2026-12-31");
    expect(field(TIME).value).toBe("15:00");
    expect(field(VALUE).value).toBe("38.4 crore");
    expect(
      within(screen.getByRole("group", { name: "Tender documents (optional)" }))
        .getAllByRole("listitem")
        .map((line) => line.textContent),
    ).toEqual([
      "rfp volume 1.pdf16 bytesRemove",
      expect.stringContaining("site photo.png"),
      "scope of work.docx16 bytesRemove",
    ]);
    // The button is ready again, with the same count.
    expect(button("Create bid and send 2 documents")).not.toHaveAttribute("aria-busy");

    // The second try succeeds: the files go then, and the bid opens.
    fireEvent.click(button("Create bid and send 2 documents"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-9"));
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenderId: "bid-9" }), [
      rfp,
      scope,
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a try with no answer may have worked, and that a second is safe", async () => {
    renderNewBid();
    create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "TenderOS did not answer, so it is not known whether the bid was created. What you typed is still here. Try again: the same details will not make a second bid.",
    );
  });

  it("takes the notice away while a second try is on its way", async () => {
    renderNewBid();
    create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await screen.findByRole("alert");
    const going = held();
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
    going.fail(new ApiError(429, {}, 30));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 30 seconds.");
  });

  // The create can take seconds. What goes to the bid is what is held when
  // the bid exists, not what was held when the button was pressed.
  it("does not send a file removed while the bid was being created", async () => {
    const { container, add } = renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    choose(container, [rfp, scope]);
    fireEvent.click(button("Create bid and send 2 documents"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    going.answer(created(create.mock.calls[0][1], "bid-42"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-42"));
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenderId: "bid-42" }), [
      scope,
    ]);
  });

  it("sends a file added while the bid was being created", async () => {
    const { container, add } = renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    choose(container, [rfp]);
    fireEvent.click(button("Create bid and send 1 document"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    // One that will go and one that will not, both added meanwhile.
    choose(container, [boq, photo]);
    going.answer(created(create.mock.calls[0][1], "bid-42"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-42"));
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenderId: "bid-42" }), [
      rfp,
      boq,
    ]);
  });

  it("does not call the upload store when every file was removed meanwhile", async () => {
    const { container, add } = renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    choose(container, [rfp]);
    fireEvent.click(button("Create bid and send 1 document"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    fireEvent.click(button("Remove"));
    going.answer(created(create.mock.calls[0][1], "bid-42"));
    await waitFor(() => expect(address()).toBe("/tenders/bid-42"));
    expect(add).not.toHaveBeenCalled();
  });

  it("says in the failure notice that the files are kept when one was added meanwhile", async () => {
    const { container } = renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    choose(container, [rfp]);
    going.fail(new TypeError("Failed to fetch"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "What you typed and the files you added are still here.",
    );
    expect(button("Create bid and send 1 document")).not.toHaveAttribute("aria-busy");
  });

  // Read-only, not disabled: a field keeps its focus and its place in the Tab
  // order, and what it holds is what was sent.
  it("makes the six fields read-only while the bid is being created, and editable again after a failure", async () => {
    renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    for (const label of SIX_FIELDS) expect(field(label), label).not.toHaveAttribute("readonly");

    field("Bid name").focus();
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    for (const label of SIX_FIELDS) {
      expect(field(label), label).toHaveAttribute("readonly");
      expect(field(label), label).toBeEnabled();
    }
    expect(field("Bid name")).toHaveFocus();

    going.fail(new ApiError(500, { error: { code: "INTERNAL_ERROR" } }));
    await screen.findByRole("alert");
    for (const label of SIX_FIELDS) expect(field(label), label).not.toHaveAttribute("readonly");
    type("Client (optional)", "Kaveri Port Trust");
    expect(field("Client (optional)").value).toBe("Kaveri Port Trust");
  });

  it("does nothing with an answer that comes after the page was left", async () => {
    const { container, add } = renderNewBid();
    const going = held();
    type("Bid name", "Port operations platform");
    choose(container, [rfp]);
    fireEvent.click(button("Create bid and send 1 document"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    // The person goes back while the bid is being created.
    fireEvent.click(button("test: back"));
    expect(address()).toBe("/bids");

    going.answer(created(create.mock.calls[0][1], "bid-42"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The bid exists, but a page that is gone sends no file and does not pull
    // the person to the bid (KNOWN_LIMITATIONS.md).
    expect(add).not.toHaveBeenCalled();
    expect(address()).toBe("/bids");
  });
});

describe("New bid: one bid, not two", () => {
  const keyOf = (call: number) => create.mock.calls[call][2];

  it("sends the same key when the same details are tried again after no answer", async () => {
    renderNewBid();
    create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    type("Bid name", "Port operations platform");
    type(VALUE, "38.4 crore");
    fireEvent.click(button("Create bid"));
    await screen.findByRole("alert");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
    expect(create.mock.calls[1][1]).toEqual(create.mock.calls[0][1]);
  });

  it("sends a new key once anything typed has changed", async () => {
    renderNewBid();
    create.mockRejectedValue(new TypeError("Failed to fetch"));
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await screen.findByRole("alert");

    type("Bid name", "Port operations platform, phase 2");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).not.toBe(keyOf(0));

    await screen.findByRole("alert");
    type(VALUE, "50 lakh");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(new Set([keyOf(0), keyOf(1), keyOf(2)]).size).toBe(3);
  });

  it("keeps the key when only the files have changed: they are not in the request", async () => {
    const { container } = renderNewBid();
    create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await screen.findByRole("alert");
    choose(container, [rfp]);
    fireEvent.click(button("Create bid and send 1 document"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("gives each visit to the page keys of its own", async () => {
    const first = renderNewBid();
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    first.unmount();
    renderNewBid();
    type("Bid name", "Port operations platform");
    fireEvent.click(button("Create bid"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).not.toBe(keyOf(0));
  });
});

describe("New bid: what a role may do", () => {
  // No role the api has today can create a bid and not add documents, so this
  // case is made up: the page must still not offer a box that would fail.
  it("has no documents box for a role that may not add documents, and the details take the page", () => {
    const me = person({}, [membership({ actions: ["create_bid"] })]);
    const { container } = renderNewBid({ me });
    expect(screen.queryByRole("group", { name: /Tender documents/ })).toBeNull();
    expect(container.querySelector(".drop-zone")).toBeNull();
    expect(container.querySelector("input[type=file]")).toBeNull();
    expect(container.querySelector(".new-bid__parts")).toHaveClass("new-bid__parts--alone");
    expect(button("Create bid")).toBeInTheDocument();
    // The preview does not ask this person for documents either.
    expect(screen.getByRole("group", { name: "How it will look on Home" })).toHaveTextContent(
      "Waiting for the tender documents",
    );
  });

  it("keeps the two columns for a role that may add documents", () => {
    const { container } = renderNewBid();
    expect(container.querySelector(".new-bid__parts")).toHaveClass("new-bid__parts", {
      exact: true,
    });
  });

  it.each<Role>(["approver", "proposal_writer", "solution_architect"])(
    "shows %s who can start a bid, and no form that would fail",
    async (role) => {
      const { container } = renderNewBid({ role });
      expect(screen.getByRole("heading", { level: 1, name: "New bid" })).toBeInTheDocument();
      expect(
        await screen.findByText(
          "Your role in Kaveri Infra cannot start a bid. Only a bid manager or an admin can start a bid. Ask one of them to start it. Once it is created, it is on Home for you too.",
        ),
      ).toBeInTheDocument();
      expect(container.querySelector("form")).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: /Create bid/ })).toBeNull();
      expect(screen.getByRole("link", { name: "Back to Home" })).toHaveAttribute("href", "/");
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("still says to ask an admin when the role table cannot be read", async () => {
    vi.mocked(listRolePermissions).mockRejectedValue(new TypeError("Failed to fetch"));
    renderNewBid({ role: "approver" });
    expect(
      await screen.findByText(
        "Your role in Kaveri Infra cannot start a bid. Ask an admin of the organisation to start it. Once it is created, it is on Home for you too.",
      ),
    ).toBeInTheDocument();
  });

  it("says a person in no organisation has nowhere to start one", () => {
    renderNewBid({ me: person({}, []) });
    expect(screen.getByText(/^You are not in an organisation/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

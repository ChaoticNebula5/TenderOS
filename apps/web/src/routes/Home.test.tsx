import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, listMembers, listRolePermissions, listTenders } from "../api/client";
import type {
  BidListItemResponse,
  BidListState,
  MeResponse,
  PermissionAction,
  RolePermissionsResponse,
} from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { actionsOf, bid, complianceGate, outcome, run } from "../home/testBids";
import { AnnounceContext } from "../shell/announce";
import { UploadsContext } from "../uploads/uploadsContext";
import type { Uploads } from "../uploads/uploadsContext";
import type { Batch, FileStep } from "../uploads/uploadStore";
import { Home } from "./Home";

// Home through its three reads (the bid list, the members, the role table),
// stubbed here. What each bid shows is bidState's and homeWords' own tests;
// these are about the page: which version shows, to whom, and when it reads.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    listTenders: vi.fn(),
    listMembers: vi.fn(),
    listRolePermissions: vi.fn(),
  };
});

const ROLES = [
  { role: "admin", actions: ["create_bid"] },
  { role: "bid_manager", actions: ["create_bid"] },
  { role: "approver", actions: [] },
] as unknown as RolePermissionsResponse[];

// The organisation's bids by chip, as the list would serve them: a new array
// on every read, as a fetch gives, so a read with the same bids still renders.
function serve(open: BidListItemResponse[], all: BidListItemResponse[] = open) {
  vi.mocked(listTenders).mockImplementation(async (_org: string, state: BidListState = "open") =>
    state === "all" ? [...all] : [...open],
  );
}

// A member of two organisations, in the same role in both.
function someone(role: Parameters<typeof actionsOf>[0]): MeResponse {
  const actions = actionsOf(role);
  return person({}, [
    membership({ organization_id: "org-1", organization_name: "Vyas Engineering", role, actions }),
    membership({ organization_id: "org-2", organization_name: "Second Org", role, actions }),
  ]);
}

// uploads: the shell's (uploads/UploadsProvider.tsx), or null for Home alone.
function renderHome(
  me: MeResponse,
  organizationId: string | null = "org-1",
  announce = vi.fn(),
  uploads: Uploads | null = null,
) {
  const tree = (org: string | null, theUploads: Uploads | null) => (
    <MemoryRouter>
      <AnnounceContext.Provider value={announce}>
        <AuthContext.Provider
          value={{
            meResponse: me,
            organizationId: org,
            selectOrganization: () => {},
            refresh: async () => {},
            logout: async () => {},
            loggedOut: false,
          }}
        >
          <UploadsContext.Provider value={theUploads}>
            <Home />
          </UploadsContext.Provider>
        </AuthContext.Provider>
      </AnnounceContext.Provider>
    </MemoryRouter>
  );
  const view = render(tree(organizationId, uploads));
  return {
    ...view,
    announce,
    switchTo: (org: string) => view.rerender(tree(org, uploads)),
    // The tab's uploads moved on.
    uploadsNow: (next: Uploads) => view.rerender(tree(organizationId, next)),
  };
}

// The shell's uploads, holding these batches.
function uploadsOf(batches: Batch[] = []): Uploads {
  return {
    batches,
    onCard: new Set(),
    add: vi.fn(),
    replace: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    show: vi.fn(() => () => {}),
    drag: null,
  };
}

function batchOf(of: BidListItemResponse, ...steps: FileStep[]): Batch {
  return {
    tenderId: of.id,
    bidName: of.name,
    organizationId: of.organization_id,
    run: 1,
    files: steps.map((at, i) => ({
      id: `upload-${i + 1}`,
      name: `annexure ${i + 1}.pdf`,
      size: 2_000_000,
      refusedHere: false,
      at,
      run: 1,
    })),
  };
}

// Home's title, found by its whole name: the greeting, then what needs Pat.
const greeting = (sentence: string) => ({ level: 1, name: `Good afternoon, Pat. ${sentence}` });
const marked = () => [...document.querySelectorAll("mark")].map((mark) => mark.textContent);

// The window coming back into focus: Home reads again, quietly.
function comeBack() {
  act(() => {
    fireEvent(window, new Event("focus"));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // An afternoon where the test runs: the greeting goes by the browser's clock.
  vi.setSystemTime(new Date(2026, 11, 18, 14, 0));
  vi.mocked(listMembers).mockResolvedValue([
    { user_id: "u1", display_name: "Pat Person", role: "admin", email: "person@example.com" },
  ]);
  vi.mocked(listRolePermissions).mockResolvedValue(ROLES);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Home: reading the bids", () => {
  it("shows the page busy until the list comes", async () => {
    let answer: (bids: BidListItemResponse[]) => void = () => {};
    vi.mocked(listTenders).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { container } = renderHome(someone("admin"));
    expect(container.querySelector('main[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    await act(async () => answer([bid({ name: "Kaveri Metro" })]));
    expect(
      await screen.findByRole("heading", greeting("One thing needs you today.")),
    ).toBeInTheDocument();
  });

  it("says so when the first read fails, and reads again on Try again", async () => {
    vi.mocked(listTenders).mockRejectedValueOnce(new ApiError(500, null));
    renderHome(someone("admin"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Home could not be read (500).");
    serve([bid({ name: "Kaveri Metro" })]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: /Kaveri Metro/ })).toBeInTheDocument();
  });

  it("keeps the list on screen when a later read fails, and says it may be out of date", async () => {
    serve([bid({ name: "Kaveri Metro" })]);
    renderHome(someone("admin"));
    await screen.findByRole("link", { name: /Kaveri Metro/ });
    vi.mocked(listTenders).mockRejectedValueOnce(new ApiError(503, null));
    comeBack();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Home could not be read again. What you see may be out of date.",
    );
    expect(screen.getByRole("link", { name: /Kaveri Metro/ })).toBeInTheDocument();
  });

  it("reads another organisation's bids when the person switches to it", async () => {
    serve([bid({ name: "Kaveri Metro" })]);
    const view = renderHome(someone("admin"));
    await screen.findByRole("link", { name: /Kaveri Metro/ });
    serve([bid({ name: "Port Trust" })]);
    view.switchTo("org-2");
    expect(await screen.findByRole("link", { name: /Port Trust/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Kaveri Metro/ })).toBeNull();
    expect(vi.mocked(listTenders)).toHaveBeenLastCalledWith("org-2", "open");
  });
});

describe("Home: First time", () => {
  it("shows an admin alone every step, numbered, and how to bring the team in", async () => {
    serve([], []);
    renderHome(someone("admin"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." }),
    ).toBeInTheDocument();
    expect(marked()).toEqual([]);
    expect(
      screen.getByText(/^Here is how to set up Vyas Engineering\. TenderOS answers/),
    ).toBeInTheDocument();
    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps.map((step) => within(step).getByRole("heading").textContent)).toEqual([
      "Add your company's record",
      "Add your people",
      "Start your first bid",
    ]);
    expect(steps.map((step) => within(step).getByRole("link").getAttribute("href"))).toEqual([
      "/talent",
      "/talent/import",
      "/tenders/new",
    ]);
    // One primary: the first step shown.
    expect(steps.map((step) => within(step).getByRole("link").className)).toEqual([
      "btn btn--primary first-time__action",
      "btn btn--secondary first-time__action",
      "btn btn--secondary first-time__action",
    ]);
    expect(steps[0]).toHaveTextContent(/^1/);
    expect(await screen.findByRole("heading", { name: "Bring your team in" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Organisation" })).toHaveAttribute(
      "href",
      "/organisation",
    );
    expect(screen.getByText("No bids yet")).toBeInTheDocument();
  });

  it("leaves the team part out once anyone else is in the organisation", async () => {
    serve([], []);
    vi.mocked(listMembers).mockResolvedValue([
      { user_id: "u1", display_name: "Pat Person", role: "admin", email: null },
      { user_id: "u2", display_name: "Meera Iyer", role: "approver", email: null },
    ]);
    renderHome(someone("admin"));
    await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." });
    await waitFor(() => expect(listMembers).toHaveBeenCalledWith("org-1"));
    expect(screen.queryByRole("heading", { name: "Bring your team in" })).toBeNull();
  });

  it("shows a solution architect only the two steps they can take, and never reads the members", async () => {
    serve([], []);
    renderHome(someone("solution_architect"));
    await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." });
    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps).toHaveLength(2);
    expect(steps[1]).toHaveTextContent("Add your people");
    expect(screen.queryByRole("link", { name: "New bid" })).toBeNull();
    expect(listMembers).not.toHaveBeenCalled();
  });

  // The company's papers and people's are two lists of roles, and a talent reviewer is
  // on the second alone.
  it("offers a talent reviewer the people, and not the company's record", async () => {
    serve([], []);
    renderHome(someone("talent_reviewer"));
    await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." });
    const [step, ...others] = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(others).toEqual([]);
    expect(step).toHaveTextContent(/^Add your people/);
    expect(within(step).getByRole("link")).toHaveAttribute("href", "/talent/import");
    expect(screen.queryByText("Add your company's record")).toBeNull();
  });

  it("the first bid names the steps before it that this person sees", async () => {
    const firstBid = async (...actions: PermissionAction[]) => {
      serve([], []);
      renderHome(person({}, [membership({ actions })]));
      await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." });
      const steps = within(screen.getByRole("list")).getAllByRole("listitem");
      const text = steps[steps.length - 1].textContent;
      cleanup();
      return text;
    };
    expect(await firstBid("manage_company_papers", "manage_people_records", "create_bid")).toMatch(
      /You can begin before steps 1 and 2, but answers will have little evidence behind them\./,
    );
    // No role is like these two today; the actions come from the served role table.
    const ONE = /You can begin before step 1, but answers will have little evidence behind them\./;
    expect(await firstBid("manage_people_records", "create_bid")).toMatch(ONE);
    expect(await firstBid("manage_company_papers", "create_bid")).toMatch(ONE);
  });

  it("does not number a step alone, nor name steps the person cannot see", async () => {
    // No role is like this today; the actions come from the served role table.
    serve([], []);
    renderHome(
      person({}, [membership({ organization_name: "Vyas Engineering", actions: ["create_bid"] })]),
    );
    await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." });
    const [step] = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(step).toHaveTextContent(/^Start your first bid/);
    expect(step).toHaveTextContent(
      "Answers have more evidence behind them once your company's record and your people are in.",
    );
    expect(step).not.toHaveTextContent("steps 1 and 2");
    expect(within(step).getByRole("link", { name: "New bid" })).toHaveClass("btn--primary");
  });

  it("welcomes a member who can take no step, and says who can start a bid", async () => {
    serve([], []);
    renderHome(someone("approver"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Welcome, Pat." }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        "Vyas Engineering has no bids yet. Only an admin or a bid manager can start a bid. Bids show here, with their deadline and whose move it is.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("greets a person by the whole name when its first word is a title", async () => {
    serve([], []);
    const actions = actionsOf("admin");
    renderHome(
      person({ display_name: "Dr. Meera Iyer" }, [
        membership({ organization_name: "Vyas Engineering", actions }),
      ]),
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Welcome, Dr. Meera Iyer." }),
    ).toBeInTheDocument();
  });

  it("is not First time when every bid is closed: those are on the Bids page", async () => {
    serve([], [bid({ status: "submitted" })]);
    renderHome(someone("admin"));
    expect(await screen.findByText("No open bids")).toBeInTheDocument();
    expect(screen.getByRole("heading", greeting("Nothing needs you today."))).toBeInTheDocument();
    expect(marked()).toEqual([]);
    expect(screen.getByRole("link", { name: "See every bid" })).toHaveAttribute(
      "href",
      "/bids?state=all",
    );
    expect(screen.queryByRole("heading", { name: "Welcome, Pat." })).toBeNull();
  });
});

describe("Home: what needs this person", () => {
  const review = () =>
    bid({
      name: "Kaveri Metro",
      client_name: "KMRC",
      run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
      open_gate: complianceGate({ fully_compliant: 30, partially_compliant: 4 }),
    });

  it("gives each bid that needs the person a card, and every bid a row", async () => {
    const waiting = review();
    const fresh = bid({ name: "Port Trust" });
    serve([waiting, fresh, bid({ name: "Mill Road", run: run() })]);
    renderHome(someone("admin"));
    expect(
      await screen.findByRole("heading", greeting("Two things need you today.")),
    ).toBeInTheDocument();
    // The band is on the count and what it needs, and on nothing else.
    expect(marked()).toEqual(["Two things need you"]);
    const cards = within(screen.getByRole("region", { name: "Needs you" })).getAllByRole(
      "listitem",
    );
    expect(cards.map((card) => within(card).getByRole("heading").textContent)).toEqual([
      "Confirm compliance",
      "Add the tender documents",
    ]);
    // The title first, then which bid and since when, on one line: nothing above it.
    const [title, which] = [...cards[1].querySelectorAll("h3, p")].map((part) => part.textContent);
    expect(title).toBe("Add the tender documents");
    expect(which).toBe("Port Trust · Created 1 Dec");
    expect(within(cards[0]).getByRole("link", { name: "Review the four" })).toHaveAttribute(
      "href",
      `/tenders/${waiting.id}/compliance`,
    );
    // Outside the shell there are no uploads to hand files to: the card keeps
    // its sentence, with no button (the shell's card is below).
    expect(within(cards[1]).queryByRole("link")).toBeNull();
    expect(within(cards[1]).queryByRole("button")).toBeNull();
    expect(cards[1]).toHaveTextContent(/Add the RFP, its annexures and any corrigenda/);
    const rows = within(screen.getByRole("region", { name: "Your bids" })).getAllByRole("link", {
      name: /Kaveri|Port|Mill/,
    });
    expect(rows).toHaveLength(3);
    expect(screen.getByText("3 open, closest deadline first")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New bid" })).toHaveAttribute("href", "/tenders/new");
  });

  it("gives an approver no New bid, and no card for documents they cannot add", async () => {
    serve([bid({ name: "Port Trust" })]);
    renderHome(someone("approver"));
    expect(
      await screen.findByRole("heading", greeting("Nothing needs you today.")),
    ).toBeInTheDocument();
    expect(marked()).toEqual([]);
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
    expect(screen.queryByRole("link", { name: "New bid" })).toBeNull();
    expect(screen.getByRole("link", { name: /Port Trust/ })).toHaveTextContent(
      "Waiting for the tender documents",
    );
  });

  it("sends a file that could not be read to the bid's own page, where it is named", async () => {
    const stuck = bid({ name: "Port Trust", documents: { total: 3, parsed: 2, failed: 1 } });
    serve([stuck]);
    renderHome(someone("admin"));
    const card = within(await screen.findByRole("region", { name: "Needs you" })).getByRole(
      "listitem",
    );
    expect(within(card).getByRole("heading")).toHaveTextContent("A file could not be read");
    expect(card).toHaveTextContent(
      "1 of the 3 files on this bid could not be read, so the run cannot start yet. The bid's page says which, and what to do about it.",
    );
    // The Bid page names the file and has Replace and Remove; the documents
    // page has neither.
    expect(within(card).getByRole("link", { name: "Open the bid" })).toHaveAttribute(
      "href",
      `/tenders/${stuck.id}`,
    );
    expect(screen.queryByRole("link", { name: "Open the documents" })).toBeNull();
  });

  it("tells a proposal writer who starts the run, from the role table", async () => {
    serve([bid({ name: "Port Trust" })]);
    renderHome(someone("proposal_writer"));
    expect(
      await screen.findByText(/An admin or a bid manager starts the run\.$/),
    ).toBeInTheDocument();
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
  });

  it("never reads the role table when nothing on the page needs it", async () => {
    serve([review()]);
    renderHome(someone("admin"));
    await screen.findByRole("heading", greeting("One thing needs you today."));
    expect(listRolePermissions).not.toHaveBeenCalled();
  });

  it("lists each bid with news under the title, its pill read before its sentence", async () => {
    serve([
      bid({ name: "Port Trust", outcome: outcome("signed_off") }),
      bid({
        name: "Kaveri Metro",
        run: run({ status: "failed" }),
        outcome: outcome("failed", { reason: { code: "TIMED_OUT", message: "Timed out" } }),
      }),
    ]);
    renderHome(someone("admin"));
    await screen.findByRole("heading", greeting("Nothing needs you today."));
    // The first list on the page; the second is the bids.
    const lines = within(screen.getAllByRole("list")[0]).getAllByRole("listitem");
    expect(lines.map((line) => line.textContent)).toEqual([
      "Approved Port Trust is signed off.",
      "Run failed The run on Kaveri Metro timed out while taking the requirements. You can start it again from the bid.",
    ]);
    expect(within(lines[0]).getByText("Approved")).toHaveClass("pill--amber");
    expect(within(lines[1]).getByText("Run failed")).toHaveClass("pill--alarm");
  });

  it("announces a card that appears while the page is open, once, and not the ones it opened with", async () => {
    const port = bid({ name: "Port Trust" });
    serve([port]);
    const { announce } = renderHome(someone("admin"));
    await screen.findByRole("heading", greeting("One thing needs you today."));
    expect(announce).not.toHaveBeenCalled();

    serve([review(), port]);
    comeBack();
    await screen.findByRole("heading", greeting("Two things need you today."));
    // The status region is told in an effect, which may run after the page is drawn.
    await waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
    expect(announce).toHaveBeenCalledWith("Confirm compliance is waiting for you on Kaveri Metro.");

    // A minute on, the next quiet read finds the same cards: nothing new to say.
    vi.setSystemTime(new Date(2026, 11, 18, 14, 1));
    comeBack();
    await waitFor(() => expect(listTenders).toHaveBeenCalledTimes(3));
    // Its answer drawn, not only asked for.
    await act(async () => {
      await vi.mocked(listTenders).mock.results[2].value;
    });
    expect(announce).toHaveBeenCalledTimes(1);
  });
});

describe("Home: the documents card, in the shell", () => {
  const card = () =>
    within(screen.getByRole("region", { name: "Needs you" })).getAllByRole("listitem")[0];
  const preparing = { total: 2, parsed: 0, failed: 0 };

  it("offers the drop zone, and hands the files dropped on it to the uploads", async () => {
    const port = bid({ name: "Port Trust", client_name: "VOC Port" });
    serve([port]);
    const uploads = uploadsOf();
    renderHome(someone("admin"), "org-1", vi.fn(), uploads);
    await screen.findByRole("heading", { name: "Add the tender documents" });

    expect(card()).toHaveTextContent("Drop the tender documents here");
    expect(within(card()).getByRole("button", { name: "browse" })).toBeInTheDocument();
    // The box takes the sentence's place: what happens next comes once files are in.
    expect(card()).not.toHaveTextContent(/Add the RFP/);
    expect(uploads.show).toHaveBeenCalledWith(port.id);

    const rfp = new File(["%PDF-1.4"], "rfp.pdf", { type: "application/pdf" });
    const zone = card().querySelector(".drop-zone")!;
    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [rfp] } });
    expect(uploads.add).toHaveBeenCalledWith(
      { tenderId: port.id, bidName: "Port Trust", organizationId: "org-1" },
      [rfp],
    );
  });

  it("keeps the card while the files are on their way, though the bid now has documents", async () => {
    // The list read after the first file arrived: the bid is preparing, which
    // has no card of its own.
    const port = bid({ name: "Port Trust", documents: { total: 1, parsed: 0, failed: 0 } });
    serve([port]);
    renderHome(
      someone("admin"),
      "org-1",
      vi.fn(),
      uploadsOf([
        batchOf(port, { step: "added" }, { step: "sending", sent: 500_000, total: 2_000_000 }),
      ]),
    );
    expect(await screen.findByRole("heading", { name: "Adding 2 documents" })).toBeInTheDocument();
    // 2,000,000 bytes, in the MB of 1024 × 1024 that the limit is written in.
    expect(card()).toHaveTextContent("25% of 1.9 MB");
    // Nothing to drop on while the files go: the card keeps its shape.
    expect(card().querySelector(".drop-zone")).toBeNull();
  });

  it("keeps the card while files are on their way, though the first is read already", async () => {
    // The first file in and read before the second has gone: the bid alone
    // would show Start the run.
    const port = bid({ name: "Port Trust", documents: { total: 1, parsed: 1, failed: 0 } });
    serve([port]);
    renderHome(
      someone("admin"),
      "org-1",
      vi.fn(),
      uploadsOf([batchOf(port, { step: "added" }, { step: "waiting" })]),
    );
    expect(await screen.findByRole("heading", { name: "Adding 2 documents" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Start the run" })).toBeNull();
  });

  it("says what comes next once the files are in, and who starts the run", async () => {
    const port = bid({ name: "Port Trust", documents: preparing });
    serve([port]);
    renderHome(
      someone("proposal_writer"),
      "org-1",
      vi.fn(),
      uploadsOf([batchOf(port, { step: "added" }, { step: "added" }, { step: "already" })]),
    );
    // Only the files new to the bid count; the third's line says it was there.
    expect(await screen.findByRole("heading", { name: "2 documents added" })).toBeInTheDocument();
    expect(
      await within(card()).findByText(
        "TenderOS is reading them now. Starting the run takes the requirements from them. " +
          "An admin or a bid manager starts the run.",
      ),
    ).toBeInTheDocument();
    expect(card()).toHaveTextContent("Already on this bid");
  });

  it("says the files were on the bid already, and nothing of reading them", async () => {
    const port = bid({ name: "Port Trust", documents: preparing });
    serve([port]);
    renderHome(
      someone("admin"),
      "org-1",
      vi.fn(),
      uploadsOf([batchOf(port, { step: "already" }, { step: "already" })]),
    );
    expect(await screen.findByRole("heading", { name: "Already on this bid" })).toBeInTheDocument();
    expect(card()).not.toHaveTextContent("reading");
  });

  it("gives way to the bid's own card once the bid moves on", async () => {
    const port = bid({ name: "Port Trust", documents: { total: 2, parsed: 2, failed: 0 } });
    serve([port]);
    renderHome(
      someone("admin"),
      "org-1",
      vi.fn(),
      uploadsOf([batchOf(port, { step: "added" }, { step: "added" })]),
    );
    expect(await screen.findByRole("heading", { name: "Start the run" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "2 documents added" })).toBeNull();
  });

  it("offers the box again when nothing was added", async () => {
    const port = bid({ name: "Port Trust" });
    serve([port]);
    renderHome(
      someone("admin"),
      "org-1",
      vi.fn(),
      uploadsOf([batchOf(port, { step: "failed", reason: "Not a PDF.", again: false })]),
    );
    expect(await screen.findByRole("heading", { name: "No documents added" })).toBeInTheDocument();
    expect(card()).toHaveTextContent("Not added");
    expect(card().querySelector(".drop-zone")).not.toBeNull();
  });

  it("reads the list again each time a file arrives, not while it is on its way", async () => {
    const port = bid({ name: "Port Trust" });
    serve([port]);
    const { uploadsNow } = renderHome(
      someone("admin"),
      "org-1",
      vi.fn(),
      uploadsOf([batchOf(port, { step: "sending", sent: 1, total: 2_000_000 })]),
    );
    await screen.findByRole("heading", { name: "Adding 1 document" });
    expect(listTenders).toHaveBeenCalledTimes(1);

    uploadsNow(uploadsOf([batchOf(port, { step: "checking" })]));
    expect(listTenders).toHaveBeenCalledTimes(1);

    uploadsNow(uploadsOf([batchOf(port, { step: "added" })]));
    await waitFor(() => expect(listTenders).toHaveBeenCalledTimes(2));
  });

  it("leaves another organisation's files out of this one's cards", async () => {
    const port = bid({ name: "Port Trust" });
    serve([port]);
    const elsewhere = {
      ...batchOf(port, { step: "sending", sent: 1, total: 2 }),
      tenderId: "bid-x",
    };
    renderHome(someone("admin"), "org-1", vi.fn(), uploadsOf([elsewhere]));
    expect(
      await screen.findByRole("heading", { name: "Add the tender documents" }),
    ).toBeInTheDocument();
  });
});

describe("Home: no organisation", () => {
  it("says the person is in none, and how to be added", async () => {
    renderHome(person({}, []), null);
    expect(
      screen.getByRole("heading", { level: 1, name: "You are not in an organisation" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Ask an admin of one to add you, with the email you signed up with."),
    ).toBeInTheDocument();
    expect(listTenders).not.toHaveBeenCalled();
  });
});

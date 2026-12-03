import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthContext } from "../auth/authContextValue";
import { CreateBid } from "./CreateBid";
import { dueValue } from "./createBidValues";

// PR 50 (decision 0146): what the create form sends for the bid's facts.
// fetch is stubbed rather than the client module mocked, so the body is
// the one client.ts really sends.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function created(): Response {
  return new Response(JSON.stringify({ id: "tender-1" }), {
    status: 201,
    headers: { "Content-Type": "application/json" },
  });
}

function renderForm() {
  render(
    <MemoryRouter initialEntries={["/bids/new"]}>
      <AuthContext.Provider
        value={{
          meResponse: null,
          organizationId: "org-1",
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <CreateBid />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function submittedBody(): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn().mockResolvedValue(created());
  vi.stubGlobal("fetch", fetchMock);
  fireEvent.click(screen.getByRole("button", { name: "Create bid" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("dueValue", () => {
  it("sends a date alone, a date with its IST time, or nothing", () => {
    expect(dueValue("2027-03-31", "")).toBe("2027-03-31");
    expect(dueValue("2027-03-31", "15:00")).toBe("2027-03-31T15:00:00+05:30");
    expect(dueValue("", "15:00")).toBeNull();
  });
});

describe("CreateBid", () => {
  it("sends the facts: the number trimmed, the estimate as a string, the due in IST", async () => {
    renderForm();
    type("Name", "Facts Bid");
    type("Tender number", "  GEM/2027/B/1234567 ");
    type("Estimated value (₹)", "1500000.00");
    type("Due date", "2027-03-31");
    type("Due time (IST)", "15:00");

    const body = await submittedBody();

    expect(body).toEqual({
      name: "Facts Bid",
      client_name: null,
      tender_number: "GEM/2027/B/1234567",
      estimated_value: "1500000.00",
      submission_due_at: "2027-03-31T15:00:00+05:30",
    });
    expect(typeof body.estimated_value).toBe("string");
    expect(body).not.toHaveProperty("submission_date");
  });

  it("sends a date alone when no time is given, and nulls for empty facts", async () => {
    renderForm();
    type("Name", "Date Bid");
    type("Due date", "2027-03-31");

    const body = await submittedBody();

    expect(body.submission_due_at).toBe("2027-03-31");
    expect(body.tender_number).toBeNull();
    expect(body.estimated_value).toBeNull();
  });

  it("keeps the time field off until a date is chosen", () => {
    renderForm();
    expect(screen.getByLabelText("Due time (IST)")).toBeDisabled();
    type("Due date", "2027-03-31");
    expect(screen.getByLabelText("Due time (IST)")).toBeEnabled();
  });
});

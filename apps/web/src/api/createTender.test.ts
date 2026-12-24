import { afterEach, describe, expect, it, vi } from "vitest";

import { createTender } from "./client";
import type { TenderCreateRequest } from "./client";

// New bid gives each try at creating a bid a key (newbid/attemptKeys.ts), so
// that a try whose answer was lost and a second press make one bid. The
// page's tests mock this function, so the request itself is pinned here: the
// key is on the wire, as the header the api reads, beside the body as typed.

afterEach(() => {
  vi.unstubAllGlobals();
});

const BODY: TenderCreateRequest = {
  name: "Port operations platform",
  client_name: "Kaveri Port Trust",
  tender_number: "KPT/2026/114",
  estimated_value: "384000000.00",
  submission_due_at: "2026-12-31T15:00:00+05:30",
};

function stubFetch() {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ id: "bid-9", name: BODY.name }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("createTender", () => {
  it("sends the body as it is, with the try's key in the Idempotency-Key header", async () => {
    const fetchMock = stubFetch();

    await createTender("org-1", BODY, "key-abc");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/organizations/org-1/tenders");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(BODY);
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("key-abc");
  });

  it("sends the key it is given each time: the same for a second try, another for another", async () => {
    const fetchMock = stubFetch();

    await createTender("org-1", BODY, "key-abc");
    await createTender("org-1", BODY, "key-abc");
    await createTender("org-1", { ...BODY, name: "Port operations platform, phase 2" }, "key-def");

    const keys = fetchMock.mock.calls.map(
      (call) =>
        ((call as unknown as [string, RequestInit])[1].headers as Record<string, string>)[
          "Idempotency-Key"
        ],
    );
    expect(keys).toEqual(["key-abc", "key-abc", "key-def"]);
  });
});

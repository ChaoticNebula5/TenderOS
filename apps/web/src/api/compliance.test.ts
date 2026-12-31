import { afterEach, describe, expect, it, vi } from "vitest";

import { approveCompliance, getCompliance, patchCompliance } from "./client";

// Everything a person does to a compliance answer names the answer their page
// showed, by its updated_at. The API compares it under the row's lock, to the
// microsecond (409 COMPLIANCE_ENTRY_CHANGED when it is another one). The
// screen's tests mock these functions, so the request bodies are pinned here.

// As the API writes a time: six decimals. A JavaScript Date keeps three, so a
// time that has been through one never matches.
const SHOWN = "2026-12-30T11:42:07.123456Z";

const answers = (body: unknown) => {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const sent = (fetchMock: ReturnType<typeof answers>) => {
  const [url, init] = fetchMock.mock.lastCall as unknown as [string, RequestInit];
  return { url, method: init.method, body: JSON.parse(String(init.body)) as unknown };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the answer a person saw", () => {
  it("is sent back exactly as it was read, when they approve it", async () => {
    const fetchMock = answers({ id: "c1", updated_at: SHOWN });
    const read = await getCompliance("c1");

    await approveCompliance("c1", read.updated_at);

    const request = sent(fetchMock);
    expect(request.url).toContain("/compliance/c1/approve");
    expect(request.method).toBe("POST");
    expect(request.body).toEqual({ updated_at: SHOWN });
    // What a Date would have made of it.
    expect(new Date(SHOWN).toISOString()).not.toBe(SHOWN);
  });

  it("and when they change it, beside the new status and its reason", async () => {
    const fetchMock = answers({ id: "c1", updated_at: SHOWN });
    const read = await getCompliance("c1");

    await patchCompliance("c1", {
      updated_at: read.updated_at,
      status: "partially_compliant",
      reasoning_summary: "Two of the three sites are covered.",
    });

    const request = sent(fetchMock);
    expect(request.url).toContain("/compliance/c1");
    expect(request.method).toBe("PATCH");
    expect(request.body).toEqual({
      updated_at: SHOWN,
      status: "partially_compliant",
      reasoning_summary: "Two of the three sites are covered.",
    });
  });
});

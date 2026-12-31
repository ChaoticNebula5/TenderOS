import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  COMPLIANCE_ANSWER_NOT_OFFERED,
  COMPLIANCE_ENTRY_CHANGED,
  answerNotOffered,
  approveCompliance,
  confirmCompliance,
  getCompliance,
  getComplianceTrace,
  patchCompliance,
  takeTenderosAnswer,
} from "./client";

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

  it("and when they take TenderOS's in its place", async () => {
    const fetchMock = answers({ id: "c1", updated_at: SHOWN });
    const read = await getCompliance("c1");

    await takeTenderosAnswer("c1", read.updated_at);

    const request = sent(fetchMock);
    expect(request.url).toMatch(/\/compliance\/c1\/take-tenderos-answer$/);
    expect(request.method).toBe("POST");
    expect(request.body).toEqual({ updated_at: SHOWN });
  });

  it("and for each of many they confirm at once", async () => {
    const fetchMock = answers({ id: "c1", updated_at: SHOWN });
    const read = await getCompliance("c1");
    const other = "2026-12-30T11:42:07.123457Z";

    await confirmCompliance("b1", [
      { id: "c1", updated_at: read.updated_at },
      { id: "c2", updated_at: other },
    ]);

    const request = sent(fetchMock);
    expect(request.url).toMatch(/\/tenders\/b1\/compliance\/confirm$/);
    expect(request.method).toBe("POST");
    expect(request.body).toEqual({
      entries: [
        { id: "c1", updated_at: SHOWN },
        { id: "c2", updated_at: other },
      ],
    });
  });
});

describe("why TenderOS's answer cannot be taken", () => {
  const refusal = (code: string, reason?: string) =>
    new ApiError(409, { error: { code, ...(reason !== undefined && { details: { reason } }) } });

  it.each(["already_tenderos_answer", "for_older_words"])("%s, as the api says it", (reason) => {
    expect(answerNotOffered(refusal(COMPLIANCE_ANSWER_NOT_OFFERED, reason))).toBe(reason);
  });

  it("is said of no other error", () => {
    expect(answerNotOffered(refusal(COMPLIANCE_ENTRY_CHANGED, "for_older_words"))).toBeNull();
    expect(answerNotOffered(new TypeError("Failed to fetch"))).toBeNull();
  });
});

describe("what an answer rests on", () => {
  it("is asked for by the answer, and says which one it is of, to the microsecond", async () => {
    const fetchMock = answers({ compliance_entry_id: "c1", updated_at: SHOWN });
    const trace = await getComplianceTrace("c1");

    const [url, init] = fetchMock.mock.lastCall as unknown as [string, RequestInit];
    expect(url).toMatch(/\/compliance\/c1\/trace$/);
    expect(init.method ?? "GET").toBe("GET");
    expect(trace.updated_at).toBe(SHOWN);
  });
});

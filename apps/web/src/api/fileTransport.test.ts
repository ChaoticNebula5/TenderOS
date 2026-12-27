import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessTokenOf } from "../auth/testPeople";
import {
  ApiError,
  clearTokens,
  getAccessToken,
  replaceDocumentWithProgress,
  setForbiddenHandler,
  setSessionExpiredHandler,
  signedOutForSomeoneElse,
  startSession,
  uploadDocumentWithProgress,
  uploadResumes,
} from "./client";
import { installFakeXhr } from "./testXhr";
import type { SentRequest } from "./testXhr";

// A file goes by XMLHttpRequest (client.ts, xhrTransport) so its bytes can be
// counted, and under every rule a fetch keeps: the tab's own person, one
// refresh and resend on a 401, the end of the session. The client is the real
// one; the network is made up, with the refresh by fetch and the file by the
// fake XMLHttpRequest, each answered when the test says.

const ASHA = "u-asha";
const A = accessTokenOf(ASHA);
const A_AGAIN = accessTokenOf(ASHA, 1);
const M = accessTokenOf("u-meera");

const DOC = { id: "d1", filename: "rfp.pdf", sha256: "ab" };
const rfp = () => new File(["%PDF-1.7 the tender"], "rfp.pdf", { type: "application/pdf" });

let xhr: ReturnType<typeof installFakeXhr>;
let refreshes: (() => Response)[];
const ended = vi.fn();
const forbidden = vi.fn();

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const bearer = (request: SentRequest) => request.headers["Authorization"];
async function sentNow(count: number): Promise<SentRequest> {
  await vi.waitFor(() => expect(xhr.sent).toHaveLength(count));
  return xhr.sent[count - 1];
}

beforeEach(() => {
  startSession(A);
  setSessionExpiredHandler(ended);
  setForbiddenHandler(forbidden);
  ended.mockReset();
  forbidden.mockReset();
  refreshes = [() => new Response(JSON.stringify({ access_token: A_AGAIN }), { status: 200 })];
  vi.stubGlobal("fetch", async (url: string) => {
    if (new URL(url).pathname === "/auth/refresh") return refreshes.shift()!();
    throw new Error(`no fetch expected for ${url}`);
  });
  xhr = installFakeXhr();
});

afterEach(() => {
  setSessionExpiredHandler(null);
  setForbiddenHandler(null);
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("a file sent with its progress", () => {
  it("reports the bytes as they go, and says whether the file was new", async () => {
    const seen: [number, number][] = [];
    const sending = uploadDocumentWithProgress("t1", rfp(), {
      onSent: (sent, total) => seen.push([sent, total]),
    });
    const first = await sentNow(1);
    expect(first.method).toBe("POST");
    expect(new URL(first.url).pathname).toBe("/tenders/t1/documents");
    expect((first.body as FormData).get("file")).toBeInstanceOf(File);
    expect(bearer(first)).toBe(`Bearer ${A}`);

    first.progress(5, 20);
    first.progress(20, 20);
    first.answer(202, DOC);

    await expect(sending).resolves.toEqual({ document: DOC, existed: false });
    expect(seen).toEqual([
      [5, 20],
      [20, 20],
      [20, 20],
    ]);
  });

  // Left out, the api goes by the name, or by the kind of the file replaced. A
  // sign-in renewed on the way must not lose what somebody said of the file.
  it.each([
    ["a new file", "/tenders/t1/documents", uploadDocumentWithProgress, "t1"],
    ["a newer version", "/documents/d1/replacement", replaceDocumentWithProgress, "d1"],
  ])("sends %s with the kind that was said, twice after a 401", async (_what, path, send, to) => {
    const said = send(to, rfp(), {}, "pricing_workbook");
    (await sentNow(1)).answer(401, { detail: "Expired" });
    const second = await sentNow(2);
    for (const request of xhr.sent) {
      expect(new URL(request.url).pathname).toBe(path);
      expect((request.body as FormData).get("kind")).toBe("pricing_workbook");
    }
    second.answer(202, DOC);
    await said;

    const unsaid = send(to, rfp(), {});
    const third = await sentNow(3);
    expect((third.body as FormData).has("kind")).toBe(false);
    third.answer(202, DOC);
    await unsaid;
  });

  it("calls a 200 a file the bid already had", async () => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(200, DOC);
    await expect(sending).resolves.toEqual({ document: DOC, existed: true });
  });

  it("rejects a refusal as an ApiError with its Retry-After, as a fetch would", async () => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(429, { error: { code: "RATE_LIMITED" } }, { "Retry-After": "20" });
    const error = await sending.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).retryAfterSeconds).toBe(20);
  });

  it("tells the forbidden handler of a 403, as every request does", async () => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(403, { detail: "Forbidden" });
    await expect(sending).rejects.toBeInstanceOf(ApiError);
    expect(forbidden).toHaveBeenCalledTimes(1);
  });

  it("rejects with a TypeError when the connection goes with no answer", async () => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    const first = await sentNow(1);
    first.progress(20, 20);
    first.drop();
    await expect(sending).rejects.toBeInstanceOf(TypeError);
  });

  it("stops when its own signal does", async () => {
    const stop = new AbortController();
    const sending = uploadDocumentWithProgress("t1", rfp(), { signal: stop.signal });
    const first = await sentNow(1);
    stop.abort();
    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    expect(first.aborted).toBe(true);
  });
});

describe("a 401 on a file", () => {
  it("refreshes once and sends the whole file again, as the same person", async () => {
    const seen: number[] = [];
    const sending = uploadDocumentWithProgress("t1", rfp(), {
      onSent: (sent) => seen.push(sent),
    });
    const first = await sentNow(1);
    first.progress(20, 20);
    first.answer(401, { detail: "Invalid or expired token" });

    const second = await sentNow(2);
    expect(bearer(second)).toBe(`Bearer ${A_AGAIN}`);
    second.progress(4, 20);
    second.progress(20, 20);
    second.answer(202, DOC);

    await expect(sending).resolves.toMatchObject({ existed: false });
    // The second send starts again from the first byte.
    expect(seen).toEqual([20, 20, 4, 20, 20]);
    expect(ended).not.toHaveBeenCalled();
  });

  it("ends the session after a second 401, and is not sent a third time", async () => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(401, {});
    (await sentNow(2)).answer(401, {});

    await expect(sending).rejects.toMatchObject({ status: 401 });
    await tick();
    expect(xhr.sent).toHaveLength(2);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
  });

  it("is not sent again when the refresh brings another person's token, whose end it is", async () => {
    refreshes = [() => new Response(JSON.stringify({ access_token: M }), { status: 200 })];
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(401, {});

    await expect(sending).rejects.toMatchObject({ status: 401 });
    await tick();
    expect(xhr.sent).toHaveLength(1);
    // The tab's session is over, and Meera's token was never kept.
    expect(signedOutForSomeoneElse()).toBe(true);
    expect(getAccessToken()).toBeNull();
    expect(ended).toHaveBeenCalledTimes(1);
  });
});

describe("a token that may end before the file is sent", () => {
  // The browser's clock, held at a whole second, and tokens that end this
  // many seconds after it.
  const NOW = 1_800_000_000;
  const part = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const ending = (userId: string, secondsLeft: number, issued = 0) =>
    `${part({ alg: "none" })}.${part({ user_id: userId, token_type: "access", iat: issued, exp: NOW + secondsLeft })}.unsigned`;

  // 10 MiB: 84 seconds at 1 Mbit/s, and a minute for the answer, so 144.
  const large = () => new File([new Uint8Array(10 * 1024 * 1024)], "rfp.pdf");
  const fresh = ending(ASHA, 900, 1);
  let refreshed: number;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW * 1000);
    refreshed = 0;
    refreshes = [
      () => {
        refreshed += 1;
        return new Response(JSON.stringify({ access_token: fresh }), { status: 200 });
      },
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is refreshed first, once, and the file then sent once with the new token", async () => {
    startSession(ending(ASHA, 120));
    const sending = uploadDocumentWithProgress("t1", large(), {});
    const only = await sentNow(1);
    expect(refreshed).toBe(1);
    expect(bearer(only)).toBe(`Bearer ${fresh}`);
    only.answer(202, DOC);
    await expect(sending).resolves.toMatchObject({ existed: false });
    expect(xhr.sent).toHaveLength(1);
  });

  it("is not refreshed when it outlasts the slowest send", async () => {
    const token = ending(ASHA, 150);
    startSession(token);
    const sending = uploadDocumentWithProgress("t1", large(), {});
    const only = await sentNow(1);
    expect(bearer(only)).toBe(`Bearer ${token}`);
    only.answer(202, DOC);
    await sending;
    expect(refreshed).toBe(0);
  });

  it("is not refreshed when it ends just as the slowest send would", async () => {
    // 12,500,000 bytes: 100 seconds at 1 Mbit/s, and the minute, so 160.
    const token = ending(ASHA, 160);
    startSession(token);
    const sending = uploadDocumentWithProgress(
      "t1",
      new File([new Uint8Array(12_500_000)], "a.pdf"),
      {},
    );
    const only = await sentNow(1);
    expect(bearer(only)).toBe(`Bearer ${token}`);
    only.answer(202, DOC);
    await sending;
    expect(refreshed).toBe(0);
  });

  it("is not refreshed for a small file, whose send takes the minute's margin", async () => {
    const token = ending(ASHA, 120);
    startSession(token);
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(202, DOC);
    await sending;
    expect(refreshed).toBe(0);
  });

  it("is timed by every file in one send, as the resumes go", async () => {
    // 5 MiB each: one alone takes 102 seconds with the minute, the two 144.
    const half = (name: string) => new File([new Uint8Array(5 * 1024 * 1024)], name);
    startSession(ending(ASHA, 120));
    const sending = uploadResumes("o1", [half("a.pdf"), half("b.pdf")]);
    const only = await sentNow(1);
    expect(refreshed).toBe(1);
    expect(bearer(only)).toBe(`Bearer ${fresh}`);
    only.answer(201, { id: "b1" });
    await sending;
  });

  it("is not refreshed when it is fresh", async () => {
    startSession(ending(ASHA, 900));
    const sending = uploadDocumentWithProgress("t1", large(), {});
    (await sentNow(1)).answer(202, DOC);
    await sending;
    expect(refreshed).toBe(0);
  });

  it("sends nothing when the refresh brings another person's token, whose end it is", async () => {
    refreshes = [
      () => new Response(JSON.stringify({ access_token: ending("u-meera", 900) }), { status: 200 }),
    ];
    startSession(ending(ASHA, 120));
    const sending = uploadDocumentWithProgress("t1", large(), {});
    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    await tick();
    expect(xhr.sent).toEqual([]);
    expect(signedOutForSomeoneElse()).toBe(true);
    expect(getAccessToken()).toBeNull();
  });

  it("sends nothing when the refresh is refused, and the session ends", async () => {
    refreshes = [() => new Response(JSON.stringify({ detail: "Expired" }), { status: 401 })];
    startSession(ending(ASHA, 120));
    const sending = uploadDocumentWithProgress("t1", large(), {});
    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    await tick();
    expect(xhr.sent).toEqual([]);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
  });

  it("keeps the session and sends the file when the refresh is not answered", async () => {
    const token = ending(ASHA, 120);
    refreshes = [() => new Response("{}", { status: 503 })];
    startSession(token);
    const sending = uploadDocumentWithProgress("t1", large(), {});
    const only = await sentNow(1);
    expect(bearer(only)).toBe(`Bearer ${token}`);
    only.answer(202, DOC);
    await expect(sending).resolves.toMatchObject({ existed: false });
    expect(ended).not.toHaveBeenCalled();
  });
});

describe("the end of the session", () => {
  it.each<[string, () => void]>([
    ["a sign-out clears the tokens", () => clearTokens()],
    ["somebody signs in on this tab", () => startSession(M)],
  ])("stops the file on its way when %s", async (_case, end) => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    const first = await sentNow(1);
    first.progress(8, 20);

    end();

    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    expect(first.aborted).toBe(true);
  });

  it("stops one of our own files too: every file goes the same way", async () => {
    const sending = uploadDocumentWithProgress("t1", rfp(), {}, "bidder_document");
    const first = await sentNow(1);
    clearTokens();
    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    expect(first.aborted).toBe(true);
  });

  it("leaves a file of the next session alone", async () => {
    clearTokens();
    startSession(A_AGAIN);
    const sending = uploadDocumentWithProgress("t1", rfp(), {});
    (await sentNow(1)).answer(202, DOC);
    await expect(sending).resolves.toMatchObject({ existed: false });
  });
});

// No side door: a file sent any other way would skip the rules above.
describe("XMLHttpRequest", () => {
  const WEB = process.cwd();
  const BUILDS = /new\s+XMLHttpRequest\b/;

  function sourceFiles(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(?:tsx?|jsx?|mjs)$/.test(entry.name) ? [path] : [];
    });
  }

  it("is built by client.ts and by no other file", () => {
    const files = ["src", "kit", "e2e"].flatMap((folder) => sourceFiles(join(WEB, folder)));
    // Read from the real folders: an empty list would pass.
    expect(files.length).toBeGreaterThan(200);

    const building = files
      .filter((path) => BUILDS.test(readFileSync(path, "utf8")))
      .map((path) => relative(WEB, path).replace(/\\/g, "/"));
    expect(building).toEqual(["src/api/client.ts"]);
  });

  // Put together here, so this file does not hold what it looks for.
  const NEW = "new";
  it.each([`${NEW} XMLHttpRequest()`, `const x = ${NEW}  XMLHttpRequest;`])(
    "would be found in %s",
    (line) => {
      expect(line).toMatch(BUILDS);
    },
  );
});

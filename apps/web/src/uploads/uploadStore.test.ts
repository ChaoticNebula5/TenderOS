import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearTokens, setSessionExpiredHandler, startSession } from "../api/client";
import { installFakeXhr } from "../api/testXhr";
import type { SentRequest } from "../api/testXhr";
import { accessTokenOf } from "../auth/testPeople";
import { MAX_FILE_BYTES } from "./uploadLimit";
import { UploadStore } from "./uploadStore";
import type { Batch, FileStep } from "./uploadStore";
import {
  DROPPED_BEFORE_ANSWER,
  DROPPED_WHILE_SENDING,
  NOT_KNOWN,
  NOT_SENT_EMPTY,
  NOT_SENT_TYPE,
  batchShare,
  cardTitle,
  lineWords,
  notAddedFor,
} from "./uploadWords";

// The store against the real client: each file by the fake XMLHttpRequest, the
// bid's documents and the refresh by fetch. What is checked is what goes out,
// in which order, and what each file comes to.

const PORT = { tenderId: "t1", bidName: "Port operations platform", organizationId: "o1" };
const CANAL = { tenderId: "t2", bidName: "Canal automation", organizationId: "o1" };
const DOC = { id: "d1", filename: "x.pdf", sha256: "00" };

const pdf = (name: string, text = `%PDF-1.7 ${name}`) =>
  new File([text], name, { type: "application/pdf" });
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

let xhr: ReturnType<typeof installFakeXhr>;
let store: UploadStore;
let said: string[];
// What reading a bid's documents answers.
let documents: () => Response;
let refreshes: (() => Response)[];
let releaseCard: () => void;

const batchesNow = () => store.getSnapshot().batches;
const filesNow = (batches: readonly Batch[] = batchesNow()) =>
  batches.flatMap((batch) => batch.files.map((file) => [file.name, file.at] as const));
const stepOf = (name: string): FileStep | undefined =>
  filesNow().find(([one]) => one === name)?.[1];
const nameOf = (request: SentRequest) => ((request.body as FormData).get("file") as File).name;

async function sentNow(count: number): Promise<SentRequest> {
  await vi.waitFor(() => expect(xhr.sent).toHaveLength(count));
  return xhr.sent[count - 1];
}

beforeEach(() => {
  startSession(accessTokenOf("u-asha"));
  setSessionExpiredHandler(() => {});
  said = [];
  documents = () => new Response("[]", { status: 200 });
  refreshes = [];
  // jsdom has no crypto.subtle. Node's refuses jsdom's ArrayBuffer, which is of
  // another realm, so the bytes are copied into one of Node's first.
  vi.stubGlobal("crypto", {
    subtle: {
      digest: (algorithm: string, data: ArrayBuffer) =>
        webcrypto.subtle.digest(algorithm, Buffer.from(new Uint8Array(data))),
    },
  });
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === "/auth/refresh") return refreshes.shift()!();
    if (pathname.endsWith("/documents")) return documents();
    throw new Error(`no fetch expected for ${pathname}`);
  });
  xhr = installFakeXhr();
  store = new UploadStore((message) => said.push(message));
  store.start();
  // Home's card for the first bid, which keeps its files on show once they
  // have all arrived ("what is kept" below).
  releaseCard = store.show(PORT.tenderId);
});

afterEach(() => {
  store.stopAll();
  setSessionExpiredHandler(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("files sent", () => {
  it("go one at a time, in the order given, across every bid", async () => {
    store.add(PORT, [pdf("volume 1.pdf"), pdf("volume 2.pdf")]);
    store.add(CANAL, [pdf("scada.pdf")]);

    const first = await sentNow(1);
    expect(nameOf(first)).toBe("volume 1.pdf");
    expect(stepOf("volume 2.pdf")).toEqual({ step: "waiting" });
    expect(stepOf("scada.pdf")).toEqual({ step: "waiting" });

    first.answer(202, DOC);
    const second = await sentNow(2);
    expect(nameOf(second)).toBe("volume 2.pdf");
    expect(new URL(second.url).pathname).toBe("/tenders/t1/documents");

    second.answer(202, DOC);
    const third = await sentNow(3);
    expect(nameOf(third)).toBe("scada.pdf");
    expect(new URL(third.url).pathname).toBe("/tenders/t2/documents");
  });

  it("show their bytes as they go, then that the file is being checked, then added", async () => {
    store.add(PORT, [pdf("rfp.pdf")]);
    const request = await sentNow(1);
    expect(stepOf("rfp.pdf")).toEqual({ step: "sending", sent: 0, total: pdf("rfp.pdf").size });

    request.progress(5, 20);
    expect(stepOf("rfp.pdf")).toEqual({ step: "sending", sent: 5, total: 20 });
    request.progress(20, 20);
    expect(stepOf("rfp.pdf")).toEqual({ step: "checking" });

    request.answer(202, DOC);
    await vi.waitFor(() => expect(stepOf("rfp.pdf")).toEqual({ step: "added" }));
  });

  it("call the same bytes already on the bid what they are, and no failure", async () => {
    store.add(PORT, [pdf("rfp copy.pdf")]);
    (await sentNow(1)).answer(200, DOC);
    await vi.waitFor(() => expect(stepOf("rfp copy.pdf")).toEqual({ step: "already" }));
    expect(said).toEqual([
      "Sending rfp copy.pdf to Port operations platform.",
      "rfp copy.pdf is already on Port operations platform.",
    ]);
  });

  it("say each file's start and end, and never a share of it", async () => {
    store.add(PORT, [pdf("rfp.pdf")]);
    const request = await sentNow(1);
    request.progress(10, 20);
    request.progress(20, 20);
    request.answer(202, DOC);
    await vi.waitFor(() => expect(said).toHaveLength(2));
    expect(said).toEqual([
      "Sending rfp.pdf to Port operations platform.",
      "rfp.pdf added to Port operations platform.",
    ]);
  });
});

describe("what the browser refuses before sending", () => {
  it.each<[string, File, string]>([
    ["another type", new File(["plain words"], "notes.txt"), NOT_SENT_TYPE],
    ["an empty file", new File([], "empty.pdf", { type: "application/pdf" }), NOT_SENT_EMPTY],
  ])("is never sent: %s", async (_case, file, reason) => {
    store.add(PORT, [file]);
    expect(stepOf(file.name)).toEqual({ step: "failed", reason, again: false });
    store.retry(batchesNow()[0].files[0].id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(xhr.sent).toEqual([]);
    expect(said).toEqual([`${file.name} was not added to Port operations platform. ${reason}`]);
  });

  it("lets the next file go", async () => {
    store.add(PORT, [new File(["x"], "notes.txt"), pdf("rfp.pdf")]);
    expect(nameOf(await sentNow(1))).toBe("rfp.pdf");
  });

  it("is a file one byte over the largest it takes, and not one at it", () => {
    const at = new File([new Uint8Array(MAX_FILE_BYTES)], "at.pdf");
    const over = new File([new Uint8Array(MAX_FILE_BYTES + 1)], "over.pdf");
    store.add(PORT, [over, at]);
    expect(stepOf("over.pdf")).toMatchObject({ step: "failed", again: false });
    expect(stepOf("at.pdf")).toMatchObject({ step: "sending" });
  });
});

describe("a refusal from the api", () => {
  // The same bytes sent again would be answered the same way.
  it.each([400, 403, 404, 413, 415])(
    "%i fails with its sentence, and no Try again, which sends nothing",
    async (status) => {
      store.add(PORT, [pdf("damaged.pdf")]);
      (await sentNow(1)).answer(status, { detail: "refused" });
      await vi.waitFor(() =>
        expect(stepOf("damaged.pdf")).toEqual({
          step: "failed",
          reason: notAddedFor(status),
          again: false,
        }),
      );

      store.retry(batchesNow()[0].files[0].id);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(xhr.sent).toHaveLength(1);
    },
  );

  it("a 408 fails with Try again, which sends it once more", async () => {
    store.add(PORT, [pdf("slow.pdf")]);
    (await sentNow(1)).answer(408, {});
    await vi.waitFor(() =>
      expect(stepOf("slow.pdf")).toEqual({ step: "failed", reason: notAddedFor(408), again: true }),
    );

    store.retry(batchesNow()[0].files[0].id);
    const again = await sentNow(2);
    expect(nameOf(again)).toBe("slow.pdf");
    again.answer(202, DOC);
    await vi.waitFor(() => expect(stepOf("slow.pdf")).toEqual({ step: "added" }));
  });

  it("a 5xx the bid's documents do not settle fails with Try again", async () => {
    documents = () => new Response("[]");
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentNow(1)).answer(503, {});
    await vi.waitFor(() =>
      expect(stepOf("rfp.pdf")).toEqual({ step: "failed", reason: notAddedFor(503), again: true }),
    );
  });

  it("a 401 whose refresh got no answer fails with Try again, the session going on", async () => {
    refreshes = [() => new Response("{}", { status: 503 })];
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentNow(1)).answer(401, {});
    await vi.waitFor(() =>
      expect(stepOf("rfp.pdf")).toEqual({ step: "failed", reason: notAddedFor(401), again: true }),
    );
    expect(said.at(-1)).toBe(
      "rfp.pdf was not added to Port operations platform. " +
        "TenderOS could not renew your sign-in just then. It was not added.",
    );

    store.retry(batchesNow()[0].files[0].id);
    const again = await sentNow(2);
    expect(nameOf(again)).toBe("rfp.pdf");
    again.answer(202, DOC);
    await vi.waitFor(() => expect(stepOf("rfp.pdf")).toEqual({ step: "added" }));
  });
});

// "Adding N", the line's "Sending i of n" and the bar count the files of the
// run going now, not those that ended before it.
describe("a new run", () => {
  const port = () => batchesNow().find((batch) => batch.tenderId === PORT.tenderId)!;

  it("replaces a bid's files that have all ended, failed ones too, when more are dropped", async () => {
    store.add(PORT, [pdf("damaged.pdf")]);
    (await sentNow(1)).answer(415, {});
    await vi.waitFor(() => expect(stepOf("damaged.pdf")).toMatchObject({ step: "failed" }));

    store.add(PORT, [pdf("rfp.pdf")]);
    await sentNow(2);
    expect(filesNow().map(([name]) => name)).toEqual(["rfp.pdf"]);
    expect(cardTitle(port())).toBe("Adding 1 document");
    expect(lineWords(port())).toEqual({
      words: "Sending 1 of 1 to Port operations platform",
      percent: 0,
    });
    expect(batchShare(port())).toBe(0);
  });

  it("is one file tried again of three, which alone is counted while it goes", async () => {
    documents = () => new Response("[]");
    store.add(PORT, [pdf("volume 1.pdf"), pdf("volume 2.pdf"), pdf("volume 3.pdf")]);
    (await sentNow(1)).answer(202, DOC);
    (await sentNow(2)).answer(503, {});
    (await sentNow(3)).answer(202, DOC);
    await vi.waitFor(() => expect(cardTitle(port())).toBe("2 documents added"));

    store.retry(port().files[1].id);
    const again = await sentNow(4);
    expect(cardTitle(port())).toBe("Adding 1 document");
    expect(lineWords(port())?.words).toBe("Sending 1 of 1 to Port operations platform");
    expect(batchShare(port())).toBe(0);

    // Once it ends, every line on the card is counted.
    again.answer(202, DOC);
    await vi.waitFor(() => expect(cardTitle(port())).toBe("3 documents added"));
    expect(filesNow().map(([name]) => name)).toEqual([
      "volume 1.pdf",
      "volume 2.pdf",
      "volume 3.pdf",
    ]);
  });

  it("is joined by a file tried again while the others go", async () => {
    documents = () => new Response("[]");
    store.add(PORT, [pdf("volume 1.pdf"), pdf("volume 2.pdf")]);
    (await sentNow(1)).answer(503, {});
    await sentNow(2);
    store.retry(port().files[0].id);
    expect(cardTitle(port())).toBe("Adding 2 documents");
    expect(lineWords(port())?.words).toBe("Sending 2 of 2 to Port operations platform");
  });

  it("is joined by files dropped while it goes", async () => {
    store.add(PORT, [pdf("volume 1.pdf")]);
    await sentNow(1);
    store.add(PORT, [pdf("volume 2.pdf")]);
    expect(cardTitle(port())).toBe("Adding 2 documents");
    expect(lineWords(port())?.words).toBe("Sending 1 of 2 to Port operations platform");
  });
});

describe("a 429", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  async function sentAfter(count: number): Promise<SentRequest> {
    for (let i = 0; i < 20 && xhr.sent.length < count; i++) await vi.advanceTimersByTimeAsync(0);
    expect(xhr.sent).toHaveLength(count);
    return xhr.sent[count - 1];
  }

  it("waits for its Retry-After, sends once more, and then fails", async () => {
    store.add(PORT, [pdf("rfp.pdf"), pdf("annexure.pdf")]);
    (await sentAfter(1)).answer(429, {}, { "Retry-After": "20" });
    await vi.advanceTimersByTimeAsync(0);
    expect(stepOf("rfp.pdf")).toEqual({ step: "busy", seconds: 20 });

    // Counted down in whole seconds, and never said.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stepOf("rfp.pdf")).toEqual({ step: "busy", seconds: 19 });
    await vi.advanceTimersByTimeAsync(17_000);
    expect(stepOf("rfp.pdf")).toEqual({ step: "busy", seconds: 2 });
    expect(said).toEqual(["Sending rfp.pdf to Port operations platform."]);

    await vi.advanceTimersByTimeAsync(1_900);
    expect(xhr.sent).toHaveLength(1);
    // The queue waits too: one file at a time.
    expect(stepOf("annexure.pdf")).toEqual({ step: "waiting" });

    await vi.advanceTimersByTimeAsync(100);
    const again = await sentAfter(2);
    expect(nameOf(again)).toBe("rfp.pdf");
    again.answer(429, {}, { "Retry-After": "20" });
    await vi.advanceTimersByTimeAsync(0);
    expect(stepOf("rfp.pdf")).toEqual({ step: "failed", reason: notAddedFor(429), again: true });

    // The next file goes; the failed one is not sent a third time.
    const next = await sentAfter(3);
    expect(nameOf(next)).toBe("annexure.pdf");
  });

  it("is sent again once it is answered, and is then added", async () => {
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentAfter(1)).answer(429, {}, { "Retry-After": "5" });
    await vi.advanceTimersByTimeAsync(5_000);
    (await sentAfter(2)).answer(202, DOC);
    await vi.advanceTimersByTimeAsync(0);
    expect(stepOf("rfp.pdf")).toEqual({ step: "added" });
  });
});

describe("an answer that never came", () => {
  async function lose(text: string, allSent = true) {
    const file = pdf("rfp.pdf", text);
    store.add(PORT, [file]);
    const request = await sentNow(1);
    request.progress(allSent ? 20 : 8, 20);
    request.drop();
    return file;
  }

  it("is settled as added when the bid has the file's bytes, whatever their name", async () => {
    documents = () =>
      new Response(
        JSON.stringify([{ ...DOC, filename: "renamed.pdf", sha256: sha256("the rfp") }]),
      );
    await lose("the rfp");
    await vi.waitFor(() => expect(stepOf("rfp.pdf")).toEqual({ step: "added" }));
    expect(said.at(-1)).toBe("rfp.pdf added to Port operations platform.");
  });

  it("is settled as not added when the bid does not have them", async () => {
    documents = () => new Response(JSON.stringify([{ ...DOC, sha256: sha256("another file") }]));
    await lose("the rfp");
    await vi.waitFor(() =>
      expect(stepOf("rfp.pdf")).toEqual({
        step: "failed",
        reason: DROPPED_BEFORE_ANSWER,
        again: true,
      }),
    );
  });

  it("says nobody can tell yet when the bid's documents cannot be read either", async () => {
    documents = () => new Response("{}", { status: 503 });
    await lose("the rfp");
    await vi.waitFor(() =>
      expect(stepOf("rfp.pdf")).toEqual({ step: "failed", reason: NOT_KNOWN, again: true }),
    );
  });

  it("is not looked for when the connection went before the last byte", async () => {
    const read = vi.fn(() => new Response("[]"));
    documents = read;
    await lose("the rfp", false);
    await vi.waitFor(() =>
      expect(stepOf("rfp.pdf")).toEqual({
        step: "failed",
        reason: DROPPED_WHILE_SENDING,
        again: true,
      }),
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("is looked for after a 5xx too, which may have come after the file was stored", async () => {
    documents = () => new Response(JSON.stringify([{ ...DOC, sha256: sha256("the rfp") }]));
    store.add(PORT, [pdf("rfp.pdf", "the rfp")]);
    (await sentNow(1)).answer(502, "<html>Bad gateway</html>");
    await vi.waitFor(() => expect(stepOf("rfp.pdf")).toEqual({ step: "added" }));
  });
});

describe("the end of the session", () => {
  it("stops the file on its way and sends no other, and says what did not arrive", async () => {
    store.add(PORT, [pdf("volume 1.pdf"), pdf("volume 2.pdf")]);
    const first = await sentNow(1);
    first.progress(8, 20);

    clearTokens();

    await vi.waitFor(() => expect(first.aborted).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(xhr.sent).toHaveLength(1);
    expect(said).toEqual(["Sending volume 1.pdf to Port operations platform."]);
    expect(store.stopAll()).toEqual({ notSent: ["volume 1.pdf", "volume 2.pdf"], maybe: [] });
    expect(batchesNow()).toEqual([]);
  });

  it("drops the file when a refresh brings somebody else's token", async () => {
    refreshes = [
      () =>
        new Response(JSON.stringify({ access_token: accessTokenOf("u-meera") }), { status: 200 }),
    ];
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentNow(1)).answer(401, {});
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(xhr.sent).toHaveLength(1);
    expect(stepOf("rfp.pdf")).toMatchObject({ step: "sending" });
    expect(store.stopAll().notSent).toEqual(["rfp.pdf"]);
  });

  it("calls a file whose bytes had all gone one that may have arrived", async () => {
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentNow(1)).progress(20, 20);
    expect(store.stopAll()).toEqual({ notSent: [], maybe: ["rfp.pdf"] });
  });

  it("leaves nothing to take once the session has changed", () => {
    clearTokens();
    store.add(PORT, [pdf("rfp.pdf")]);
    expect(batchesNow()).toEqual([]);
  });
});

describe("the bids a card shows", () => {
  it("are in the snapshot, and a change to them is news to whoever listens", () => {
    const heard = vi.fn();
    store.subscribe(heard);
    expect([...store.getSnapshot().onCard]).toEqual([PORT.tenderId]);

    const releaseCanal = store.show(CANAL.tenderId);
    expect(heard).toHaveBeenCalledTimes(1);
    expect([...store.getSnapshot().onCard]).toEqual([PORT.tenderId, CANAL.tenderId]);

    releaseCanal();
    expect(heard).toHaveBeenCalledTimes(2);
    expect([...store.getSnapshot().onCard]).toEqual([PORT.tenderId]);
  });

  it("keep a bid while any card still shows it", () => {
    const second = store.show(PORT.tenderId);
    releaseCard();
    expect(store.getSnapshot().onCard.has(PORT.tenderId)).toBe(true);
    second();
    expect(store.getSnapshot().onCard.has(PORT.tenderId)).toBe(false);
  });

  it("give the same snapshot back until something changes", () => {
    expect(store.getSnapshot()).toBe(store.getSnapshot());
  });
});

describe("what is kept", () => {
  it("is a bid whose files all arrived only while a card shows it", async () => {
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentNow(1)).answer(202, DOC);
    await vi.waitFor(() => expect(stepOf("rfp.pdf")).toEqual({ step: "added" }));

    releaseCard();
    expect(batchesNow()).toEqual([]);
  });

  it("goes at once with no card to show it", async () => {
    releaseCard();
    store.add(PORT, [pdf("rfp.pdf")]);
    (await sentNow(1)).answer(202, DOC);
    await vi.waitFor(() => expect(batchesNow()).toEqual([]));
  });

  it("is a failed file until it is dismissed", async () => {
    releaseCard();
    store.add(PORT, [pdf("rfp.pdf"), pdf("damaged.pdf")]);
    (await sentNow(1)).answer(202, DOC);
    (await sentNow(2)).answer(415, {});
    await vi.waitFor(() => expect(stepOf("damaged.pdf")).toMatchObject({ step: "failed" }));
    expect(filesNow().map(([name]) => name)).toEqual(["rfp.pdf", "damaged.pdf"]);

    const failed = batchesNow()[0].files[1];
    store.dismiss(failed.id);
    expect(batchesNow()).toEqual([]);
  });

  it("is never a file still on its way: Dismiss waits for its end", async () => {
    store.add(PORT, [pdf("rfp.pdf")]);
    await sentNow(1);
    store.dismiss(batchesNow()[0].files[0].id);
    expect(filesNow()).toHaveLength(1);
  });
});

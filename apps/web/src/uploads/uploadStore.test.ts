import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { ApiError, clearTokens, setSessionExpiredHandler, startSession } from "../api/client";
import type { DocumentResponse, FileSending } from "../api/client";
import { installFakeXhr } from "../api/testXhr";
import type { SentRequest } from "../api/testXhr";
import { accessTokenOf } from "../auth/testPeople";
import type { Settled } from "./settleUpload";
import { MAX_FILE_BYTES } from "./uploadLimit";
import { UploadStore } from "./uploadStore";
import type { Batch, FileStep, StoreParts } from "./uploadStore";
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
  notReplacedFor,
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

  it("carry the kind they were given as in the form, and no field when none was", async () => {
    store.add(PORT, [pdf("form.pdf")], { list: "ours" });
    store.add(PORT, [pdf("rfp.pdf")], { list: "client" });
    const kindOf = (request: SentRequest) => (request.body as FormData).get("kind");
    const first = await sentNow(1);
    expect(kindOf(first)).toBe("bidder_document");
    first.answer(202, DOC);
    expect(kindOf(await sentNow(2))).toBeNull();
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

// The Bid page's "Replace the file". By the real client first, for the route;
// then with the store's parts stood in for, so each answer is given by hand.
describe("a replacement of one of the bid's documents", () => {
  const OLD = { id: "doc-1", filename: "Annexure B.pdf" };
  const NEWER = "Annexure B v2.pdf";

  describe("by the real client", () => {
    it("goes to the document's own replacement route, and is then replaced", async () => {
      store.replace(PORT, OLD, pdf(NEWER));
      const request = await sentNow(1);
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/documents/doc-1/replacement");
      expect(nameOf(request)).toBe(NEWER);

      request.answer(202, DOC);
      await vi.waitFor(() => expect(stepOf(NEWER)).toEqual({ step: "added" }));
      expect(xhr.sent).toHaveLength(1);
      expect(said).toEqual([
        "Sending Annexure B v2.pdf to Port operations platform.",
        "Annexure B v2.pdf replaced Annexure B.pdf on Port operations platform.",
      ]);
    });

    it("reads the api's code from a refusal's body for its sentence", async () => {
      store.replace(PORT, OLD, pdf(NEWER));
      (await sentNow(1)).answer(409, {
        error: { code: "DOCUMENT_SUPERSEDED", message: "The document has a newer version." },
      });
      await vi.waitFor(() =>
        expect(stepOf(NEWER)).toEqual({
          step: "failed",
          reason: "This file has already been replaced. The page shows the newer one.",
          again: false,
        }),
      );
    });
  });

  describe("with the store's parts stood in for", () => {
    interface Going {
      // The bid for an upload, the document for a replacement.
      to: string;
      file: File;
      sending: FileSending;
      answer: (existed?: boolean) => void;
      fail: (err: unknown) => void;
    }

    let uploads: Going[];
    let replacements: Going[];
    // Each second of a 429's wait, ended by hand.
    let waits: (() => void)[];
    let settled: Settled;
    let parts: { [Part in keyof StoreParts]: Mock<StoreParts[Part]> };
    let own: UploadStore;
    let heard: string[];

    const record = (list: Going[]) => (to: string, file: File, sending: FileSending) =>
      new Promise<{ existed: boolean; document: DocumentResponse }>((resolve, reject) => {
        list.push({
          to,
          file,
          sending,
          answer: (existed = false) =>
            resolve({ existed, document: { id: `now-${file.name}` } as DocumentResponse }),
          fail: reject,
        });
      });

    const ownFiles = () => own.getSnapshot().batches.flatMap((batch) => batch.files);
    const fileOf = (name: string) => ownFiles().find((file) => file.name === name);
    const atOf = (name: string) => fileOf(name)?.at;
    async function replacing(count = 1): Promise<Going> {
      await vi.waitFor(() => expect(replacements).toHaveLength(count));
      return replacements[count - 1];
    }
    const refusal = (status: number, code?: string) =>
      new ApiError(status, code === undefined ? {} : { error: { code, message: "Refused." } });
    const notReplaced = (reason: string) =>
      `${NEWER} did not replace Annexure B.pdf on Port operations platform. ${reason}`;

    beforeEach(() => {
      uploads = [];
      replacements = [];
      waits = [];
      heard = [];
      settled = { on: "not-there" };
      parts = {
        send: vi.fn(record(uploads)),
        replace: vi.fn(record(replacements)),
        settle: vi.fn(async () => settled),
        wait: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              waits.push(resolve);
            }),
        ),
      };
      own = new UploadStore((message) => heard.push(message), parts);
      own.start();
      own.show(PORT.tenderId);
    });

    afterEach(() => {
      own.stopAll();
    });

    it("is sent with the document's id, marked with what it replaces, and never as an upload", async () => {
      const file = pdf(NEWER);
      own.replace(PORT, OLD, file);
      const sent = await replacing();
      expect(sent.to).toBe("doc-1");
      expect(sent.file).toBe(file);
      expect(fileOf(NEWER)?.replaces).toEqual({ documentId: "doc-1", name: "Annexure B.pdf" });

      sent.answer();
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "added" }));
      expect(fileOf(NEWER)?.replaces).toEqual({ documentId: "doc-1", name: "Annexure B.pdf" });
      expect(parts.replace).toHaveBeenCalledTimes(1);
      expect(parts.send).not.toHaveBeenCalled();
      expect(heard).toEqual([
        "Sending Annexure B v2.pdf to Port operations platform.",
        "Annexure B v2.pdf replaced Annexure B.pdf on Port operations platform.",
      ]);
    });

    it("shows its bytes as they go, then that the file is being checked, as an upload does", async () => {
      const file = pdf(NEWER);
      own.replace(PORT, OLD, file);
      const sent = await replacing();
      expect(atOf(NEWER)).toEqual({ step: "sending", sent: 0, total: file.size });

      sent.sending.onSent?.(5, 20);
      expect(atOf(NEWER)).toEqual({ step: "sending", sent: 5, total: 20 });
      sent.sending.onSent?.(20, 20);
      expect(atOf(NEWER)).toEqual({ step: "checking" });

      sent.answer();
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "added" }));
    });

    it("calls the same bytes already there what they are, and no failure", async () => {
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).answer(true);
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "already" }));
      expect(heard.at(-1)).toBe("Annexure B v2.pdf is already on Port operations platform.");
    });

    it("waits out a 429 a second at a time, is sent again the same way, and then fails", async () => {
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).fail(new ApiError(429, {}, 2));
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "busy", seconds: 2 }));
      expect(parts.wait).toHaveBeenLastCalledWith(1000, expect.any(AbortSignal));

      waits[0]();
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "busy", seconds: 1 }));
      expect(replacements).toHaveLength(1);

      waits[1]();
      const again = await replacing(2);
      expect(again.to).toBe("doc-1");
      expect(parts.send).not.toHaveBeenCalled();
      // The wait is not said.
      expect(heard).toEqual(["Sending Annexure B v2.pdf to Port operations platform."]);

      again.fail(new ApiError(429, {}, 2));
      await vi.waitFor(() =>
        expect(atOf(NEWER)).toEqual({
          step: "failed",
          reason: "TenderOS was busy and is still busy. Try again in a minute.",
          again: true,
        }),
      );
      expect(parts.wait).toHaveBeenCalledTimes(2);
      expect(replacements).toHaveLength(2);
    });

    it("is replaced when the send after a 429's wait is answered", async () => {
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).fail(new ApiError(429, {}, 1));
      await vi.waitFor(() => expect(waits).toHaveLength(1));
      waits[0]();
      (await replacing(2)).answer();
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "added" }));
    });

    it.each<[number, string, string, boolean]>([
      [403, "DOCUMENT_RESTRICTED", "Your role cannot replace this file.", false],
      [
        409,
        "DOCUMENT_SUPERSEDED",
        "This file has already been replaced. The page shows the newer one.",
        false,
      ],
      [409, "DOCUMENT_DUPLICATE", "That file is already on this bid.", false],
      [
        422,
        "DOCUMENT_KIND_INVALID",
        "A pricing workbook can only be replaced by an Excel (.xlsx) file.",
        false,
      ],
      // These three pass with time, so the line keeps its "Try again".
      [
        409,
        "DOCUMENT_BEING_READ",
        "TenderOS is reading this file for requirements. It can be replaced once that ends.",
        true,
      ],
      [
        409,
        "PRICING_CHECK_RUNNING",
        "TenderOS is checking the pricing. The workbook can be replaced once that ends.",
        true,
      ],
      [
        409,
        "SUBMISSION_PACK_BUILDING",
        "TenderOS is making the submission pack. The file can be replaced once that ends.",
        true,
      ],
    ])("a %i %s fails with its own sentence: %s", async (status, code, reason, again) => {
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).fail(refusal(status, code));
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "failed", reason, again }));
      expect(reason).toBe(notReplacedFor(status, code));
      expect(heard.at(-1)).toBe(notReplaced(reason));
      // A refusal is an answer: the bid's documents are not read to see.
      expect(parts.settle).not.toHaveBeenCalled();
    });

    it.each<[number, string, boolean]>([
      [404, "This file is no longer on the bid.", false],
      [403, "Your role cannot replace this file.", false],
      [408, "The file took too long to reach TenderOS. It was not replaced.", true],
    ])("a %i with no code fails with its sentence: %s", async (status, reason, again) => {
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).fail(refusal(status));
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "failed", reason, again }));
    });

    it("is sent again as a replacement by Try again, and not at all when that cannot help", async () => {
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).fail(refusal(409, "DOCUMENT_BEING_READ"));
      await vi.waitFor(() => expect(atOf(NEWER)).toMatchObject({ step: "failed", again: true }));

      own.retry(fileOf(NEWER)!.id);
      const again = await replacing(2);
      expect(again.to).toBe("doc-1");
      expect(parts.send).not.toHaveBeenCalled();

      again.fail(refusal(409, "DOCUMENT_SUPERSEDED"));
      await vi.waitFor(() => expect(atOf(NEWER)).toMatchObject({ step: "failed", again: false }));
      own.retry(fileOf(NEWER)!.id);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(replacements).toHaveLength(2);
    });

    it("after a 5xx, reads the bid's documents, and fails in a replacement's words when it is not there", async () => {
      const file = pdf(NEWER);
      own.replace(PORT, OLD, file);
      (await replacing()).fail(refusal(503));
      const reason = "TenderOS had a problem taking this file. It was not replaced.";
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "failed", reason, again: true }));
      expect(parts.settle).toHaveBeenCalledTimes(1);
      expect(parts.settle).toHaveBeenCalledWith(PORT.tenderId, file);
      expect(heard.at(-1)).toBe(notReplaced(reason));
    });

    it("after a 5xx, is replaced when the bid's documents have its bytes", async () => {
      settled = { on: "the-bid", documentId: "doc-2" };
      own.replace(PORT, OLD, pdf(NEWER));
      (await replacing()).fail(refusal(502));
      await vi.waitFor(() => expect(atOf(NEWER)).toEqual({ step: "added" }));
      expect(fileOf(NEWER)?.documentId).toBe("doc-2");
      expect(heard.at(-1)).toBe(
        "Annexure B v2.pdf replaced Annexure B.pdf on Port operations platform.",
      );
    });

    it("looks for it on the bid when no answer came once every byte had gone", async () => {
      own.replace(PORT, OLD, pdf(NEWER));
      const sent = await replacing();
      sent.sending.onSent?.(20, 20);
      sent.fail(new TypeError("Failed to fetch"));
      await vi.waitFor(() =>
        expect(atOf(NEWER)).toEqual({ step: "failed", reason: DROPPED_BEFORE_ANSWER, again: true }),
      );
      expect(parts.settle).toHaveBeenCalledTimes(1);
    });

    it("says nobody can tell yet when the bid's documents cannot be read either", async () => {
      settled = { on: "unknown" };
      own.replace(PORT, OLD, pdf(NEWER));
      const sent = await replacing();
      sent.sending.onSent?.(20, 20);
      sent.fail(new TypeError("Failed to fetch"));
      await vi.waitFor(() =>
        expect(atOf(NEWER)).toEqual({ step: "failed", reason: NOT_KNOWN, again: true }),
      );
    });

    it("is not looked for when the connection went before the last byte", async () => {
      own.replace(PORT, OLD, pdf(NEWER));
      const sent = await replacing();
      sent.sending.onSent?.(8, 20);
      sent.fail(new TypeError("Failed to fetch"));
      await vi.waitFor(() =>
        expect(atOf(NEWER)).toEqual({ step: "failed", reason: DROPPED_WHILE_SENDING, again: true }),
      );
      expect(parts.settle).not.toHaveBeenCalled();
    });

    // Where on the Documents page a file was given decides the kind it is sent
    // as, and the kind goes with every try.
    describe("an added file's kind", () => {
      const FORM = "Signed form.pdf";
      const kinds = () => parts.send.mock.calls.map((call) => call[3]);
      async function sending(count = 1): Promise<Going> {
        await vi.waitFor(() => expect(uploads).toHaveLength(count));
        return uploads[count - 1];
      }

      it.each<[string, string, Parameters<UploadStore["add"]>[2], string | undefined]>([
        // Home, New bid and the Bid page say nothing, and neither does the store.
        ["given with nothing said", FORM, undefined, undefined],
        ["given as the client's", FORM, { list: "client" }, undefined],
        ["given as ours", FORM, { list: "ours" }, "bidder_document"],
        ["an Excel file given as ours", "Rates.XLSX", { list: "ours" }, "pricing_workbook"],
        // The api's guess would go by the name, and open it to everyone.
        [
          "one of ours with the name of an annexure",
          "Annexure_B_prices.xlsx",
          { list: "ours" },
          "pricing_workbook",
        ],
        ["the client's, whatever is in it", "Rates.xlsx", { list: "client" }, undefined],
        [
          "an Excel file somebody answered for",
          "Rates.xlsx",
          { list: "ours", kind: "bidder_document", forItem: "i1" },
          "bidder_document",
        ],
        [
          "an Excel file that holds our prices",
          "Rates.xlsx",
          { list: "ours", kind: "pricing_workbook", forItem: "i1" },
          "pricing_workbook",
        ],
      ])("%s", async (_case, name, as, kind) => {
        own.add(PORT, [pdf(name)], as);
        await sending();
        expect(kinds()).toEqual([kind]);
        expect(fileOf(name)?.list).toBe(as?.list);
        expect(fileOf(name)?.forItem).toBe(as?.forItem);
        if (kind === undefined) expect(fileOf(name)).not.toHaveProperty("kind");
      });

      it("goes with Try again", async () => {
        own.add(PORT, [pdf(FORM)], { list: "ours" });
        (await sending()).fail(refusal(408));
        await vi.waitFor(() => expect(atOf(FORM)).toMatchObject({ step: "failed", again: true }));
        own.retry(fileOf(FORM)!.id);
        await sending(2);
        expect(kinds()).toEqual(["bidder_document", "bidder_document"]);
      });

      it("goes with the send after a 429", async () => {
        own.add(PORT, [pdf(FORM)], { list: "ours" });
        (await sending()).fail(new ApiError(429, {}, 1));
        await vi.waitFor(() => expect(waits).toHaveLength(1));
        waits[0]();
        await sending(2);
        expect(kinds()).toEqual(["bidder_document", "bidder_document"]);
      });

      it("goes with Try again after an answer that never came", async () => {
        own.add(PORT, [pdf(FORM)], { list: "ours", forItem: "i1" });
        const sent = await sending();
        sent.sending.onSent?.(20, 20);
        sent.fail(new TypeError("Failed to fetch"));
        await vi.waitFor(() => expect(atOf(FORM)).toMatchObject({ step: "failed", again: true }));
        own.retry(fileOf(FORM)!.id);
        await sending(2);
        expect(kinds()).toEqual(["bidder_document", "bidder_document"]);
        expect(fileOf(FORM)?.forItem).toBe("i1");
      });
    });

    // Somebody said that the new file holds our prices. Lost on a second try, it
    // would go in as open as the file it replaces.
    describe("a replacement's kind", () => {
      const RATES = "Rates.xlsx";
      const kinds = () => parts.replace.mock.calls.map((call) => call[3]);
      const give = () => own.replace(PORT, OLD, pdf(RATES), "pricing_workbook");
      const TWICE = ["pricing_workbook", "pricing_workbook"];

      it("is sent when it was said, and not made up when it was not", async () => {
        own.replace(PORT, OLD, pdf(RATES));
        (await replacing()).answer();
        await vi.waitFor(() => expect(atOf(RATES)).toEqual({ step: "added" }));
        expect(fileOf(RATES)).not.toHaveProperty("kind");
        own.replace(PORT, OLD, pdf("Rates v2.xlsx"), "pricing_workbook");
        await replacing(2);
        expect(kinds()).toEqual([undefined, "pricing_workbook"]);
        expect(fileOf("Rates v2.xlsx")?.kind).toBe("pricing_workbook");
      });

      it("goes with Try again", async () => {
        give();
        (await replacing()).fail(refusal(409, "DOCUMENT_BEING_READ"));
        await vi.waitFor(() => expect(atOf(RATES)).toMatchObject({ step: "failed", again: true }));
        own.retry(fileOf(RATES)!.id);
        await replacing(2);
        expect(kinds()).toEqual(TWICE);
      });

      it("goes with the send after a 429", async () => {
        give();
        (await replacing()).fail(new ApiError(429, {}, 1));
        await vi.waitFor(() => expect(waits).toHaveLength(1));
        waits[0]();
        await replacing(2);
        expect(kinds()).toEqual(TWICE);
      });

      it("goes with Try again after an answer that never came", async () => {
        give();
        const sent = await replacing();
        sent.sending.onSent?.(20, 20);
        sent.fail(new TypeError("Failed to fetch"));
        await vi.waitFor(() => expect(atOf(RATES)).toMatchObject({ step: "failed", again: true }));
        own.retry(fileOf(RATES)!.id);
        await replacing(2);
        expect(kinds()).toEqual(TWICE);
      });
    });

    describe("the bid's document a file became", () => {
      it("is known from the answer, for a new file and one already there", async () => {
        own.add(PORT, [pdf("a.pdf"), pdf("b.pdf")]);
        await vi.waitFor(() => expect(uploads).toHaveLength(1));
        expect(fileOf("a.pdf")).not.toHaveProperty("documentId");
        uploads[0].answer();
        await vi.waitFor(() => expect(uploads).toHaveLength(2));
        uploads[1].answer(true);
        await vi.waitFor(() => expect(atOf("b.pdf")).toEqual({ step: "already" }));
        expect(fileOf("a.pdf")?.documentId).toBe("now-a.pdf");
        expect(fileOf("b.pdf")?.documentId).toBe("now-b.pdf");
      });

      it("is found among the bid's files when the answer was lost, and not made up", async () => {
        settled = { on: "the-bid", documentId: "doc-9" };
        own.add(PORT, [pdf("a.pdf")]);
        await vi.waitFor(() => expect(uploads).toHaveLength(1));
        uploads[0].fail(refusal(503));
        await vi.waitFor(() => expect(atOf("a.pdf")).toEqual({ step: "added" }));
        expect(fileOf("a.pdf")?.documentId).toBe("doc-9");

        settled = { on: "not-there" };
        own.add(PORT, [pdf("b.pdf")]);
        await vi.waitFor(() => expect(uploads).toHaveLength(2));
        uploads[1].fail(refusal(503));
        await vi.waitFor(() => expect(atOf("b.pdf")).toMatchObject({ step: "failed" }));
        expect(fileOf("b.pdf")).not.toHaveProperty("documentId");
      });
    });

    it("joins the bid's files that are going, and waits its turn", async () => {
      own.add(PORT, [pdf("volume 1.pdf")]);
      await vi.waitFor(() => expect(uploads).toHaveLength(1));
      own.replace(PORT, OLD, pdf(NEWER));

      const batches = own.getSnapshot().batches;
      expect(batches).toHaveLength(1);
      const [batch] = batches;
      expect(batch.files.map((file) => file.name)).toEqual(["volume 1.pdf", NEWER]);
      expect(batch.files.map((file) => file.run)).toEqual([batch.run, batch.run]);
      // Only the replacement is marked.
      expect(batch.files[0]).not.toHaveProperty("replaces");
      expect(cardTitle(batch)).toBe("Adding 2 documents");
      expect(lineWords(batch)?.words).toBe("Sending 1 of 2 to Port operations platform");
      expect(atOf(NEWER)).toEqual({ step: "waiting" });
      expect(replacements).toHaveLength(0);

      uploads[0].answer();
      const sent = await replacing();
      expect(sent.to).toBe("doc-1");
      expect(uploads).toHaveLength(1);
      expect(uploads[0].to).toBe(PORT.tenderId);
    });

    it("starts a new run on a bid whose files have all ended, as added files do", async () => {
      own.add(PORT, [pdf("volume 1.pdf")]);
      await vi.waitFor(() => expect(uploads).toHaveLength(1));
      uploads[0].answer();
      await vi.waitFor(() => expect(atOf("volume 1.pdf")).toEqual({ step: "added" }));
      const before = own.getSnapshot().batches[0].run;

      own.replace(PORT, OLD, pdf(NEWER));
      const [batch] = own.getSnapshot().batches;
      expect(batch.files.map((file) => file.name)).toEqual([NEWER]);
      expect(batch.run).toBeGreaterThan(before);
      expect(cardTitle(batch)).toBe("Adding 1 document");
    });

    it("is refused by the browser's own check like any file, and then never sent", async () => {
      own.replace(PORT, OLD, new File(["plain words"], "notes.txt"));
      expect(atOf("notes.txt")).toEqual({ step: "failed", reason: NOT_SENT_TYPE, again: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(parts.replace).not.toHaveBeenCalled();
      expect(heard).toEqual([
        `notes.txt did not replace Annexure B.pdf on Port operations platform. ${NOT_SENT_TYPE}`,
      ]);
    });
  });
});

import type { Page } from "@playwright/test";

// Files added to Home's card, for the harness's states of the drop zone and
// the upload line (screens.ts) and for uploads.spec.ts. The bids the harness
// shows are made up (madeUpBids.ts), so their files never reach the api: the
// send is held, to show the files on their way, or answered here.

// A file's send to a bid, and nothing else that ends in /documents (the bid's
// documents are read at that address too, with GET).
const SEND = /\/api\/tenders\/[^/]+\/documents$/;

export function smallPdf(name: string, bytes = 4096) {
  const head = "%PDF-1.4\n";
  return {
    name,
    mimeType: "application/pdf",
    buffer: Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, bytes - head.length), 32)]),
  };
}

// The browser sends at this many bytes a second (Chromium's own throttling),
// so a file is seen on its way with its real share sent. A held route would
// not do: the browser reports no progress for a request held before it goes.
// The made-up bid is not the api's, so the send ends in a refusal, long after
// a check of the state is done.
export async function slowUploads(page: Page, bytesPerSecond: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: bytesPerSecond,
  });
}

// Every send is answered with this status, as the api words it. With
// documents, the bid's documents are read as that list: after a 5xx the
// browser looks for the file there (settleUpload.ts), and an empty list means
// it did not arrive.
export async function answerSends(
  page: Page,
  status: number,
  code: string,
  documents?: unknown[],
): Promise<void> {
  await page.route(SEND, async (route) => {
    if (route.request().method() !== "POST") {
      if (documents === undefined) return route.fallback();
      return route.fulfill({ status: 200, json: documents });
    }
    await route.fulfill({ status, json: { error: { code, message: code } } });
  });
}

// Chooses files on the first "Add the tender documents" card, as its "browse"
// would.
export async function chooseOnCard(
  page: Page,
  files: ReturnType<typeof smallPdf>[],
): Promise<void> {
  const card = page
    .getByRole("region", { name: "Needs you" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Add the tender documents" }) })
    .first();
  await card.locator('input[type="file"]').setInputFiles(files);
}

// Files dragged in over the window and held there: every drop zone shows its
// drop state. No drop follows.
export async function dragFilesOver(page: Page, count: number): Promise<void> {
  await page.evaluate((n) => {
    const data = new DataTransfer();
    for (let i = 0; i < n; i += 1) {
      data.items.add(new File(["%PDF-1.4"], `file ${i + 1}.pdf`, { type: "application/pdf" }));
    }
    document.body.dispatchEvent(
      new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data }),
    );
  }, count);
}

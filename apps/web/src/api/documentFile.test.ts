import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessTokenOf } from "../auth/testPeople";
import {
  ApiError,
  OBJECT_URL_LIFETIME_MS,
  documentRestrictedTo,
  fetchDocumentFile,
  filenameFromDisposition,
  listPricingLineItems,
  openTabForFile,
  presentDocumentFile,
  setSessionExpiredHandler,
  startSession,
} from "./client";

// PR 54 (decision 0150): a document's file is fetched with the session's
// token and held as a Blob. A Blob keeps none of the response's headers and
// a blob: URL has this page's own origin, so a web page opened from one
// would run script as TenderOS. These tests hold the rule that the client,
// not the response, decides what the Blob is:
//
// - the Blob's type is application/pdf or application/octet-stream, never
//   the response's Content-Type;
// - a file opens in a tab only when the server answered inline, said PDF,
//   and the bytes start as a PDF; anything else is saved through a download
//   link;
// - the object URL is revoked after it is used.

const PDF = "application/pdf";
const SAVED = "application/octet-stream";
const PDF_BYTES = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n";
const HTML_BYTES = "<!doctype html><script>fetch('/api/auth/me')</script>";

interface Call {
  path: string;
  headers: Record<string, string>;
}

let calls: Call[] = [];

function stubFetch(answer: (call: Call) => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const call: Call = {
        path: url.pathname + url.search,
        headers: { ...(init?.headers as Record<string, string>) },
      };
      calls.push(call);
      return answer(call);
    }),
  );
}

function file(body: string, contentType: string | null, disposition: string | null): Response {
  const headers: Record<string, string> = {};
  if (contentType !== null) headers["Content-Type"] = contentType;
  if (disposition !== null) headers["Content-Disposition"] = disposition;
  return new Response(new TextEncoder().encode(body), { status: 200, headers });
}

async function text(blob: Blob): Promise<string> {
  return new TextDecoder().decode(await blob.arrayBuffer());
}

beforeEach(() => {
  calls = [];
  startSession("access");
});

afterEach(() => {
  setSessionExpiredHandler(null);
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("fetchDocumentFile decides what the Blob is", () => {
  it("a PDF answered inline is viewable, typed application/pdf by the client", async () => {
    stubFetch(() => file(PDF_BYTES, PDF, `inline; filename="rfp.pdf"; filename*=UTF-8''rfp.pdf`));

    const fetched = await fetchDocumentFile("doc-1");

    expect(fetched.viewable).toBe(true);
    expect(fetched.blob.type).toBe(PDF);
    expect(fetched.filename).toBe("rfp.pdf");
    expect(await text(fetched.blob)).toBe(PDF_BYTES);
    expect(calls).toEqual([
      { path: "/documents/doc-1/file", headers: { Authorization: "Bearer access" } },
    ]);
  });

  // Each of these has an inline disposition and is still saved as bytes:
  // the type the response claims is never the Blob's type.
  it.each([
    ["text/html", HTML_BYTES],
    ["text/html; charset=utf-8", HTML_BYTES],
    ["image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"],
    ["application/xhtml+xml", HTML_BYTES],
    ["text/javascript", "alert(1)"],
    // PDF bytes under a non-PDF type: still saved.
    ["text/html", PDF_BYTES],
    ["application/octet-stream", PDF_BYTES],
  ])("a response served as %s with an inline disposition is saved", async (type, body) => {
    stubFetch(() => file(body, type, `inline; filename="page.html"`));

    const fetched = await fetchDocumentFile("doc-1");

    expect(fetched.viewable).toBe(false);
    expect(fetched.blob.type).toBe(SAVED);
    expect(await text(fetched.blob)).toBe(body);
  });

  it("a response with no Content-Type at all is saved", async () => {
    stubFetch(() => file(PDF_BYTES, null, `inline; filename="rfp.pdf"`));

    const fetched = await fetchDocumentFile("doc-1");

    expect([fetched.viewable, fetched.blob.type]).toEqual([false, SAVED]);
  });

  it("a web page served as application/pdf with an inline disposition is saved", async () => {
    stubFetch(() => file(HTML_BYTES, PDF, `inline; filename="rfp.pdf"`));

    const fetched = await fetchDocumentFile("doc-1");

    expect([fetched.viewable, fetched.blob.type]).toEqual([false, SAVED]);
  });

  it.each([
    `attachment; filename="rfp.pdf"`,
    `ATTACHMENT; filename="rfp.pdf"`,
    // Not the inline disposition: a name that contains the word.
    `attachment; filename="inline.pdf"`,
    `attachment; filename="x"; inline`,
    null,
    "",
  ])("a PDF opens only with an inline disposition (%s is saved)", async (disposition) => {
    stubFetch(() => file(PDF_BYTES, PDF, disposition));

    const fetched = await fetchDocumentFile("doc-1");

    expect([fetched.viewable, fetched.blob.type]).toEqual([false, SAVED]);
  });

  it("the other validated types are saved under their names", async () => {
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    stubFetch(() => file("PK docx", docx, `attachment; filename="scope.docx"`));

    const fetched = await fetchDocumentFile("doc-1");

    expect([fetched.viewable, fetched.blob.type, fetched.filename]).toEqual([
      false,
      SAVED,
      "scope.docx",
    ]);
  });
});

describe("the file's name", () => {
  it("is read from filename* before filename, and decoded", () => {
    const header = `attachment; filename="____.pdf"; filename*=UTF-8''%E0%A4%A8%E0%A4%BF%E0%A4%B5%E0%A4%BF%E0%A4%A6%E0%A4%BE.pdf`;
    expect(filenameFromDisposition(header)).toBe("निविदा.pdf");
    expect(filenameFromDisposition(`inline; filename*=UTF-8''a%20b%3Bc.pdf`)).toBe("a b;c.pdf");
  });

  it("falls back to filename, then to a fixed name", () => {
    expect(filenameFromDisposition(`attachment; filename="rates.xlsx"`)).toBe("rates.xlsx");
    // A malformed escape in filename*: the plain name is used.
    expect(filenameFromDisposition(`attachment; filename="r.pdf"; filename*=UTF-8''%E0%A4`)).toBe(
      "r.pdf",
    );
    for (const header of [null, "", "attachment", `attachment; filename=""`]) {
      expect(filenameFromDisposition(header)).toBe("document");
    }
  });

  it("is never a path", () => {
    expect(filenameFromDisposition(`attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd`)).toBe(
      ".._.._etc_passwd",
    );
    expect(filenameFromDisposition(`attachment; filename*=UTF-8''a%5Cb%0D%0Ac.pdf`)).toBe(
      "a_b__c.pdf",
    );
  });
});

describe("presentDocumentFile", () => {
  let clicked: HTMLAnchorElement[];
  let created: Blob[];
  let revoked: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    clicked = [];
    created = [];
    revoked = [];
    // jsdom has neither; a real browser has both.
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return `blob:http://localhost/${created.length}`;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      // A copy of what the browser was handed at the moment of the click.
      clicked.push(this.cloneNode() as HTMLAnchorElement);
    });
  });

  const pdf = () => ({
    filename: "rfp.pdf",
    viewable: true,
    blob: new Blob([PDF_BYTES], { type: PDF }),
  });
  const saved = () => ({
    filename: "rates.xlsx",
    viewable: false,
    blob: new Blob(["PK"], { type: SAVED }),
  });

  it("opens a viewable PDF in a new tab at the page asked for", () => {
    presentDocumentFile(pdf(), 3);

    expect(clicked).toHaveLength(1);
    const [link] = clicked;
    expect(link.getAttribute("href")).toBe("blob:http://localhost/1#page=3");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.hasAttribute("download")).toBe(false);
    expect(document.querySelector("a")).toBeNull();
  });

  it("opens at the first page when no page, or a bad one, is given", () => {
    for (const page of [undefined, 0, -2, 1.5, Number.NaN]) {
      presentDocumentFile(pdf(), page);
    }
    expect(clicked.map((link) => link.getAttribute("href"))).toEqual([
      "blob:http://localhost/1",
      "blob:http://localhost/2",
      "blob:http://localhost/3",
      "blob:http://localhost/4",
      "blob:http://localhost/5",
    ]);
  });

  it("saves any other file through a download link and never opens it", () => {
    presentDocumentFile(saved(), 3);

    const [link] = clicked;
    expect(link.getAttribute("href")).toBe("blob:http://localhost/1");
    expect(link.download).toBe("rates.xlsx");
    expect(link.target).toBe("");
    expect(created[0].type).toBe(SAVED);
  });

  it("never opens a Blob that is not a PDF, whatever the caller claims", () => {
    presentDocumentFile({
      filename: "page.html",
      viewable: true,
      blob: new Blob([HTML_BYTES], { type: "text/html" }),
    });

    const [link] = clicked;
    expect(link.download).toBe("page.html");
    expect(link.target).toBe("");
  });

  // A tab opened by openTabForFile, while the file was still being fetched.
  const waitingTab = (closed = false) => {
    const tab = { closed, close: vi.fn(), location: { replace: vi.fn() } };
    return { tab: tab as unknown as Window, ...tab };
  };

  it("shows a viewable PDF in the tab that waits for it, at the page asked for", () => {
    const { tab, close, location } = waitingTab();
    presentDocumentFile(pdf(), 3, tab);

    expect(location.replace).toHaveBeenCalledExactlyOnceWith("blob:http://localhost/1#page=3");
    expect(close).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
  });

  it("leaves a tab the person has closed alone, and opens no other", () => {
    const { tab, location } = waitingTab(true);
    presentDocumentFile(pdf(), 3, tab);

    expect(location.replace).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
  });

  it("closes the tab for a file that is saved, and for one that only claims to be a PDF", () => {
    for (const file of [
      saved(),
      { filename: "page.html", viewable: true, blob: new Blob([HTML_BYTES]) },
    ]) {
      const { tab, close, location } = waitingTab();
      presentDocumentFile(file, 3, tab);

      expect(close).toHaveBeenCalledOnce();
      expect(location.replace).not.toHaveBeenCalled();
      expect(clicked.pop()!.download).toBe(file.filename);
    }
  });

  it("revokes the object URL once it has been used, and not before", () => {
    presentDocumentFile(pdf());
    presentDocumentFile(saved());

    vi.advanceTimersByTime(OBJECT_URL_LIFETIME_MS - 1);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(["blob:http://localhost/1", "blob:http://localhost/2"]);
  });
});

describe("openTabForFile", () => {
  const viewer = (enabled: boolean | undefined) =>
    vi.stubGlobal("navigator", { pdfViewerEnabled: enabled });

  it("opens a tab that says what it waits for and cannot reach this page", () => {
    viewer(true);
    const page = document.implementation.createHTMLDocument();
    const tab = { opener: window, document: page } as unknown as Window;
    const open = vi.spyOn(window, "open").mockReturnValue(tab);

    expect(openTabForFile("Opening <b>RFP.pdf</b>...")).toBe(tab);
    expect(open).toHaveBeenCalledExactlyOnceWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(page.title).toBe("Opening <b>RFP.pdf</b>...");
    // A filename is text there, never markup.
    expect(page.body.children).toHaveLength(0);
    expect(page.body.textContent).toBe("Opening <b>RFP.pdf</b>...");
  });

  it("gives null when the browser blocks it", () => {
    viewer(undefined);
    vi.spyOn(window, "open").mockReturnValue(null);
    expect(openTabForFile("Opening RFP.pdf...")).toBeNull();
  });

  // The PDF would be saved, and the tab would stay empty.
  it("opens nothing in a browser that does not show PDFs", () => {
    viewer(false);
    const open = vi.spyOn(window, "open");
    expect(openTabForFile("Opening RFP.pdf...")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });
});

describe("a refused or missing file", () => {
  const refusal = (word: string) =>
    new Response(
      JSON.stringify({
        error: {
          code: "DOCUMENT_RESTRICTED",
          message: "Only roles that can see pricing can open this file.",
          details: { restricted_to: word },
        },
      }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    );

  it.each(["pricing", "money_papers", "personal_details", "nobody"])(
    "a 403 DOCUMENT_RESTRICTED says who can open the file (%s)",
    async (word) => {
      stubFetch(() => refusal(word));

      const error = await fetchDocumentFile("doc-1").catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(403);
      expect(documentRestrictedTo(error)).toBe(word);
    },
  );

  it("any other error names nobody", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ error: { code: "ORG_ACCESS_DENIED" } }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const denied = await fetchDocumentFile("doc-1").catch((err: unknown) => err);
    expect(documentRestrictedTo(denied)).toBeNull();

    stubFetch(
      () => new Response(JSON.stringify({ detail: "Document not found" }), { status: 404 }),
    );
    const missing = await fetchDocumentFile("doc-1").catch((err: unknown) => err);
    expect((missing as ApiError).status).toBe(404);
    expect(documentRestrictedTo(missing)).toBeNull();
    expect(documentRestrictedTo(new Error("network"))).toBeNull();
  });

  it("an expired token is refreshed once and the file fetched again", async () => {
    startSession(accessTokenOf("u1"));
    const renewed = accessTokenOf("u1", 1);
    stubFetch((call) => {
      if (call.path === "/auth/refresh") {
        return new Response(JSON.stringify({ access_token: renewed, token_type: "bearer" }), {
          status: 200,
        });
      }
      return call.headers["Authorization"] === `Bearer ${renewed}`
        ? file(PDF_BYTES, PDF, `inline; filename="rfp.pdf"`)
        : new Response(JSON.stringify({ detail: "Invalid or expired token" }), { status: 401 });
    });

    const fetched = await fetchDocumentFile("doc-1");

    expect(fetched.viewable).toBe(true);
    expect(calls.map((call) => call.path)).toEqual([
      "/documents/doc-1/file",
      "/auth/refresh",
      "/documents/doc-1/file",
    ]);
  });
});

describe("listPricingLineItems", () => {
  it("asks for a page by cursor and limit, and for the first page with neither", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ state: "ready", rows: [], next_cursor: null }), {
          status: 200,
        }),
    );

    await listPricingLineItems("sheet-1");
    await listPricingLineItems("sheet-1", 200);
    await listPricingLineItems("sheet-1", 0, 50);

    expect(calls.map((call) => call.path)).toEqual([
      "/pricing-documents/sheet-1/line-items",
      "/pricing-documents/sheet-1/line-items?cursor=200",
      "/pricing-documents/sheet-1/line-items?cursor=0&limit=50",
    ]);
  });
});

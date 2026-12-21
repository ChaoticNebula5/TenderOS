import { vi } from "vitest";

// A stand-in for the browser's XMLHttpRequest, for tests of what sends files
// (client.ts's xhrTransport). It does what the client uses and nothing more:
// open, headers, send, abort, the upload's progress, and the answer.
//
// installFakeXhr() puts it in place of the global and gives the requests as
// they are sent. Each can then be driven by hand (progress, answer, drop), or
// every one answered at once by a fetch-like function (answerLikeFetch), so a
// test that already stubs fetch answers both transports from one place.

export interface SentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  // Bytes reported so far, as the browser's upload events would. Total is the
  // body's size unless given.
  progress: (sent: number, total?: number) => void;
  answer: (status: number, body?: unknown, headers?: Record<string, string>) => void;
  // The connection went with no answer.
  drop: () => void;
  aborted: boolean;
}

type ProgressHandler = ((event: ProgressEvent) => void) | null;
type Handler = (() => void) | null;

// The size of what was sent: the file's own bytes, close enough for a test that
// reads the share sent.
function sizeOf(body: unknown): number {
  if (body instanceof FormData) {
    let total = 0;
    for (const [, value] of body) total += typeof value === "string" ? value.length : value.size;
    return total;
  }
  return typeof body === "string" ? body.length : 0;
}

const progressEvent = (loaded: number, total: number) =>
  ({ lengthComputable: true, loaded, total }) as ProgressEvent;

type FetchLike = (url: string, init: RequestInit) => Response | Promise<Response>;

export function installFakeXhr(answerLikeFetch?: FetchLike) {
  const sent: SentRequest[] = [];

  class FakeXhr {
    upload = { onprogress: null as ProgressHandler, onload: null as ProgressHandler };
    onload: Handler = null;
    onerror: Handler = null;
    onabort: Handler = null;
    status = 0;
    responseText = "";
    private method = "";
    private url = "";
    private headers: Record<string, string> = {};
    private answerHeaders: Record<string, string> = {};
    private settled = false;
    private own: SentRequest | null = null;

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }

    getAllResponseHeaders() {
      return Object.entries(this.answerHeaders)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("");
    }

    abort() {
      if (this.settled) return;
      this.settled = true;
      if (this.own) this.own.aborted = true;
      this.onabort?.();
    }

    send(body: unknown) {
      const total = sizeOf(body);
      const answer = (status: number, answerBody?: unknown, headers = {}) => {
        if (this.settled) return;
        this.settled = true;
        this.status = status;
        this.answerHeaders = headers;
        this.responseText =
          answerBody === undefined
            ? ""
            : typeof answerBody === "string"
              ? answerBody
              : JSON.stringify(answerBody);
        this.onload?.();
      };
      const request: SentRequest = {
        method: this.method,
        url: this.url,
        headers: { ...this.headers },
        body,
        aborted: false,
        progress: (loaded, of = total) => {
          if (this.settled) return;
          this.upload.onprogress?.(progressEvent(loaded, of));
          if (loaded >= of) this.upload.onload?.(progressEvent(of, of));
        },
        answer,
        drop: () => {
          if (this.settled) return;
          this.settled = true;
          this.onerror?.();
        },
      };
      this.own = request;
      sent.push(request);
      if (answerLikeFetch) {
        const init = { method: this.method, headers: { ...this.headers }, body: body as BodyInit };
        void Promise.resolve(answerLikeFetch(this.url, init)).then(async (reply) => {
          request.progress(total);
          answer(reply.status, await reply.text(), Object.fromEntries(reply.headers));
        });
      }
    }
  }

  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return { sent, last: () => sent[sent.length - 1] };
}

import {
  ApiError,
  apiErrorCode,
  currentSession,
  replaceDocumentWithProgress,
  uploadDocumentWithProgress,
} from "../api/client";
import type { FileSending } from "../api/client";
import { checkFile } from "./checkFile";
import { settleUpload } from "./settleUpload";
import type { Settled } from "./settleUpload";
import {
  DROPPED_BEFORE_ANSWER,
  DROPPED_WHILE_SENDING,
  NOT_KNOWN,
  REPLACE_LATER,
  isFinished,
  notAddedFor,
  notReplacedFor,
  saidAtEnd,
  saidAtStart,
} from "./uploadWords";

// The files this tab is adding to bids, and what came of each. The shell holds
// one for the person signed in (UploadsProvider.tsx), so the files keep going
// when the person moves to another page.
//
// - One file at a time, across every bid, in the order the files were given.
//   The progress is steadier, and a dozen files do not spend the address's
//   rate limit at once.
// - The session rules are the client's (client.ts): a 401 refreshes and sends
//   the file again once, as the same person; the end of the session stops the
//   file on its way. When the session has ended this store does nothing more:
//   stopAll(), at the shell's end, says what had not arrived. A refresh with
//   no answer leaves the session going and the 401 here: the file fails, with
//   "Try again".
// - A 429 waits for its Retry-After, counting the seconds down, and sends once
//   more; then the file fails.
// - No answer, once every byte had gone, or a 5xx: the bid's documents and the
//   file's hash say whether it arrived (settleUpload.ts).
// - "Try again" only where the same bytes sent again could be answered
//   otherwise (canChange below).
// - A replacement of a bid's document (replace() below) is a file like any
//   other here: it waits its turn, shows its progress, waits out a 429 and is
//   settled the same way. Only the route it is sent to differs, and the words
//   for how it ended.

export type FileStep =
  | { step: "waiting" }
  | { step: "sending"; sent: number; total: number }
  // Every byte has gone; the api has not answered yet.
  | { step: "checking" }
  // A 429: sent again after this many seconds, counted down one at a time.
  | { step: "busy"; seconds: number }
  // No answer came: reading the bid's documents to see.
  | { step: "settling" }
  | { step: "added" }
  | { step: "already" }
  // again: "Try again" can change the answer. Not for what the browser refused.
  | { step: "failed"; reason: string; again: boolean };

export interface UploadFile {
  id: string;
  name: string;
  size: number;
  // Refused by the browser's own check (checkFile.ts), so never sent.
  refusedHere: boolean;
  at: FileStep;
  // The run of its bid's files it was last sent in (Batch.run).
  run: number;
  // The bid's document this file is a newer version of, and that document's
  // name. Absent for a file that is added.
  replaces?: { documentId: string; name: string };
}

// A bid's files, in the order given.
//
// run: the bid's files being sent now. A run starts when files are added to,
// or one is tried again on, a bid none of whose files is still on its way;
// files added while it goes join it. "Adding 3 documents", "Sending 2 of 3"
// and the bar count the run's files alone, not those that ended before it
// (uploadWords.ts).
export interface Batch {
  tenderId: string;
  bidName: string;
  organizationId: string;
  run: number;
  files: readonly UploadFile[];
}

export interface UploadTarget {
  tenderId: string;
  bidName: string;
  organizationId: string;
}

// What a page reads: the bids' files, and the bids a card on the page shows
// (show() below). The line under the header leaves those to their card.
export interface UploadsNow {
  batches: readonly Batch[];
  onCard: ReadonlySet<string>;
}

// What a session's end stopped. notSent never reached the bid; maybe had every
// byte sent, and the api may have taken it.
export interface LeftBehind {
  notSent: string[];
  maybe: string[];
}

// When a 429 comes without a Retry-After. The api always sends one
// (main.py); a design number, not measured.
const BUSY_WAIT_DEFAULT_SECONDS = 30;

export interface StoreParts {
  send: (tenderId: string, file: File, sending: FileSending) => Promise<{ existed: boolean }>;
  replace: (documentId: string, file: File, sending: FileSending) => Promise<{ existed: boolean }>;
  settle: (tenderId: string, file: File) => Promise<Settled>;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

// A second of a 429's countdown. Its listener goes when the second ends, so a
// countdown leaves none on the session's signal.
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stopped = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stopped);
      resolve();
    }, ms);
    signal.addEventListener("abort", stopped, { once: true });
  });
}

const REAL_PARTS: StoreParts = {
  send: uploadDocumentWithProgress,
  replace: replaceDocumentWithProgress,
  settle: settleUpload,
  wait,
};

const failed = (reason: string, again: boolean): FileStep => ({ step: "failed", reason, again });

// The api's answers that the same bytes sent again could change: a sign-in not
// renewed (a 401 with the session going on: the refresh got no answer, and
// client.ts sends the file no further), busy (a 429, after its one wait), too
// slow (a 408), or not working (a 5xx). An empty file, a role, a bid gone, a
// size or a type (400, 403, 404, 413, 415) would be answered the same way
// again, so they get no "Try again". No answer at all gets one too (sendOne).
const canChange = (status: number) =>
  status === 401 || status === 408 || status === 429 || status >= 500;

export class UploadStore {
  private batches: readonly Batch[] = [];
  private now: UploadsNow = { batches: [], onCard: new Set() };
  private readonly files = new Map<string, File>();
  private readonly listeners = new Set<() => void>();
  private readonly shown = new Map<string, number>();
  private readonly say: (message: string) => void;
  private readonly parts: StoreParts;
  private running = false;
  // Set by start(): the session these files belong to, and their stop.
  private session: number | null = null;
  private stop = new AbortController();
  private count = 0;
  // Counts runs (Batch.run) across the tab, so a new one is never an old one.
  private runs = 0;

  constructor(say: (message: string) => void, parts: StoreParts = REAL_PARTS) {
    this.say = say;
    this.parts = parts;
  }

  // ---------------------------------------------------------- for React

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // The same object until something changes, as useSyncExternalStore needs.
  getSnapshot = (): UploadsNow => this.now;

  // ---------------------------------------------------------- the session

  // For the session now signed in. The shell calls it when it mounts.
  start = () => {
    this.session = currentSession();
    this.stop = new AbortController();
  };

  // The session is over, or the shell is going: every file stops, and the
  // store is emptied. What had not arrived is returned, for the login page.
  stopAll = (): LeftBehind => {
    this.stop.abort();
    const left: LeftBehind = { notSent: [], maybe: [] };
    for (const batch of this.batches) {
      for (const file of batch.files) {
        if (file.at.step === "checking" || file.at.step === "settling") left.maybe.push(file.name);
        else if (file.at.step !== "added" && file.at.step !== "already")
          left.notSent.push(file.name);
      }
    }
    this.batches = [];
    this.files.clear();
    this.emit();
    return left;
  };

  private ended(): boolean {
    return this.stop.signal.aborted || this.session !== currentSession();
  }

  // ---------------------------------------------------------- what a screen does

  // Files dropped or chosen for a bid. Each is checked here first; those that
  // pass wait their turn. On a bid whose files have all ended, they replace
  // those files, not added or not: those were shown, and choosing new files
  // moves on. While the bid's files go, they join them.
  add = (target: UploadTarget, chosen: readonly File[]) => this.take(target, chosen);

  // A newer version of one of the bid's documents (the Bid page's "Replace
  // the file"). The file joins the bid's files exactly as an added one does.
  replace = (target: UploadTarget, document: { id: string; filename: string }, file: File) =>
    this.take(target, [file], { documentId: document.id, name: document.filename });

  private take(
    target: UploadTarget,
    chosen: readonly File[],
    replaces?: { documentId: string; name: string },
  ) {
    if (this.ended() || chosen.length === 0) return;
    const last = this.batches.find((batch) => batch.tenderId === target.tenderId);
    const going = last !== undefined && !last.files.every(isFinished);
    const run = going ? last.run : ++this.runs;
    const added = chosen.map((file): UploadFile => {
      const id = `upload-${++this.count}`;
      this.files.set(id, file);
      const refusal = checkFile(file);
      return {
        id,
        name: file.name,
        size: file.size,
        refusedHere: refusal !== null,
        // Refused here: sent again, it would be refused again.
        at: refusal === null ? { step: "waiting" } : failed(refusal, false),
        run,
        ...(replaces === undefined ? {} : { replaces }),
      };
    });
    if (last === undefined) {
      this.batches = [...this.batches, { ...target, run, files: added }];
    } else {
      if (!going) for (const file of last.files) this.files.delete(file.id);
      const files = going ? [...last.files, ...added] : added;
      this.batches = this.batches.map((batch) =>
        batch === last ? { ...last, run, files } : batch,
      );
    }
    this.emit();
    for (const file of added) {
      if (file.refusedHere) this.say(saidAtEnd(file, target.bidName)!);
    }
    void this.pump();
  }

  // One file sent again. On a bid whose files have all ended it is a run of
  // its own; while the bid's files go, it joins them.
  retry = (id: string) => {
    const found = this.find(id);
    if (found?.file.at.step !== "failed" || !found.file.at.again) return;
    const { batch } = found;
    const run = batch.files.every(isFinished) ? ++this.runs : batch.run;
    this.batches = this.batches.map((each) =>
      each === batch
        ? {
            ...batch,
            run,
            files: batch.files.map((file) =>
              file.id === id ? { ...file, at: { step: "waiting" }, run } : file,
            ),
          }
        : each,
    );
    this.emit();
    void this.pump();
  };

  // A file whose ending has been seen. A bid with no file left goes.
  dismiss = (id: string) => {
    const found = this.find(id);
    if (found === null || !isFinished(found.file)) return;
    this.files.delete(id);
    this.batches = this.batches.flatMap((batch) => {
      if (batch !== found.batch) return [batch];
      const files = batch.files.filter((file) => file.id !== id);
      return files.length === 0 ? [] : [{ ...batch, files }];
    });
    this.emit();
    // What is left of the bid may all have arrived.
    this.prune();
  };

  // A card shows this bid's files until the function it gets back is called.
  // Meanwhile the line under the header leaves the bid to the card, so the
  // page does not grow and shrink as files start and end, and a file not added
  // is not shown twice. A bid whose files all arrived goes once nothing shows
  // it: the line has nothing to say of it.
  show = (tenderId: string) => {
    this.shown.set(tenderId, (this.shown.get(tenderId) ?? 0) + 1);
    this.emit();
    return () => {
      const left = (this.shown.get(tenderId) ?? 1) - 1;
      if (left > 0) this.shown.set(tenderId, left);
      else this.shown.delete(tenderId);
      this.emit();
      this.prune();
    };
  };

  // ---------------------------------------------------------- sending

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        if (this.ended()) return;
        const next = this.firstWaiting();
        if (next === null) return;
        await this.sendOne(next.tenderId, next.id);
      }
    } finally {
      this.running = false;
    }
  }

  private firstWaiting(): { tenderId: string; id: string } | null {
    for (const batch of this.batches) {
      const file = batch.files.find((one) => one.at.step === "waiting");
      if (file) return { tenderId: batch.tenderId, id: file.id };
    }
    return null;
  }

  private async sendOne(tenderId: string, id: string): Promise<void> {
    const file = this.files.get(id)!;
    const found = this.find(id)!;
    const replaces = found.file.replaces;
    this.say(saidAtStart(file.name, found.batch.bidName));
    let waitedOnce = false;
    for (;;) {
      this.put(id, { step: "sending", sent: 0, total: file.size });
      // A 401's second send starts again from the first byte.
      let allSent = false;
      try {
        const sending: FileSending = {
          signal: this.stop.signal,
          onSent: (sent, total) => {
            allSent = sent >= total;
            this.put(id, allSent ? { step: "checking" } : { step: "sending", sent, total });
          },
        };
        const { existed } =
          replaces === undefined
            ? await this.parts.send(tenderId, file, sending)
            : await this.parts.replace(replaces.documentId, file, sending);
        return this.end(id, { step: existed ? "already" : "added" });
      } catch (err) {
        // The session ended (sign out, somebody else, a refresh refused) or the
        // shell went. Nothing more is sent or said: stopAll() tells.
        if (this.ended()) return;
        if (err instanceof ApiError && err.status === 429 && !waitedOnce) {
          waitedOnce = true;
          // Whole seconds, the words only: nothing moves, and the status
          // region is not told each one.
          const seconds = err.retryAfterSeconds ?? BUSY_WAIT_DEFAULT_SECONDS;
          for (let left = seconds; left > 0; left -= 1) {
            this.put(id, { step: "busy", seconds: left });
            try {
              await this.parts.wait(1000, this.stop.signal);
            } catch {
              return;
            }
            if (this.ended()) return;
          }
          continue;
        }
        if (err instanceof ApiError && err.status < 500) {
          if (replaces === undefined) {
            return this.end(id, failed(notAddedFor(err.status), canChange(err.status)));
          }
          // A replacement's refusals have the api's own code, and some of
          // them pass with time.
          const code = apiErrorCode(err);
          const again = canChange(err.status) || (code !== null && REPLACE_LATER.has(code));
          return this.end(id, failed(notReplacedFor(err.status, code), again));
        }
        if (err instanceof ApiError) {
          const ifNot =
            replaces === undefined ? notAddedFor(err.status) : notReplacedFor(err.status, null);
          return this.settle(tenderId, id, file, ifNot);
        }
        // No answer. Before the last byte, the api cannot have it: nginx passes
        // nothing on until the whole body is in.
        if (!allSent) return this.end(id, failed(DROPPED_WHILE_SENDING, true));
        return this.settle(tenderId, id, file, DROPPED_BEFORE_ANSWER);
      }
    }
  }

  // After no answer or a 5xx, so a file not found may be sent again.
  private async settle(tenderId: string, id: string, file: File, ifNot: string): Promise<void> {
    this.put(id, { step: "settling" });
    const settled = await this.parts.settle(tenderId, file);
    if (this.ended()) return;
    if (settled === "on-the-bid") return this.end(id, { step: "added" });
    this.end(id, failed(settled === "not-there" ? ifNot : NOT_KNOWN, true));
  }

  private end(id: string, at: FileStep): void {
    this.put(id, at);
    const found = this.find(id);
    if (found === null) return;
    const words = saidAtEnd(found.file, found.batch.bidName);
    if (words !== null) this.say(words);
    this.prune();
  }

  // ---------------------------------------------------------- the list

  private find(id: string): { batch: Batch; file: UploadFile } | null {
    for (const batch of this.batches) {
      const file = batch.files.find((one) => one.id === id);
      if (file) return { batch, file };
    }
    return null;
  }

  private put(id: string, at: FileStep): void {
    let changed = false;
    this.batches = this.batches.map((batch) => {
      if (!batch.files.some((file) => file.id === id)) return batch;
      changed = true;
      return {
        ...batch,
        files: batch.files.map((file) => (file.id === id ? { ...file, at } : file)),
      };
    });
    if (changed) this.emit();
  }

  // A bid whose every file is on it, and that no card shows.
  private prune(): void {
    const kept = this.batches.filter(
      (batch) =>
        this.shown.has(batch.tenderId) ||
        batch.files.some((file) => file.at.step !== "added" && file.at.step !== "already"),
    );
    if (kept.length === this.batches.length) return;
    for (const batch of this.batches) {
      if (!kept.includes(batch)) for (const file of batch.files) this.files.delete(file.id);
    }
    this.batches = kept;
    this.emit();
  }

  private emit(): void {
    this.now = { batches: this.batches, onCard: new Set(this.shown.keys()) };
    for (const listener of [...this.listeners]) listener();
  }
}

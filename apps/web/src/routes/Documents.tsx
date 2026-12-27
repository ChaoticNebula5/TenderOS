import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useParams } from "react-router-dom";
import { ApiError, apiErrorCode, reprocessDocument } from "../api/client";
import type { BidListItemResponse, DocumentResponse, SubmissionItemResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { BackToBid } from "../bid/BackToBid";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import { CHECK_AGAIN, POLL_STOPPED, STALE, restrictedBy } from "../bid/bidWords";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { useFocusKept } from "../bid/useFocusKept";
import { said } from "../bid/wordParts";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { DocsNow } from "../documents/page/DocsNow";
import { DropPlace } from "../documents/page/DropPlace";
import { DROP_WORDS, nothingHere } from "../documents/page/dropWords";
import { FileMenu } from "../documents/page/FileMenu";
import { InUseQuestion, RemoveQuestion, ReplaceQuestion } from "../documents/page/FileQuestions";
import { FileRow } from "../documents/page/FileRow";
import {
  fileRank,
  fileState,
  isParsing,
  isWorkbook,
  maybeNotTheTender,
} from "../documents/page/fileWords";
import { ItemQuestion } from "../documents/page/ItemQuestion";
import {
  holdsPrices,
  itemRank,
  requiredMissing,
  requiredToLookAt,
  savedWords,
} from "../documents/page/itemWords";
import { KeepOffer } from "../documents/page/KeepOffer";
import { KindQuestion } from "../documents/page/KindQuestion";
import { PriceQuestion } from "../documents/page/PriceQuestion";
import { Trouble } from "../documents/page/Question";
import {
  NOT_EXCEL,
  REPLACE,
  goneWords,
  kindSaved,
  notReadAgain,
  nothingFrom,
  removedWords,
  takenFrom,
} from "../documents/page/questionWords";
import type { QuestionFacts } from "../documents/page/questionWords";
import {
  askKindId,
  changeId,
  itemButtonId,
  itemNameId,
  nameId,
  titleButtonId,
} from "../documents/page/rowIds";
import { SendList } from "../documents/page/SendList";
import { offersToClose, sentAsPrices } from "../documents/page/sentAsPrices";
import type { SentAsPrices } from "../documents/page/sentAsPrices";
import { isClosed, isSignedOff, runIsGoing, titleWords } from "../documents/page/titleWords";
import type { TitleButton } from "../documents/page/titleWords";
import { LIST_NAME, placeUploads } from "../documents/page/uploadPlaces";
import type { UploadLine } from "../documents/page/uploadPlaces";
import { UploadRow } from "../documents/page/UploadRow";
import { useDocumentsPage, useRequirementsOnce } from "../documents/page/useDocumentsPage";
import type { DocumentsReads } from "../documents/page/useDocumentsPage";
import { useStillOrder } from "../documents/page/useStillOrder";
import { everyoneOpens, pageFiles } from "../documents/page/versions";
import type { PageFile } from "../documents/page/versions";
import { firstName } from "../format/firstName";
import type { Actions } from "../home/bidState";
import { DropZone } from "../home/DropZone";
import { useRoleTableOnce } from "../organisation/roleTableOnce";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import { checkFile } from "../uploads/checkFile";
import { ACCEPT } from "../uploads/uploadLimit";
import type { FileList, UploadFile } from "../uploads/uploadStore";
import { useUploads } from "../uploads/uploadsContext";
import { isFinished, saidAtEnd } from "../uploads/uploadWords";
import "./Documents.css";

// A bid's documents, at /tenders/:tenderId/documents (DESIGN.md, Screen
// patterns: Documents). What the client sent and what is ours, each with its
// own place to drop a file, and beside them what the tender asks the bidder to
// send.
//
// The words are in files of their own (documents/page/*Words.ts), and so are
// the reads (useDocumentsPage.ts). What is the page's:
//
// - one question is open at a time, on the whole page: a file's or a paper's.
//   Opening another closes the first;
// - where focus goes when a question closes: to the button that opened it, else
//   to the row's Change, else to the title;
// - each list keeps still while a person works (useStillOrder.ts);
// - "Go through them": from one paper that is missing to the next.

export function Documents() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh: its own reads, nothing kept.
  return tenderId ? <DocumentsOf key={tenderId} tenderId={tenderId} /> : null;
}

function DocumentsOf({ tenderId }: { tenderId: string }) {
  const reads = useDocumentsPage(tenderId);
  // Once shown, the page stays: a later read that is not back yet takes nothing
  // off it, and no open question with it.
  const [opened, setOpened] = useState(false);
  if (reads.ready && !opened) setOpened(true);
  if (reads.gone) return <BidNotHere />;
  if (reads.failed) return <BidNotOpened onCheckAgain={reads.checkAgain} />;
  if (!opened || reads.bid === null || reads.docs === null) return <BidLoading />;
  return <InOrganisation bid={reads.bid} docs={reads.docs} reads={reads} />;
}

interface Shown {
  bid: BidListItemResponse;
  docs: readonly DocumentResponse[];
  reads: DocumentsReads;
}

function InOrganisation(shown: Shown) {
  usePageTitle("Documents");
  // In the bid's own organisation, from the first paint.
  const { membership, actions } = useBidOrganisation(shown.bid.organization_id);
  // Signing out: RequireAuth is about to leave for the sign-in page.
  if (membership === null) return null;
  return <DocumentsPage {...shown} actions={actions} organisation={membership.organization_name} />;
}

// The question that is open. A file's is under its row, or under the title when
// its button was there; `from` is that button's id.
type OpenFileQuestion = {
  on: "file";
  firstId: string;
  filename: string;
  at: "row" | "title";
  from: string;
} & (
  | { what: "menu" | "remove" | "kind" }
  // An Excel file is to take a file's place: does it hold our prices? Then the
  // question "replace", with the kind when it does.
  | { what: "prices"; newer: File }
  | { what: "replace"; newer: File; kind?: "pricing_workbook" }
  | { what: "in_use"; usedBy: Record<string, number> }
);
interface OpenItemQuestion {
  on: "item";
  itemId: string;
  name: string;
  // Opened by "Go through them": saving opens the next one.
  through: boolean;
  seen: ReadonlySet<string>;
}
type Open = OpenFileQuestion | OpenItemQuestion;

const NO_ITEMS: readonly SubmissionItemResponse[] = [];
const NO_UPLOADS: readonly UploadFile[] = [];
const NONE_SEEN: ReadonlySet<string> = new Set();
const firstIdOf = (file: PageFile) => file.firstId;
const idOf = (item: SubmissionItemResponse) => item.id;

function DocumentsPage({
  bid,
  docs,
  reads,
  actions,
  organisation,
}: Shown & { actions: Actions; organisation: string | null }) {
  const { items, read, now, soon } = reads;
  const { meResponse } = useAuth();
  const uploads = useUploads();
  const roles = useRoleTableOnce();
  const announce = useAnnounce();
  const name = meResponse ? firstName(meResponse.user.display_name) : null;

  const closed = isClosed(bid);
  const signedOff = isSignedOff(bid);
  const mayAdd = uploads !== null && actions.has("upload_client_docs");
  const mayTick = actions.has("review_requirements") && !closed;

  // ---------------------------------------- what is on the page, in its order

  const all = useMemo(() => pageFiles(docs), [docs]);
  const rankOf = (file: PageFile) => fileRank(file.doc, read);
  const byList: Record<FileList, PageFile[]> = {
    client: useStillOrder(
      all.filter((file) => file.list === "client"),
      firstIdOf,
      rankOf,
    ),
    ours: useStillOrder(
      all.filter((file) => file.list === "ours"),
      firstIdOf,
      rankOf,
    ),
  };
  const files = [...byList.client, ...byList.ours];
  const listed = useStillOrder(
    items ?? NO_ITEMS,
    idOf,
    (item) => itemRank(item, all),
    items !== null,
  );

  const [open, setOpen] = useState<Open | null>(null);
  const openItem = open?.on === "item" ? open.itemId : null;

  const batch = uploads?.batches.find((one) => one.tenderId === bid.id)?.files ?? NO_UPLOADS;
  const places = placeUploads(batch, all, openItem);

  const words = titleWords({
    bid,
    actions,
    name,
    roles,
    files,
    items: items === null ? null : listed,
    read,
    sending: places.coming,
  });

  // ---------------------------------------- this tab's files

  const target = { tenderId: bid.id, bidName: bid.name, organizationId: bid.organization_id };

  // The page shows them, and the line under the header leaves this bid out.
  // Before paint, so they never show in both places.
  const show = uploads?.show;
  useLayoutEffect(() => {
    if (show !== undefined) return show(bid.id);
  }, [show, bid.id]);

  // As each ends, what it changed is read. One for an open question at once,
  // because a person waits for it; the rest together (useDocumentsPage.ts).
  const handled = useRef(new Set<string>());
  useEffect(() => {
    for (const file of batch) {
      if (!isFinished(file)) {
        // Tried again: its next ending counts.
        handled.current.delete(file.id);
        continue;
      }
      if (handled.current.has(file.id)) continue;
      handled.current.add(file.id);
      const onPage = docs.some((doc) => doc.id === file.documentId);
      if (file.refusedHere || onPage) continue;
      if (file.at.step === "failed") {
        // A replacement can be refused because the file has moved on.
        if (file.replaces !== undefined) soon(["docs"]);
      } else if (file.replaces !== undefined) soon(["docs", "items", "bid"]);
      else if (file.forItem !== undefined) void now(["docs"]);
      else soon(["docs"]);
    }
  }, [batch, docs, now, soon]);

  // A line whose file has its own row by now is put away, and so is one that
  // stayed to say where its file went, once that file has left the bid.
  const dismiss = uploads?.dismiss;
  const seen = useRef(new Set<string>());
  useLayoutEffect(() => {
    if (dismiss === undefined) return;
    for (const file of batch) {
      if (file.documentId === undefined) continue;
      if (docs.some((doc) => doc.id === file.documentId)) seen.current.add(file.id);
      else if (seen.current.has(file.id)) dismiss(file.id);
    }
    for (const id of places.over) dismiss(id);
  });

  // What this page sent as the price workbook and the bid still has open to
  // everyone (sentAsPrices.ts). Kept here, because the line above goes.
  const [sent, setSent] = useState<readonly SentAsPrices[]>([]);
  const sentNow = sentAsPrices(sent, batch, docs, openItem);
  if (sentNow !== sent) setSent(sentNow);

  // ---------------------------------------- focus, and what is read out

  const title = useRef<HTMLHeadingElement>(null);
  const keepsFocus = useFocusKept(title);
  const focusFirst = (...ids: string[]) => {
    const found = ids.map((id) => document.getElementById(id)).find((one) => one !== null);
    (found ?? title.current)?.focus();
  };

  const parsing = docs.filter((doc) => doc.is_current !== false && isParsing(doc)).length;
  const line = said(words.line);
  const before = useRef({ read, parsing });
  useEffect(() => {
    const was = before.current;
    before.current = { read, parsing };
    if (was.read === false && read === true) announce("TenderOS has read the tender.");
    else if (was.parsing > 0 && parsing === 0) announce(line);
  }, [read, parsing, line, announce]);

  // A row's offer to keep a file to the pricing roles is read out once, as it
  // comes, after what the uploads say of the file: theirs would be lost under
  // it. One that "Which file is it?" has shown already was read out there, and
  // its line has gone by then.
  const offerSaid = useRef(new Set<string>());
  useEffect(() => {
    for (const one of sent) {
      const doc = docs.find(({ id }) => id === one.documentId);
      if (doc === undefined || !offersToClose([one], doc)) continue;
      if (offerSaid.current.has(one.uploadId)) continue;
      offerSaid.current.add(one.uploadId);
      const file = batch.find(({ id }) => id === one.uploadId);
      const ended = file === undefined ? null : saidAtEnd(file, bid.name);
      if (ended !== null) announce(`${ended} ${holdsPrices.isOpen(organisation)}`);
    }
  }, [sent, docs, batch, bid.name, organisation, announce]);

  // ---------------------------------------- one question at a time

  // Why the last press on a file did nothing, and where to say it.
  const [trouble, setTrouble] = useState<{ at: "row" | "title"; words: string } | null>(null);
  // Why a question that was open has closed by itself.
  const [gone, setGone] = useState<{ on: Open["on"]; words: string } | null>(null);
  // This person is removing the open question's file.
  const removing = useRef(false);

  function ask(next: Open) {
    setTrouble(null);
    setGone(null);
    setOpen(next);
  }

  function leave() {
    if (open === null) return;
    const back =
      open.on === "file"
        ? [open.from, changeId(open.firstId), nameId(open.firstId)]
        : [itemButtonId(open.itemId)];
    flushSync(() => {
      setOpen(null);
      setTrouble(null);
    });
    focusFirst(...back);
  }

  // What the open question is about has left the bid by somebody else's hand.
  const openFile =
    open?.on === "file" ? (all.find((file) => file.firstId === open.firstId) ?? null) : null;
  const asked = openItem === null ? null : (listed.find((item) => item.id === openItem) ?? null);
  const vanished = open !== null && openFile === null && asked === null;
  useLayoutEffect(() => {
    if (!vanished || open === null || removing.current) return;
    const why =
      open.on === "file" ? goneWords(open.filename) : `${open.name} is no longer on the list.`;
    setOpen(null);
    setGone({ on: open.on, words: why });
    announce(why);
    title.current?.focus();
  }, [vanished, open, announce]);

  // ---------------------------------------- a file

  // The requirements say how many came from a file, and are read once, when a
  // question that says so opens.
  const wantsTaken =
    open?.on === "file" &&
    openFile?.list === "client" &&
    read === true &&
    (open.what === "replace" || open.what === "remove" || open.what === "kind");
  const requirements = useRequirementsOnce(bid.id, wantsTaken, reads.runKey);

  const replacer = useRef<HTMLInputElement>(null);
  const replaceFor = useRef<{ file: PageFile; at: "row" | "title"; from: string } | null>(null);
  function chooseNewer(file: PageFile, at: "row" | "title", from: string) {
    replaceFor.current = { file, at, from };
    replacer.current?.click();
  }
  function newerChosen(newer: File) {
    const given = replaceFor.current;
    if (given === null) return;
    const { file, at, from } = given;
    const about = {
      on: "file" as const,
      firstId: file.firstId,
      filename: file.doc.filename,
      at,
      from,
    };
    const refusal =
      checkFile(newer) ??
      (file.doc.doc_type === "pricing_workbook" && !isWorkbook(newer.name) ? NOT_EXCEL : null);
    if (refusal === null) {
      // The new file takes over the old one's kind. Where that is open to
      // everyone, prices put in its place would be too. In the client's list as
      // well: a price sheet of theirs that we have filled in is ours.
      const asks = isWorkbook(newer.name) && everyoneOpens(file.doc.doc_type);
      ask({ ...about, what: asks ? "prices" : "replace", newer });
      return;
    }
    // In a row it is said in the row's choices, which are where it was pressed.
    if (at === "row") ask({ ...about, what: "menu" });
    else setOpen(null);
    setTrouble({ at, words: refusal });
  }

  // Our prices, chosen to take the place of a file the client sent: they go in
  // as a file of ours, and the client's stays with what was taken from it.
  function addBeside(file: PageFile, newer: File) {
    uploads?.add(target, [newer], { list: "ours", kind: "pricing_workbook" });
    leave();
    announce(holdsPrices.besideClients(newer.name, file.doc.filename));
  }

  const [readingAgain, setReadingAgain] = useState<string | null>(null);
  async function readAgain(file: PageFile, at: "row" | "title") {
    setTrouble(null);
    setReadingAgain(file.doc.id);
    try {
      const doc = await reprocessDocument(file.doc.id);
      flushSync(() => {
        reads.putDoc(doc);
        setReadingAgain(null);
        if (at === "row") setOpen(null);
      });
      announce(`${doc.filename} is being read.`);
      focusFirst(...(at === "row" ? [changeId(file.firstId)] : []));
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      setReadingAgain(null);
      setTrouble({ at, words: notReadAgain(status, apiErrorCode(err)) });
      if (status !== null && status !== 429) void now(["docs"]);
    }
  }

  async function removed(file: PageFile) {
    await now(["docs", "items", "bid"]);
    flushSync(() => {
      // A read that began before the file went must not bring it back.
      reads.removeDoc(file.doc.id);
      setOpen(null);
    });
    removing.current = false;
    announce(removedWords(file.doc.filename));
    // The version before it stands in the same row; else the title.
    focusFirst(changeId(file.firstId));
  }

  // What is open for a file, wherever it is shown.
  function fileQuestion(at: "row" | "title"): ReactNode {
    if (open?.on !== "file" || open.at !== at || openFile === null) return null;
    const file = openFile;
    const facts: QuestionFacts = {
      file,
      taken: wantsTaken ? takenFrom(requirements, file.doc.id) : undefined,
      untouched: wantsTaken && nothingFrom(requirements, items, file.doc.id),
      read,
      signedOff,
      closed,
      items,
    };
    const { firstId, filename, from } = open;
    const about = { on: "file" as const, firstId, filename, at, from };
    const changed = () => void now(["docs"]);
    switch (open.what) {
      case "menu":
        return (
          <FileMenu
            file={file}
            readingAgain={readingAgain === file.doc.id}
            onReadAgain={() => void readAgain(file, at)}
            onReplace={() => chooseNewer(file, at, open.from)}
            onRemove={() => ask({ ...about, what: "remove" })}
            onSayKind={() => ask({ ...about, what: "kind" })}
            onLeave={leave}
            trouble={trouble?.at === "row" && <Trouble>{trouble.words}</Trouble>}
          />
        );
      case "prices": {
        const { newer } = open;
        const clients = file.list === "client";
        return (
          <PriceQuestion
            key={newer.name}
            filename={newer.name}
            yes={clients ? holdsPrices.yesBesideClients : holdsPrices.yes}
            no={clients ? holdsPrices.noClientsNewer : holdsPrices.no(organisation)}
            leave={REPLACE.keep}
            opensPrices={actions.has("view_pricing")}
            onYes={() => {
              if (clients) addBeside(file, newer);
              else ask({ ...about, what: "replace", newer, kind: "pricing_workbook" });
            }}
            onNo={() => ask({ ...about, what: "replace", newer })}
            onLeave={leave}
          />
        );
      }
      case "replace": {
        const { newer, kind } = open;
        return (
          <ReplaceQuestion
            key={newer.name}
            facts={facts}
            filename={newer.name}
            asPrices={kind !== undefined}
            onKeep={leave}
            onReplace={() => {
              const old = { id: file.doc.id, filename: file.doc.filename };
              uploads?.replace(target, old, newer, kind);
              flushSync(() => setOpen(null));
              focusFirst(nameId(file.firstId), changeId(file.firstId));
            }}
          />
        );
      }
      case "remove":
        return (
          <RemoveQuestion
            facts={facts}
            onKeep={leave}
            onRemoved={() => removed(file)}
            onInUse={(usedBy) => ask({ ...about, what: "in_use", usedBy })}
            onChanged={changed}
            onSending={(going) => {
              removing.current = going;
            }}
            docsNow={reads.docsNow}
          />
        );
      case "in_use":
        return (
          <InUseQuestion
            file={file}
            usedBy={open.usedBy}
            onLeave={leave}
            onReplace={() => chooseNewer(file, at, open.from)}
          />
        );
      case "kind":
        return (
          <KindQuestion
            facts={facts}
            actions={actions}
            roles={roles}
            organisation={organisation}
            onLeave={leave}
            onChanged={changed}
            onSaved={(doc, kind) => {
              flushSync(() => {
                reads.putDoc(doc);
                setOpen(null);
              });
              announce(kindSaved(doc.filename, kind));
              // In its new list, or gone from this person's reach.
              focusFirst(changeId(file.firstId));
              soon(["docs", "bid"]);
            }}
          />
        );
    }
  }

  // ---------------------------------------- a paper

  function openPaper(item: SubmissionItemResponse, through: boolean, after = NONE_SEEN) {
    ask({ on: "item", itemId: item.id, name: item.name, through, seen: after });
  }
  // What is missing first, then what to look at again, each in the list's order.
  const nextPaper = (from: readonly SubmissionItemResponse[], after: ReadonlySet<string>) =>
    [...requiredMissing(from), ...requiredToLookAt(from, all)].find((item) => !after.has(item.id));

  function paperSaved(item: SubmissionItemResponse) {
    if (open?.on !== "item") return;
    const { through } = open;
    const after = new Set(open.seen).add(item.id);
    const next = through
      ? nextPaper(
          listed.map((one) => (one.id === item.id ? item : one)),
          after,
        )
      : undefined;
    announce(savedWords(item));
    flushSync(() => {
      reads.putItem(item);
      if (next === undefined) setOpen(null);
      // Its question takes focus as it opens.
      else openPaper(next, true, after);
    });
    if (next === undefined) focusFirst(...(through ? [] : [itemButtonId(item.id)]));
  }

  // ---------------------------------------- the title's buttons

  const [checking, setChecking] = useState(false);
  async function checkAgain() {
    setChecking(true);
    await reads.checkAgain();
    setChecking(false);
  }

  function press(button: TitleButton) {
    switch (button.kind) {
      case "go_through": {
        const first = nextPaper(listed, NONE_SEEN);
        if (first !== undefined) openPaper(first, true);
        return;
      }
      case "check_again":
        void checkAgain();
        return;
      case "replace":
      case "remove":
      case "read_again":
      case "say_kind": {
        const file = all.find((one) => one.doc.id === button.doc.id);
        if (file === undefined) return;
        const from = titleButtonId(button.kind);
        if (button.kind === "replace") chooseNewer(file, "title", from);
        else if (button.kind === "read_again") void readAgain(file, "title");
        else {
          ask({
            on: "file",
            firstId: file.firstId,
            filename: file.doc.filename,
            at: "title",
            from,
            what: button.kind === "remove" ? "remove" : "kind",
          });
        }
      }
    }
  }

  // ---------------------------------------- the two lists of files

  const uploadRow = ({ file, ended }: UploadLine, under = false) => (
    <UploadRow
      key={file.id}
      file={file}
      under={under}
      ended={ended}
      onRetry={(id) => uploads?.retry(id)}
      onDismiss={(id) => uploads?.dismiss(id)}
    />
  );

  function fileRow(file: PageFile) {
    const { doc, firstId } = file;
    const mayChange = mayAdd && restrictedBy(doc, actions) === null;
    const isOpen = open?.on === "file" && open.at === "row" && open.firstId === firstId;
    const about = {
      on: "file" as const,
      firstId,
      filename: doc.filename,
      at: "row" as const,
      from: changeId(firstId),
    };
    return (
      <FileRow
        key={firstId}
        file={file}
        state={fileState(doc, { actions, read, closed, items })}
        mayChange={mayChange}
        open={isOpen}
        onChange={() => (isOpen ? leave() : ask({ ...about, what: "menu" }))}
        onSayKind={
          mayChange && doc.being_read !== true && maybeNotTheTender(file, all)
            ? () => ask({ ...about, from: askKindId(firstId), what: "kind" })
            : null
        }
        offer={
          mayChange &&
          offersToClose(sent, doc) && (
            <KeepOffer
              tenderId={bid.id}
              file={file}
              actions={actions}
              organisation={organisation}
              read={read}
              signedOff={signedOff}
              closed={closed}
              runKey={reads.runKey}
              onKept={(kept) => {
                flushSync(() => {
                  reads.putDoc(kept);
                  // What was asked about it was asked of an open file.
                  if (open?.on === "file" && open.firstId === firstId) setOpen(null);
                });
                announce(holdsPrices.kept(kept.filename));
                focusFirst(changeId(firstId));
                soon(["docs", "bid"]);
              }}
              onChanged={() => void now(["docs"])}
            />
          )
        }
        coming={places.under.get(firstId)?.map((one) => uploadRow(one, true))}
      >
        {isOpen && fileQuestion("row")}
      </FileRow>
    );
  }

  function fileList(list: FileList) {
    const lines = places[list];
    const none = byList[list].length === 0 && lines.length === 0;
    const onFiles = (given: File[]) => uploads?.add(target, given, { list });
    // Nothing from the client yet: the box is what this page is for.
    if (list === "client" && none && mayAdd) {
      return (
        <section className="docs-list__box" aria-label={LIST_NAME.client}>
          <DropZone bidName={bid.name} onFiles={onFiles} over={DROP_WORDS.client.over} />
        </section>
      );
    }
    return (
      <section aria-labelledby={`docs-list-${list}`}>
        <h2 id={`docs-list-${list}`}>{LIST_NAME[list]}</h2>
        {none ? (
          !mayAdd && <p className="docs-list__none">{nothingHere(list, closed)}</p>
        ) : (
          // "list" said again: Safari drops it from a list with no markers.
          <ul role="list" className="docs-list__files">
            {byList[list].map(fileRow)}
            {lines.map((one) => uploadRow(one))}
          </ul>
        )}
        {mayAdd && <DropPlace list={list} first={none} onFiles={onFiles} />}
      </section>
    );
  }

  const reading = runIsGoing(bid) && bid.open_gate === null && read !== true;
  const titleQuestion = fileQuestion("title");

  return (
    <main className="docs" {...keepsFocus.handlers}>
      <div className="docs__head">
        <BackToBid bidId={bid.id} name={bid.name} />
        <DocsNow
          words={words}
          title={title}
          onPress={press}
          busy={checking ? "check_again" : readingAgain !== null ? "read_again" : null}
          question={titleQuestion}
          trouble={trouble?.at === "title" ? <Trouble>{trouble.words}</Trouble> : null}
        />
      </div>

      {(reads.stale || reads.stopped) && (
        <div className="docs__notice">
          <Notice variant={reads.stale ? "warning" : "info"} status>
            {reads.stale ? STALE : POLL_STOPPED}
          </Notice>
          <Button
            variant="text"
            busy={checking}
            busyLabel="Checking"
            onClick={() => void checkAgain()}
          >
            {CHECK_AGAIN}
          </Button>
        </div>
      )}
      {/* No role: it was read out as it happened. */}
      {gone?.on === "file" && <Notice variant="info">{gone.words}</Notice>}

      <div className="docs__columns">
        <div className="docs__files">
          {fileList("client")}
          {fileList("ours")}
        </div>
        <SendList
          facts={{ items, files: all, read, reading, signedOff, closed }}
          items={listed}
          mayTick={mayTick}
          actions={actions}
          openId={openItem}
          question={
            asked !== null &&
            open?.on === "item" && (
              <ItemQuestion
                key={asked.id}
                tenderId={bid.id}
                item={asked}
                nameId={itemNameId(asked.id)}
                items={listed}
                files={all}
                actions={actions}
                organisation={organisation}
                read={read}
                runKey={reads.runKey}
                signedOff={signedOff}
                closed={closed}
                upload={places.forItem}
                onAdd={
                  mayAdd
                    ? (file, kind) =>
                        uploads.add(target, [file], { list: "ours", kind, forItem: asked.id })
                    : null
                }
                onRetry={(id) => uploads?.retry(id)}
                onDismiss={(id) => uploads?.dismiss(id)}
                onLeave={leave}
                onSaved={paperSaved}
                onKindSet={(doc) => {
                  reads.putDoc(doc);
                  soon(["docs", "bid"]);
                }}
                itemsNow={reads.itemsNow}
                docsNow={reads.docsNow}
              />
            )
          }
          onOpen={(item) => openPaper(item, false)}
          onCheckAgain={() => void checkAgain()}
          gone={gone?.on === "item" ? gone.words : null}
        />
      </div>

      <input
        ref={replacer}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file chosen again is a change too.
          event.target.value = "";
          if (file !== undefined) newerChosen(file);
        }}
      />
    </main>
  );
}

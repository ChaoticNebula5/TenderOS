import { ApiError } from "../api/client";
import { formatErrorDetail, readEnvelopeCode } from "../api/formatErrorDetail";
import type { HeldFile } from "./heldFiles";

// Every sentence New bid shows or says (DESIGN.md, Words), apart from the
// fields' own, which Edit details has too (bidform/fieldWords.ts), and the
// reasons a value is refused (bidValue.ts) and a file is (uploadWords.ts).
// newBidWords.test.ts holds each one.

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

// ------------------------------------------------------------ the documents

export const HELD_TITLE = "Tender documents";
export const SENT_ONCE_CREATED = "They are sent once the bid is created.";
export const WILL_NOT_BE_SENT = "Will not be sent";
export const REMOVE = "Remove";

// Said as files are added: each refused file with its reason, then how many
// will go.
export function heldSaid(added: readonly HeldFile[]): string {
  const refused = added.filter((one) => one.refused !== null);
  const going = added.length - refused.length;
  const said = refused.map((one) => `${one.file.name}: ${one.refused}`);
  if (going === 1) {
    const name = added.find((one) => one.refused === null)!.file.name;
    said.push(`${name} will be sent once the bid is created.`);
  } else if (going > 1) {
    said.push(`${going} files will be sent once the bid is created.`);
  }
  return said.join(" ");
}

export const ALREADY_HELD = "Those files are already here.";
export const removedSaid = (name: string) => `${name} removed.`;

// ------------------------------------------------------------ the preview

export const PREVIEW_LABEL = "How it will look on Home";
// Where the name goes in the row, until one is typed.
export const NO_NAME_YET = "Bid name";

// ------------------------------------------------------------ the button

// Counts only the files that will go (heldFiles.ts, filesToSend).
export function createButton(files: number): string {
  return files === 0
    ? "Create bid"
    : `Create bid and send ${plural(files, "document", "documents")}`;
}

export const CREATING = "Creating...";

// ------------------------------------------------------------ creating failed

// What happened, what became of the person's work, and what to do next. Every
// try carries a key (attemptKeys.ts), so trying the same details again is
// safe in every case here: it is answered with the first bid if there is one.
export function createFailed(error: unknown, files: number): string {
  const kept =
    files === 0
      ? "What you typed is still here."
      : "What you typed and the files you added are still here.";
  const again = "Try again: the same details will not make a second bid.";

  if (!(error instanceof ApiError)) {
    return `TenderOS did not answer, so it is not known whether the bid was created. ${kept} ${again}`;
  }
  const code = readEnvelopeCode(error.body);
  if (error.status === 409 && code === "IDEMPOTENCY_IN_PROGRESS") {
    const wait =
      error.retryAfterSeconds === null
        ? "a few seconds"
        : plural(error.retryAfterSeconds, "second", "seconds");
    return `TenderOS is still working on your first try. ${kept} Wait ${wait}, then try again: it will not make a second bid.`;
  }
  if (error.status === 403) {
    return `TenderOS refused this: your role here can no longer create a bid, so none was created. ${kept} Ask an admin of your organisation.`;
  }
  if (error.status === 429) {
    const wait =
      error.retryAfterSeconds === null
        ? "a minute"
        : plural(error.retryAfterSeconds, "second", "seconds");
    return `TenderOS is busy, so the bid was not created. ${kept} Try again in ${wait}.`;
  }
  if (error.status === 422) {
    const said = formatErrorDetail(error).replace(/\.$/, "");
    return `TenderOS did not take these details, so the bid was not created. It said: ${said}. ${kept}`;
  }
  if (error.status >= 500) {
    return `TenderOS had a problem creating the bid (${error.status}). ${kept} ${again}`;
  }
  return `TenderOS could not create the bid (${error.status}). ${kept} ${again}`;
}

// ------------------------------------------------------------ a role that cannot

// For a person whose role may not create a bid: who can, in place of a form
// that would fail. `who` is roleFacts' sentence, "Only a bid manager or an
// admin can start a bid.", or null while the role table is not to hand.
export function cannotCreate(organisation: string | null, who: string | null): string {
  const where = organisation === null ? "this organisation" : organisation;
  const ask =
    who === null
      ? "Ask an admin of the organisation to start it."
      : `${who} Ask one of them to start it.`;
  return `Your role in ${where} cannot start a bid. ${ask} Once it is created, it is on Home for you too.`;
}

// As Home says it to a person in no organisation.
export const NO_ORGANISATION =
  "You are not in an organisation, so there is nowhere to start a bid. Ask an admin of one to add you, with the email you signed up with.";

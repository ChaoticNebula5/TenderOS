import type { TenderStatus } from "../api/client";

// The title of a page of a closed bid, where the page is about something else
// and the bid's own page says the rest (closedWords.ts). Requirements and
// Compliance have it.

const CLOSED: Readonly<Record<Exclude<TenderStatus, "created">, string>> = {
  submitted: "This bid was submitted.",
  won: "Your team won this bid.",
  lost: "This bid was lost.",
  withdrawn: "This bid was withdrawn.",
};

export const closedLine = (status: TenderStatus): string =>
  CLOSED[status as keyof typeof CLOSED] ?? "This bid is closed.";

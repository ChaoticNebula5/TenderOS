import type { ComponentType } from "react";
import { DecisionPage, FinishPage, OutcomeLinePage, OutcomePage } from "./decisionPages";
import {
  BarPage,
  ButtonPage,
  CardPage,
  ChipPage,
  ConfirmPage,
  EmptyPage,
  FieldPage,
  LoadingPage,
  NoticePage,
  PillPage,
  TablePage,
} from "./pages";
import { OptionPage, PaperPage, ProgressPage, QueuePage, ReviewPage } from "./reviewPages";

// Every gallery page: its address (?part=id) and its heading. Each is also in
// e2e/support/screens.ts, so the harness checks it; parts.test.ts fails if one
// is missing there.
//
// wide: the page brings its own width and gutters, as a whole screen does.

export const PARTS: readonly {
  id: string;
  name: string;
  Page: ComponentType;
  wide?: true;
}[] = [
  { id: "button", name: "Buttons", Page: ButtonPage },
  { id: "pill", name: "Pills", Page: PillPage },
  { id: "card", name: "Cards", Page: CardPage },
  { id: "field", name: "Fields", Page: FieldPage },
  { id: "table", name: "Table", Page: TablePage },
  { id: "chip", name: "Chips and segmented controls", Page: ChipPage },
  { id: "notice", name: "Notices", Page: NoticePage },
  { id: "confirm", name: "Confirm", Page: ConfirmPage },
  { id: "empty", name: "Empty states", Page: EmptyPage },
  { id: "loading", name: "Loading", Page: LoadingPage },
  { id: "bar", name: "Tally and phase bar", Page: BarPage },
  { id: "progress", name: "Progress line", Page: ProgressPage },
  { id: "paper", name: "Paper", Page: PaperPage },
  { id: "queue", name: "Queue", Page: QueuePage },
  { id: "option", name: "Decision options", Page: OptionPage },
  { id: "decision", name: "Decision panel", Page: DecisionPage },
  { id: "outcome", name: "Outcome", Page: OutcomePage },
  { id: "outcome-line", name: "Outcome lines", Page: OutcomeLinePage, wide: true },
  { id: "finish", name: "Finish bar", Page: FinishPage, wide: true },
  { id: "review", name: "Review layout", Page: ReviewPage, wide: true },
];

import type { ComponentType } from "react";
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
} from "./pages";
import { PaperPage } from "./reviewPages";

// Every gallery page: its address (?part=id) and its heading. Each is also in
// e2e/support/screens.ts, so the harness checks it; parts.test.ts fails if one
// is missing there.

export const PARTS: readonly { id: string; name: string; Page: ComponentType }[] = [
  { id: "button", name: "Buttons", Page: ButtonPage },
  { id: "pill", name: "Pills", Page: PillPage },
  { id: "card", name: "Cards", Page: CardPage },
  { id: "field", name: "Fields", Page: FieldPage },
  { id: "chip", name: "Chips and segmented controls", Page: ChipPage },
  { id: "notice", name: "Notices", Page: NoticePage },
  { id: "confirm", name: "Confirm", Page: ConfirmPage },
  { id: "empty", name: "Empty states", Page: EmptyPage },
  { id: "loading", name: "Loading", Page: LoadingPage },
  { id: "bar", name: "Tally and phase bar", Page: BarPage },
  { id: "paper", name: "Paper", Page: PaperPage },
];

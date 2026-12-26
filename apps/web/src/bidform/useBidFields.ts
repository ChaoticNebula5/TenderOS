import { useRef, useState } from "react";
import type { ChangeEvent, RefObject } from "react";
import { flushSync } from "react-dom";
import { readBidValue } from "../newbid/bidValue";
import { useAnnounce } from "../shell/announce";
import { readForm } from "./bidForm";
import type { BidForm, FormRead } from "./bidForm";
import {
  DATE_UNFINISHED,
  STILL_CREATED,
  TIME_NEEDS_A_DATE,
  TIME_NEEDS_A_DATE_OR_NONE,
  TIME_UNFINISHED,
  clientRefused,
  dueReadBack,
  nameRefused,
  readBackSaid,
  valueReadBack,
} from "./fieldWords";
import type { ReadBack } from "./fieldWords";

// What is typed in a bid's fields, and when each field says what is wrong with
// it. BidFields.tsx draws them; New bid and Edit details each hold one of
// these.
//
// A field is left alone while it is first typed in. It says what is wrong once
// it is left, or once the form is sent; a name, only once the form is sent. A
// form opened on a bid that exists passes what was stored (`opened`): a name
// that is as it was stored is never judged, because the bid may be older than
// the rule and the other fields can still be saved.

// Which fields show what is wrong with them. The value is not here: its
// refusal is held as the sentence itself (valueRefused, below).
interface Shown {
  // The bid's name and the client's, both only once the form is sent.
  names: boolean;
  due: boolean;
}

// A date or time field with only some of its parts typed gives no text at
// all, so the browser is asked (validity.badInput).
interface HalfTyped {
  date: boolean;
  time: boolean;
}

export interface BidFieldsState {
  typed: BidForm;
  read: FormRead;
  // The date or the time has only some of its parts: its empty text is not
  // "cleared".
  halfTyped: boolean;
  // Every field can be sent as it stands.
  stands: boolean;
  set: (field: keyof BidForm) => (event: ChangeEvent<HTMLInputElement>) => void;
  // Puts other text in the fields, for a bid that changed meanwhile.
  replace: (form: BidForm) => void;
  leaveDue: () => void;
  leaveValue: () => void;
  // The form is sent. True when a field stops it: every field then says what
  // is wrong with it, and focus is on the first.
  refuse: (form: HTMLFormElement | null) => boolean;
  dateField: RefObject<HTMLInputElement | null>;
  timeField: RefObject<HTMLInputElement | null>;
  // What each field shows now.
  wrong: {
    name: string | null;
    client: string | null;
    date: string | null;
    time: string | null;
    value: string | null;
  };
  dueRead: ReadBack | null;
  timeAlone: string | null;
  valueRead: ReadBack | null;
  valueLineKept: boolean;
}

interface Options {
  // What is stored, for a form opened on a bid that exists.
  opened?: BidForm;
  // What a passed date does not stop (fieldWords.ts).
  still?: string;
}

export function useBidFields(
  start: BidForm,
  { opened, still = STILL_CREATED }: Options = {},
): BidFieldsState {
  const announce = useAnnounce();
  const [typed, setTyped] = useState<BidForm>(start);
  const [shown, setShown] = useState<Shown>({ names: false, due: false });
  const [half, setHalf] = useState<HalfTyped>({ date: false, time: false });
  // The refusal the value's field is showing. It is not worked out again at
  // every key: "3,84,0" is on its way to "3,84,00,000", and a sentence that
  // came and went as it was typed would move everything under it. It is set
  // when the field is left or the form is sent, and goes once the amount can
  // be read.
  const [valueRefused, setValueRefused] = useState<string | null>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const timeField = useRef<HTMLInputElement>(null);
  // What was last said for each field, so leaving it twice says it once.
  const said = useRef<Record<string, string>>({});

  const read = readForm(typed);
  const set = (field: keyof BidForm) => (event: ChangeEvent<HTMLInputElement>) => {
    const { value, validity } = event.target;
    setTyped((now) => ({ ...now, [field]: value }));
    // A date or a time just finished is no longer half typed.
    if (field === "date" || field === "time") {
      setHalf((now) => ({ ...now, [field]: validity.badInput }));
    }
    // A refusal that is showing goes once the amount can be read, or is
    // cleared. While it still cannot be read the sentence stays as it is.
    if (field === "value" && readBidValue(value).kind !== "refused") setValueRefused(null);
  };
  const halfTypedNow = (): HalfTyped => ({
    date: dateField.current?.validity.badInput ?? false,
    time: timeField.current?.validity.badInput ?? false,
  });

  // ---- what is wrong with each field, and whether it says so yet
  function dueProblems(at: HalfTyped): { date: string | null; time: string | null } {
    const date =
      at.date || read.due.kind === "unfinished"
        ? DATE_UNFINISHED
        : read.due.kind === "time-alone"
          ? TIME_NEEDS_A_DATE_OR_NONE
          : null;
    return { date, time: at.time ? TIME_UNFINISHED : null };
  }
  const nameProblem =
    opened !== undefined && typed.name === opened.name ? null : nameRefused(read.name);
  const clientProblem =
    opened !== undefined && typed.client === opened.client ? null : clientRefused(read.client);
  const dueWrong = shown.due ? dueProblems(half) : { date: null, time: null };

  // ---- what was understood, read back
  const dueStands = dueWrong.date === null && dueWrong.time === null;
  // A stored date that is past and was not touched is not about to be saved,
  // so nothing is said about saving it.
  const dueAsStored =
    opened !== undefined && typed.date === opened.date && typed.time === opened.time;
  const readDue = () => dueReadBack(read.due, new Date(), dueAsStored ? null : still);
  const valueRead = valueReadBack(read.value);

  function sayOnce(field: string, words: string | null) {
    if (words === null || said.current[field] === words) return;
    said.current[field] = words;
    announce(words);
  }

  // A field that opened filled in, and was only passed through: nothing in it
  // is new, so nothing is read back. Once it has been read back, putting the
  // stored text back is a change too.
  const passedThrough = (field: string, asStored: boolean) =>
    asStored && said.current[field] === undefined;

  // Leaving the date and the time together: going from one to the other is
  // not leaving them.
  function leaveDue() {
    const at = halfTypedNow();
    setHalf(at);
    setShown((before) => ({ ...before, due: true }));
    const wrong = dueProblems(at);
    const back = passedThrough("due", dueAsStored) ? null : readDue();
    sayOnce(
      "due",
      wrong.date ?? wrong.time ?? (back === null ? null : readBackSaid("Due date", back)),
    );
  }

  // Leaving the value is when it is refused, or stops being.
  function leaveValue() {
    const refused = read.value.kind === "refused" ? read.value.reason : null;
    setValueRefused(refused);
    const asStored = opened !== undefined && typed.value === opened.value;
    const back = passedThrough("value", asStored) ? null : valueRead;
    sayOnce("value", refused ?? (back === null ? null : readBackSaid("Estimated value", back)));
  }

  const standsAt = (at: HalfTyped) =>
    nameProblem === null &&
    clientProblem === null &&
    !at.date &&
    !at.time &&
    (read.due.kind === "none" || read.due.kind === "read") &&
    read.value.kind !== "refused";

  function refuse(form: HTMLFormElement | null): boolean {
    const at = halfTypedNow();
    if (standsAt(at)) return false;
    // Every field says what is wrong with it, and focus goes to the first.
    flushSync(() => {
      setHalf(at);
      setShown({ names: true, due: true });
      setValueRefused(read.value.kind === "refused" ? read.value.reason : null);
    });
    form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    return true;
  }

  return {
    typed,
    read,
    halfTyped: half.date || half.time,
    stands: standsAt(half),
    set,
    replace: setTyped,
    leaveDue,
    leaveValue,
    refuse,
    dateField,
    timeField,
    wrong: {
      name: shown.names ? nameProblem : null,
      client: shown.names ? clientProblem : null,
      date: dueWrong.date,
      time: dueWrong.time,
      value: valueRefused,
    },
    dueRead: dueStands ? readDue() : null,
    // While a time is first typed in, what it still needs is said in plain ink.
    timeAlone: dueStands && read.due.kind === "time-alone" ? TIME_NEEDS_A_DATE : null,
    valueRead,
    // An amount that cannot be read yet, with no refusal showing: its line is
    // kept, empty, so nothing under the field moves as it is typed.
    valueLineKept: read.value.kind === "refused" && valueRefused === null,
  };
}

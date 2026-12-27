import { useState } from "react";
import type { DocumentResponse } from "../../api/client";
import type { Actions } from "../../home/bidState";
import { holdsPrices } from "./itemWords";
import { KeepToPricing } from "./KeepToPricing";
import { Trouble } from "./Question";
import type { PageFile } from "./versions";

// In a file's row: "Everyone in Konark Infra Systems can open this file.", and
// the words that keep it to the pricing roles. It is there while this page has
// sent the file as the price workbook and the bid still has it open
// (sentAsPrices.ts says when). A refusal is said here, and the offer stays.

interface KeepOfferProps {
  tenderId: string;
  file: PageFile;
  actions: Actions;
  organisation: string | null;
  read: boolean | null;
  signedOff: boolean;
  closed: boolean;
  runKey: string | null;
  onKept: (doc: DocumentResponse) => void;
  // The api answered that the file is not as this page has it.
  onChanged: () => void;
}

export function KeepOffer({ onChanged, ...rest }: KeepOfferProps) {
  const [trouble, setTrouble] = useState<string | null>(null);
  return (
    <div className="keep-offer">
      <p className="keep-offer__open">{holdsPrices.isOpen(rest.organisation)}</p>
      <KeepToPricing
        {...rest}
        inRow
        onKeeping={(going) => {
          if (going) setTrouble(null);
        }}
        onRefused={(words, changed) => {
          setTrouble(words);
          if (changed) onChanged();
        }}
      />
      {trouble !== null && <Trouble>{trouble}</Trouble>}
    </div>
  );
}

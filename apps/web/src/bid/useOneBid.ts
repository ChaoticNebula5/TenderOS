import { useCallback, useEffect, useRef, useState } from "react";
import { getTender } from "../api/client";
import type { BidListItemResponse } from "../api/client";
import { isGone } from "./bidReader";

// One read of the bid, for a page that is about the bid but does not follow
// it: Edit details and the full history. The Bid page, which follows a run,
// has a reader of its own (bidReader.ts).

export interface OneBid {
  bid: BidListItemResponse | null;
  // The bid is not there, or is in an organisation this person is not in.
  gone: boolean;
  failed: boolean;
  readAgain: () => Promise<void>;
}

type Now = Omit<OneBid, "readAgain">;

const WAITING: Now = { bid: null, gone: false, failed: false };

export function useOneBid(tenderId: string): OneBid {
  const [now, setNow] = useState(WAITING);
  // Each read is numbered, so a late answer never replaces a newer one, and
  // none is applied once the page has gone.
  const latest = useRef(0);

  const readAgain = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const bid = await getTender(tenderId);
      if (mine === latest.current) setNow({ bid, gone: false, failed: false });
    } catch (err) {
      if (mine === latest.current) setNow({ bid: null, gone: isGone(err), failed: true });
    }
  }, [tenderId]);

  useEffect(() => {
    void readAgain();
    return () => {
      latest.current += 1;
    };
  }, [readAgain]);

  return { ...now, readAgain };
}

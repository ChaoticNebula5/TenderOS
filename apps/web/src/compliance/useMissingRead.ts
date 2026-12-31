import { useEffect, useState } from "react";

// One thing the open row still lacks: its page of the tender, or its proof. It is
// read as soon as it is missing, once, and again only when a person asks. The
// sheets show the rest: that it is on the way, or that it could not be read.

interface MissingRead {
  failed: boolean;
  again: () => Promise<void>;
}

// `missing`: the id to read, or null when nothing is missing. `read` puts what
// it reads on the page, and gives null when it could not.
export function useMissingRead(
  missing: string | null,
  read: (id: string) => Promise<unknown>,
): MissingRead {
  const [unread, setUnread] = useState<string | null>(null);
  useEffect(() => {
    if (missing === null) return;
    let here = true;
    void read(missing).then((found) => {
      if (here) setUnread(found === null ? missing : null);
    });
    return () => {
      here = false;
    };
  }, [missing, read]);
  return {
    failed: missing !== null && unread === missing,
    again: async () => {
      if (missing !== null) setUnread((await read(missing)) === null ? missing : null);
    },
  };
}

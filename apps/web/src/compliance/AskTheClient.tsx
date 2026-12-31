import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/Button";
import { useAnnounce } from "../shell/announce";

// What to ask the client, in the words to send, and a button that copies them.
// TenderOS sends nothing to anybody, so nothing here may sound as if it did.
//
// A browser can refuse the copying, and on an address without https it has none.
// The words are then selected, so that one more press of the person's own copies
// them.

const COPIED_FOR_MS = 2000;

async function isCopied(words: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(words);
    return true;
  } catch {
    // Refused, or not there at all.
    return false;
  }
}

// How the person copies what is selected, on what they have in their hands.
function selectedWords(): string {
  if (window.matchMedia("(pointer: coarse)").matches) return "The question is selected.";
  const key = navigator.userAgent.includes("Mac") ? "Command" : "Ctrl";
  return `The question is selected. Press ${key} and C to copy it.`;
}

export function AskTheClient({ question }: { question: string }) {
  const announce = useAnnounce();
  const words = useRef<HTMLQuoteElement>(null);
  const [says, setSays] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forget = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => forget, []);

  async function copy() {
    forget();
    if (await isCopied(question)) {
      announce("The question is copied.");
      setSays("Copied.");
      timer.current = setTimeout(() => setSays(null), COPIED_FOR_MS);
      return;
    }
    // The row can have closed meanwhile.
    if (words.current === null) return;
    window.getSelection()?.selectAllChildren(words.current);
    const how = selectedWords();
    announce(how);
    setSays(how);
  }

  return (
    <div className="answer__question">
      <p className="answer__ask">What to ask the client</p>
      <blockquote ref={words}>{question}</blockquote>
      <div className="answer__copy">
        <Button onClick={() => void copy()}>Copy the question</Button>
        {says !== null && <span>{says}</span>}
      </div>
    </div>
  );
}

import { useLayoutEffect, useRef } from "react";
import { Notice } from "../components/ui/Notice";

// What the page says when the person's own place here has changed: they left,
// they are not an admin any more. The controls they were on have gone, so focus
// comes here, which also reads it out.
export function PageNotice({ words }: { words: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (words !== null) box.current!.focus();
  }, [words]);

  if (words === null) return null;
  return (
    <div ref={box} className="page-notice" tabIndex={-1}>
      <Notice variant="info">{words}</Notice>
    </div>
  );
}

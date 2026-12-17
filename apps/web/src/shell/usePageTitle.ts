import { useEffect } from "react";

const APP = "TenderOS";

// What the browser's tab says while a page is open: "Konark Infra Systems,
// TenderOS". The page comes first, because a narrow tab shows only the start.
// Leaving the page puts back the app's own name (index.html), which is what a
// page that does not use this yet shows.
export function usePageTitle(page: string): void {
  useEffect(() => {
    document.title = `${page}, ${APP}`;
    return () => {
      document.title = APP;
    };
  }, [page]);
}

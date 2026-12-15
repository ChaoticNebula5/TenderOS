import "./Wordmark.css";

// "TenderOS" as the canvas draws it. The header links it to Home. Login keeps
// its own (.wordmark in styles/layout.css) until that screen is rebuilt.
export function Wordmark() {
  return (
    <span className="tender-wordmark">
      Tender<span className="tender-wordmark__os">OS</span>
    </span>
  );
}

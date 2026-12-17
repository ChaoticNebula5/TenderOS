import "./Wordmark.css";

// "TenderOS" as the canvas draws it. The header links it to Home. Login has a
// plain title instead until that screen is rebuilt.
export function Wordmark() {
  return (
    <span className="tender-wordmark">
      Tender<span className="tender-wordmark__os">OS</span>
    </span>
  );
}

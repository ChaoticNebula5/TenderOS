import "./Wordmark.css";

// "TenderOS" as the canvas draws it. The header links it to Home; on the sign-in
// pages it leads nowhere.
export function Wordmark() {
  return (
    <span className="tender-wordmark">
      Tender<span className="tender-wordmark__os">OS</span>
    </span>
  );
}

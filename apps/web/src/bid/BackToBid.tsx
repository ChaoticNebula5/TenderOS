import { Link } from "react-router-dom";
import { BackIcon } from "../components/ui/icons";
import "./BackToBid.css";

// The way back to the bid, above the title of Edit details and of the full
// history: an arrow and the bid's own name, so it also says which bid the
// page is about.

export function BackToBid({ bidId, name }: { bidId: string; name: string }) {
  return (
    <Link className="back-to-bid" to={`/tenders/${bidId}`}>
      <BackIcon className="back-to-bid__arrow" />
      <span className="back-to-bid__name">{name}</span>
    </Link>
  );
}

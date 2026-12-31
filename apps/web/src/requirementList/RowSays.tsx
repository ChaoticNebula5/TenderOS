import { Link } from "react-router-dom";
import { Button } from "../components/ui/Button";
import { Trouble } from "../documents/page/Question";

// Why the last press in a row did not go through: under its buttons, or in the
// form in their place. The Requirements and the Compliance page both have it.

export interface RowTrouble {
  words: string;
  // What to know about it, after it.
  more?: string;
  // The Compliance page is where it is put right.
  toCompliance?: true;
  // The bid's page has what it names.
  toBid?: true;
  // Given when nobody can say whether it was saved.
  onCheckAgain?: () => void;
  checking?: boolean;
}

export function RowSays({ trouble, bidId }: { trouble: RowTrouble; bidId: string }) {
  return (
    <div className="requirement__trouble">
      <Trouble>
        {trouble.words}
        {trouble.more !== undefined && <span className="requirement__more"> {trouble.more}</span>}
      </Trouble>
      {trouble.toBid && <Link to={`/tenders/${bidId}`}>Go to the bid</Link>}
      {trouble.toCompliance && <Link to={`/tenders/${bidId}/compliance`}>Go to compliance</Link>}
      {trouble.onCheckAgain && (
        <Button
          variant="text"
          busy={trouble.checking}
          busyLabel="Checking..."
          onClick={trouble.onCheckAgain}
        >
          Check again
        </Button>
      )}
    </div>
  );
}

import { useId } from "react";
import { TextField } from "../components/ui/FormFields";
import { VALUE_EXAMPLES } from "../newbid/bidValue";
import type { ReadBack } from "./fieldWords";
import type { BidFieldsState } from "./useBidFields";
import "./BidFields.css";

// A bid's six fields, as New bid and Edit details both show them: the name set
// as the title it will be, the client beside the tender number, the due date
// beside its time, and the value. Under the date and the value, what was
// understood is read back large enough to catch a slip.
//
// useBidFields.ts holds what is typed and says when a field is wrong; this
// lays it out. `readOnly` is for while the page sends: what was sent is what
// the fields show, and nothing typed then is lost without a word. Not
// disabled, which would drop the focus and take the fields out of the Tab
// order.

export function BidFields({ fields, readOnly }: { fields: BidFieldsState; readOnly: boolean }) {
  const dueSaid = useId();
  const valueSaid = useId();
  const { typed, set, wrong, dueRead, timeAlone, valueRead, valueLineKept } = fields;
  const dueDescribed = dueRead !== null || timeAlone !== null ? dueSaid : undefined;
  return (
    <div className="bid-fields">
      <div className="bid-fields__name">
        <TextField
          label="Bid name"
          placeholder="What your team will call it"
          value={typed.name}
          onChange={set("name")}
          readOnly={readOnly}
          error={wrong.name}
        />
      </div>
      <div className="bid-fields__pair">
        <TextField
          label="Client"
          optional
          placeholder="Who issued the tender"
          value={typed.client}
          onChange={set("client")}
          readOnly={readOnly}
          error={wrong.client}
        />
        <TextField
          label="Tender number"
          optional
          placeholder="As on the notice"
          // The api keeps at most 100 characters of it.
          maxLength={100}
          value={typed.tenderNumber}
          onChange={set("tenderNumber")}
          readOnly={readOnly}
        />
      </div>
      <div>
        <div
          className="bid-fields__pair"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) fields.leaveDue();
          }}
        >
          <TextField
            ref={fields.dateField}
            label="Due date"
            optional
            type="date"
            value={typed.date}
            onChange={set("date")}
            readOnly={readOnly}
            error={wrong.date}
            describedBy={dueDescribed}
          />
          <TextField
            ref={fields.timeField}
            label="Time, IST"
            optional
            type="time"
            value={typed.time}
            onChange={set("time")}
            readOnly={readOnly}
            error={wrong.time}
            describedBy={dueDescribed}
          />
        </div>
        <ReadBackLine id={dueSaid} read={dueRead} plain={timeAlone} />
      </div>
      <div>
        <TextField
          label="Estimated value in rupees"
          optional
          inputMode="text"
          placeholder={VALUE_EXAMPLES}
          value={typed.value}
          onChange={set("value")}
          onBlur={fields.leaveValue}
          readOnly={readOnly}
          error={wrong.value}
          describedBy={valueRead !== null ? valueSaid : undefined}
        />
        <ReadBackLine id={valueSaid} read={valueRead} kept={valueLineKept} />
      </div>
    </div>
  );
}

// What was understood of a field, under it: the figure in the title face at
// the section step, and the same thing in full beside it. Or one plain
// sentence. Nothing drawn when there is nothing to say, unless the line is
// kept: then it is there and empty, as high as a figure's line, so what is
// under the field does not move while the field is typed in. The empty line
// is not the field's description, and a screen reader does not meet it.
function ReadBackLine({
  id,
  read,
  plain = null,
  kept = false,
}: {
  id: string;
  read: ReadBack | null;
  plain?: string | null;
  kept?: boolean;
}) {
  if (read === null && plain === null) {
    if (!kept) return null;
    return (
      <p className="bid-fields__said" aria-hidden="true">
        {/* A read-back's two parts, each holding a space that does not
            collapse: the line is laid out as a figure's is, to the pixel. */}
        <span className="bid-fields__figure">{"\u00a0"}</span>{" "}
        <span className="bid-fields__full">{"\u00a0"}</span>
      </p>
    );
  }
  return (
    <p id={id} className="bid-fields__said">
      {read === null ? (
        plain
      ) : (
        <>
          <span
            className={
              read.passed ? "bid-fields__figure bid-fields__figure--passed" : "bid-fields__figure"
            }
          >
            {read.figure}
          </span>{" "}
          <span className="bid-fields__full">{read.full}</span>
        </>
      )}
    </p>
  );
}

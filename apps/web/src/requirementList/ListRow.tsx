import type { ReactNode } from "react";
import type { ArrowRows } from "../components/ui/useArrowRows";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import { ofRow, rowId } from "./rowIds";
import "./RequirementList.css";

// One row of a list of requirements: a button that opens it, and what is under
// it while it is open. What stands in the button is each page's own
// (requirements/RequirementRow.tsx, compliance/AnswerRow.tsx). What the keys,
// the focus and the holds need to know of a row is here, once.

export interface ListRowProps {
  id: string;
  // Said of the whole row: "requirement--strong".
  looks?: readonly (string | false)[];
  open: boolean;
  onPress: () => void;
  keys: ReturnType<ArrowRows["propsOf"]>;
  // While it is open: it may have opened by itself just now.
  still?: HeldStillHandlers;
  head: ReactNode;
  // What is under it, while it is open.
  children: ReactNode;
}

const NO_LOOKS: readonly (string | false)[] = [];

export function ListRow({
  id,
  looks = NO_LOOKS,
  open,
  onPress,
  keys,
  still,
  head,
  children,
}: ListRowProps) {
  const all = ["requirement", open && "requirement--open", ...looks];
  return (
    <li className={all.filter(Boolean).join(" ")} {...still}>
      <button
        {...keys}
        data-arrow-row=""
        id={rowId(id)}
        type="button"
        className="requirement__row"
        aria-expanded={open}
        aria-controls={open ? `${rowId(id)}-open` : undefined}
        onClick={onPress}
      >
        {head}
      </button>
      {open && (
        <div id={`${rowId(id)}-open`} className="requirement__open" {...ofRow(id)}>
          {children}
        </div>
      )}
    </li>
  );
}

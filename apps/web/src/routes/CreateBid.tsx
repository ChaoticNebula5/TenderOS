import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { createTender } from "../api/client";
import { formatErrorDetail } from "../api/formatErrorDetail";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { Field } from "../components/ui/Field";
import { Notice } from "../components/ui/Notice";
import { dueValue } from "./createBidValues";

// Screen 6 (Part J). Navigates to the dashboard on success - screen 7
// (Upload and processing status, §7 step 4) will give a created tender its
// own detail route to land on instead; not built yet.
export function CreateBid() {
  const { organizationId } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [clientName, setClientName] = useState("");
  const [tenderNumber, setTenderNumber] = useState("");
  const [estimatedValue, setEstimatedValue] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!organizationId) return;
    setError(null);
    setSubmitting(true);
    try {
      await createTender(organizationId, {
        name,
        client_name: clientName || null,
        tender_number: tenderNumber.trim() || null,
        // Sent as typed: a string, never a number, so its digits stay
        // exact. The API says what it refuses (a comma, a third decimal).
        estimated_value: estimatedValue.trim() || null,
        submission_due_at: dueValue(dueDate, dueTime),
      });
      navigate("/", { replace: true });
    } catch (err) {
      setError(formatErrorDetail(err));
    } finally {
      setSubmitting(false);
    }
  }

  // Form column capped at --width-form (640px, DESIGN.md Layout "Content
  // width"; plan item 13), replacing the hardcoded 480. Labels keep their
  // exact text: golden-path.spec.ts (step 2, create bid) fills
  // getByLabel("Name", exact) and clicks the page's only button named
  // "Create bid".
  return (
    <main className="old-density form-column">
      <h1>Create bid</h1>
      <form onSubmit={handleSubmit}>
        <Field label="Name">
          <input type="text" required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Client name">
          <input type="text" value={clientName} onChange={(e) => setClientName(e.target.value)} />
        </Field>
        <Field label="Tender number">
          <input
            type="text"
            maxLength={100}
            value={tenderNumber}
            onChange={(e) => setTenderNumber(e.target.value)}
          />
        </Field>
        <Field label="Estimated value (₹)" hint="Digits only, for example 1500000.00">
          <input
            type="text"
            inputMode="decimal"
            value={estimatedValue}
            onChange={(e) => setEstimatedValue(e.target.value)}
          />
        </Field>
        <Field label="Due date">
          <input
            type="date"
            value={dueDate}
            onChange={(e) => {
              setDueDate(e.target.value);
              if (!e.target.value) setDueTime("");
            }}
          />
        </Field>
        <Field label="Due time (IST)" hint="Leave empty if the notice gives only a date">
          <input
            type="time"
            value={dueTime}
            disabled={!dueDate}
            onChange={(e) => setDueTime(e.target.value)}
          />
        </Field>

        {error && (
          <Notice variant="failed" alert>
            {error}
          </Notice>
        )}

        <Button type="submit" variant="primary" busy={submitting} busyLabel="Creating...">
          Create bid
        </Button>
      </form>
    </main>
  );
}

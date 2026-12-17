import { REQ, type Status } from "../data/tender";

const inState = (st: Status) => REQ.filter((r) => r.st === st).length;

/** Chapter 3. The world shows each requirement wired to the evidence that settled it. */
export function Eligibility() {
  return (
    <section className="ch" id="match" data-ch="2" data-hold=".18">
      <div className="col">
        <h2>Each criterion checked against your company&apos;s records</h2>
        <p className="txt">
          TenderOS looks for documents that support each criterion, proposes a result and cites the
          file behind it. A person confirms the results.
        </p>
        <div className="tally">
          <p className="m">
            <b>{inState("met")}</b>
            <span>Met, each supported by a cited document.</span>
          </p>
          <p className="pt">
            <b>{inState("part")}</b>
            <span>Partially met. Two qualifying similar works against the three required.</span>
          </p>
          <p className="g">
            <b>{inState("gap")}</b>
            <span>
              Not met. Clause 11.7 asks for a list of subcontractors with the bid, and the records
              hold none.
            </span>
          </p>
        </div>
      </div>
    </section>
  );
}

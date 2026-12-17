import { LINKS } from "../data/links";
import { els } from "../world/store";

/**
 * Chapter 1. The world beside it is the overview sphere, which can be dragged. The band in
 * the heading is drawn by world/highlight.ts, and then shown on one document's cited line.
 */
export function Overview() {
  return (
    <section className="ch" id="top" data-ch="0">
      <div className="col">
        <h1>
          Check every statement in your bid{" "}
          <mark
            className="cited"
            ref={(el) => {
              els.cited = el;
            }}
          >
            against its source
          </mark>
        </h1>
        <p className="lead">
          TenderOS reads the tender and your company&apos;s records, checks each eligibility
          criterion and drafts the technical bid. It marks the statements it finds no support for.
        </p>
        <div className="row-b">
          <a className="btn p" href={LINKS.howItWorks}>
            See how it works
          </a>
        </div>
        <p className="note">
          <span className="h-m">Drag to rotate the documents.</span>
          <span className="h-t">Swipe sideways to rotate the documents.</span>
        </p>
      </div>
    </section>
  );
}

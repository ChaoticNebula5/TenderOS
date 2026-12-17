import { LINKS } from "../data/links";

/** Chapter 6. The world beside it is the submission stack, which can be thrown. */
export function Submission() {
  return (
    <section className="ch r" id="bid" data-ch="5">
      <div className="col">
        <h2>The bid is finished when a person signs it off</h2>
        <p className="txt">
          People confirm the requirements, the compliance check, the team and the pricing. Sign-off
          lists what is still open.
        </p>
        <div className="row-b">
          <a className="btn s" href={LINKS.code}>
            See the code on GitHub
          </a>
        </div>
        <p className="note">Built with LangGraph, Gemini, PostgreSQL and Neo4j.</p>
      </div>
    </section>
  );
}

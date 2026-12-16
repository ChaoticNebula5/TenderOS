import { createRoot } from "react-dom/client";
import "../src/styles/tokens.css";
import "../src/index.css";
import "../src/styles/layout.css";
import "./kit.css";
import { PARTS } from "./parts";

// The component gallery: one page per shared component, every state, made-up
// data. `npm run dev`, then /kit/. It needs no sign-in and no API.
//
// It is not part of the app. The app's build starts from the index.html one
// folder up, which never reaches this one. data-tenderos-kit is the mark
// e2e/kit.spec.ts looks for in what is served, to show that it stays so.

const id = new URLSearchParams(location.search).get("part");
const part = PARTS.find((one) => one.id === id);
document.title = part ? `${part.name}: components` : "Components";

createRoot(document.getElementById("root")!).render(
  <main className={part?.wide ? "kit kit--wide" : "kit"} data-tenderos-kit="">
    <h1>{part?.name ?? "Components"}</h1>
    {part ? (
      <part.Page />
    ) : (
      <ul>
        {PARTS.map(({ id, name }) => (
          <li key={id}>
            <a href={`?part=${id}`}>{name}</a>
          </li>
        ))}
      </ul>
    )}
  </main>,
);

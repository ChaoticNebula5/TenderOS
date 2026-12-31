import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { letPointerGo } from "./src/hooks/holdPointer";

// A page that has just closed a question holds the mouse for the whole window for
// half a second. The tests of a file share one window, and the next one's page is
// a new page.
afterEach(letPointerGo);

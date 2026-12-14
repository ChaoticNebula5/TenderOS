// Applies a theme a person chose in this browser before the page first
// paints. index.html loads this as a classic script in <head>, so it runs
// while the page is still being parsed; the app's own bundle is a module
// script and runs too late to prevent a flash. It is a file, not an inline
// script, because the Content-Security-Policy allows scripts from this
// origin only.
//
// With no choice stored the page carries no data-theme attribute and the
// stylesheet follows the system setting (src/styles/tokens.css). Only the
// exact values "light" and "dark" are applied. Storage that is unavailable
// or throws (a private window, blocked site data) changes nothing.
//
// The key is read here and written by the app's theme control; the two
// must use the same name.
(function () {
  try {
    var choice = window.localStorage.getItem("tenderos.theme");
    if (choice === "light" || choice === "dark") {
      document.documentElement.setAttribute("data-theme", choice);
    }
  } catch {
    // No stored choice can be read, so the system setting applies.
  }
})();

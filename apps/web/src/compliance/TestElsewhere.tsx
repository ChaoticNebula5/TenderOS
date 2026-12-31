import { useLocation, useNavigate } from "react-router-dom";

// Tests only: any other page of the app, for testPage.tsx. It says its address and
// has the browser's Back, so that a test can leave the Compliance page and return.

export function TestElsewhere() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <main>
      another page: {pathname}
      <button type="button" onClick={() => navigate(-1)}>
        Back in the browser
      </button>
    </main>
  );
}

import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import { RequireAuth } from "./auth/RequireAuth";
import { Bid } from "./routes/Bid";
import { BidEdit } from "./routes/BidEdit";
import { BidHistory } from "./routes/BidHistory";
import { Bids } from "./routes/Bids";
import { CommercialFindings } from "./routes/CommercialFindings";
import { Compliance } from "./routes/Compliance";
import { Documents } from "./routes/Documents";
import { EmployeeProfile } from "./routes/EmployeeProfile";
import { GraphExplorer } from "./routes/GraphExplorer";
import { Home } from "./routes/Home";
import { KnowledgeSelections } from "./routes/KnowledgeSelections";
import { NewBid } from "./routes/NewBid";
import { Organisation } from "./routes/Organisation";
import { ProposalWorkspace } from "./routes/ProposalWorkspace";
import { Readiness } from "./routes/Readiness";
import { RedteamFindings } from "./routes/RedteamFindings";
import { Requirements } from "./routes/Requirements";
import { TalentImportReview } from "./routes/TalentImportReview";
import { TalentLibrary } from "./routes/TalentLibrary";
import { TeamWorkspace } from "./routes/TeamWorkspace";
import { AppShell, PageContent } from "./shell/AppShell";
import { TenderLayout } from "./shell/TenderLayout";
import { SignInScreens } from "./signin/SignInScreens";

// One RequireAuth wraps the shell (a layout route) instead of one RequireAuth
// per route, so the shell stays mounted across navigation and only the screen
// below it swaps.
//
// The sign-in and sign-up pages stand beside the routes: SignInScreens.tsx says
// why. Their routes render nothing, and are here so the addresses are known.
//
// A bid's own page (/tenders/:tenderId) is the Bid page, in the frame like the
// pages outside a bid, and so are its documents, Edit details and its history.
// Its requirements and its compliance put the frame inside the page, because the
// review's bar under it runs across the window.
//
// The bid pages not yet rebuilt sit under TenderLayout, which draws their tab
// strip. That layout has no path of its own and each page under it carries its
// whole path, so only one route can match /tenders/:tenderId. The layout and
// its pages still read tenderId from useParams: a match's params are those of
// its whole branch. "/tenders/new" is a static segment and still outranks
// ":tenderId".
const BID = "/tenders/:tenderId";

// Own export, separate from App's BrowserRouter, so AppRoutes.test.tsx can
// render the real route tree inside a MemoryRouter.
export function AppRoutes() {
  return (
    <>
      <SignInScreens />
      <Routes>
        <Route path="/sign-in" element={null} />
        <Route path="/sign-up" element={null} />
        <Route path="/login" element={<OldAddress />} />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route element={<PageContent width="home" />}>
            <Route path="/" element={<Home />} />
          </Route>
          <Route element={<PageContent />}>
            <Route path="/bids" element={<Bids />} />
            <Route path="/tenders/new" element={<NewBid />} />
            <Route path="/organisation" element={<Organisation />} />
            <Route path="/talent" element={<TalentLibrary />} />
            <Route path="/talent/import" element={<TalentImportReview />} />
            <Route path="/talent/employees/:knowledgeItemId" element={<EmployeeProfile />} />
            <Route path={BID} element={<Bid />} />
            <Route path={`${BID}/documents`} element={<Documents />} />
            <Route path={`${BID}/edit`} element={<BidEdit />} />
            <Route path={`${BID}/history`} element={<BidHistory />} />
          </Route>
          <Route element={<PageContent width="window" />}>
            <Route path={`${BID}/requirements`} element={<Requirements />} />
            <Route path={`${BID}/compliance`} element={<Compliance />} />
          </Route>
          <Route element={<TenderLayout />}>
            <Route path={`${BID}/team`} element={<TeamWorkspace />} />
            <Route path={`${BID}/commercial`} element={<CommercialFindings />} />
            <Route path={`${BID}/knowledge-selections`} element={<KnowledgeSelections />} />
            <Route path={`${BID}/proposal`} element={<ProposalWorkspace />} />
            <Route path={`${BID}/redteam`} element={<RedteamFindings />} />
            <Route path={`${BID}/graph`} element={<GraphExplorer />} />
            <Route path={`${BID}/readiness`} element={<Readiness />} />
          </Route>
        </Route>
      </Routes>
    </>
  );
}

// A link or a bookmark to the page as it was called. Whatever came with it goes
// along, above all the page this person was on their way to.
function OldAddress() {
  const { search, hash, state } = useLocation();
  return <Navigate to={{ pathname: "/sign-in", search, hash }} state={state} replace />;
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;

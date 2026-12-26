import { PlatformOrganizationsPage } from '@/pages/platform-organizations-page';
import { OrganizationPage } from '@/pages/organization-page';
import { EvaluationPage } from '@/pages/evaluation-page';
import { AnswerFeedbackPage } from '@/pages/answer-feedback-page';
import { IndexUpgradesPage } from '@/pages/index-upgrades-page';
import {
  createBrowserRouter,
  Navigate,
  RouterProvider,
} from 'react-router-dom';
import { AppShell } from '@/components/app-shell';
import { DocumentsPage } from '@/pages/documents-page';
import { SourcePage } from '@/pages/source-page';
import { DocumentDetailPage } from '@/pages/document-detail-page';
import { ReviewQueuePage } from '@/pages/review-queue-page';
import { LoginPage } from '@/pages/login-page';
import { TravelPolicyPage } from '@/pages/travel-policy-page';
import { AskPage } from '@/pages/ask-page';
import { SearchPage } from '@/pages/search-page';
import { GraphPage } from '@/pages/graph-page';
import { WikiReadingPage, WikiLegacyLink } from '@/pages/wiki-page';
import { WikiBookPage } from '@/pages/wiki-book-page';
import { WikiBookStudioPage } from '@/pages/wiki-book-studio-page';
import { WikiRebuildPage } from '@/pages/wiki-rebuild-page';
import { WikiDueReviewsPage } from '@/pages/wiki-due-reviews-page';
import { WikiReviewSchedulePage } from '@/pages/wiki-review-schedule-page';
import { WikiSourceReviewPage } from '@/pages/wiki-source-review-page';
import { WikiStudioDetailPage, WikiStudioPage } from '@/pages/wiki-studio-page';
import {
  RequireAuth,
  RequireRole,
  RequireSuperAdmin,
} from '@/components/require-auth';
import { ThemeProvider } from '@/components/dashboard/theme-provider';
import { DashboardPage } from '@/pages/dashboard-page';
import { AppErrorPage } from '@/pages/app-error-page';

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage />, errorElement: <AppErrorPage /> },
  {
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <AppErrorPage />,
    children: [
      { path: '/', element: <Navigate to="/dashboard" replace /> },
      { path: '/dashboard', element: <DashboardPage /> },
      { path: '/documents', element: <DocumentsPage /> },
      { path: '/sources/:id', element: <SourcePage /> },
      { path: '/documents/:id', element: <DocumentDetailPage /> },
      { path: '/ask', element: <AskPage /> },
      { path: '/ask/travel-policy', element: <TravelPolicyPage /> },
      { path: '/search', element: <SearchPage /> },
      { path: '/graph', element: <GraphPage /> },
      { path: '/wiki', element: <WikiReadingPage /> },
      { path: '/wiki/pages/:id', element: <WikiReadingPage /> },
      { path: '/wiki/books/:id', element: <WikiBookPage /> },
      { path: '/wiki/studio', element: <WikiStudioPage /> },
      {
        path: '/wiki/studio/source-reviews',
        element: <WikiSourceReviewPage />,
      },
      {
        path: '/wiki/studio/review-schedules',
        element: <WikiDueReviewsPage />,
      },
      {
        path: '/wiki/studio/books',
        element: (
          <RequireRole role="ADMIN">
            <WikiBookStudioPage />
          </RequireRole>
        ),
      },
      { path: '/wiki/studio/:id', element: <WikiStudioDetailPage /> },
      { path: '/wiki/studio/:id/rebuild', element: <WikiRebuildPage /> },
      {
        path: '/wiki/studio/:id/review-schedule',
        element: <WikiReviewSchedulePage />,
      },
      { path: '/wiki/:id', element: <WikiLegacyLink /> },
      { path: '/evaluation', element: <EvaluationPage /> },
      { path: '/organization', element: <OrganizationPage /> },
      {
        path: '/platform/organizations',
        element: <PlatformOrganizationsPage />,
      },
      {
        path: '/index-upgrades',
        element: (
          <RequireSuperAdmin>
            <IndexUpgradesPage />
          </RequireSuperAdmin>
        ),
      },
      {
        path: '/answer-feedback',
        element: (
          <RequireRole role="ADMIN">
            <AnswerFeedbackPage />
          </RequireRole>
        ),
      },
      {
        path: '/review',
        element: (
          <RequireRole role="ADMIN">
            <ReviewQueuePage />
          </RequireRole>
        ),
      },
    ],
  },
]);

function App() {
  return (
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>
  );
}

export default App;

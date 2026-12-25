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
import { AskPage } from '@/pages/ask-page';
import { SearchPage } from '@/pages/search-page';
import { GraphPage } from '@/pages/graph-page';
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
      { path: '/search', element: <SearchPage /> },
      { path: '/graph', element: <GraphPage /> },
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

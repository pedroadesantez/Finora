import { createBrowserRouter, Link, Navigate, Outlet } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { buttonClass } from '../components/ui';
import {
  AuthLayout,
  ForgotPasswordPage,
  ResetPasswordPage,
  SignedOutOnly,
  SignInPage,
  SignUpPage,
  VerifyEmailPage,
} from '../features/auth';
import { AccountsPage } from '../features/accounts';
import { CategoriesPage, ExchangeRatesPage } from '../features/lists';
import { BillsPage } from '../features/bills';
import { BudgetsPage } from '../features/budgets';
import { CalendarPage } from '../features/calendar';
import { GoalsPage } from '../features/goals';
import { NotificationsPage } from '../features/notifications';
import { AssetsPage } from '../features/assets';
import { InvestmentsPage } from '../features/investments';
import { LoansPage } from '../features/loans';
import { NetWorthPage } from '../features/net-worth';
import { HomePage } from '../features/home';
import { TransactionsPage } from '../features/transactions';
import {
  PreferencesPage,
  ProfilePage,
  SecurityPage,
  SettingsLayout,
  WorkspacePage,
} from '../features/settings';
import { sessionQuery } from '../lib/session';
import { useTheme } from '../lib/theme';
import { AppLayout } from './layout';

function Root() {
  const { data } = useQuery(sessionQuery);
  useTheme(data?.settings.theme);
  return <Outlet />;
}

function Message({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action: React.ReactNode;
}) {
  return (
    <main className="mx-auto max-w-md px-5 py-20">
      <title>{`${title} · Finora`}</title>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 mb-6 text-muted">{text}</p>
      {action}
    </main>
  );
}

export const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: (
      <Message
        title="This page stopped working"
        text="Reload it to try again. Anything you already saved is safe."
        action={
          <a href="/" className={buttonClass()}>
            Reload Finora
          </a>
        }
      />
    ),
    children: [
      {
        element: <AuthLayout />,
        children: [
          {
            element: <SignedOutOnly />,
            children: [
              { path: 'sign-in', element: <SignInPage /> },
              { path: 'sign-up', element: <SignUpPage /> },
              { path: 'forgot-password', element: <ForgotPasswordPage /> },
            ],
          },
          { path: 'verify-email', element: <VerifyEmailPage /> },
          { path: 'reset-password', element: <ResetPasswordPage /> },
        ],
      },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <HomePage /> },
          { path: 'transactions', element: <TransactionsPage /> },
          { path: 'accounts', element: <AccountsPage /> },
          { path: 'budgets', element: <BudgetsPage /> },
          { path: 'goals', element: <GoalsPage /> },
          { path: 'bills', element: <BillsPage /> },
          { path: 'net-worth', element: <NetWorthPage /> },
          { path: 'investments', element: <InvestmentsPage /> },
          { path: 'assets', element: <AssetsPage /> },
          { path: 'loans', element: <LoansPage /> },
          { path: 'calendar', element: <CalendarPage /> },
          { path: 'notifications', element: <NotificationsPage /> },
          {
            path: 'settings',
            element: <SettingsLayout />,
            children: [
              { index: true, element: <Navigate to="profile" replace /> },
              { path: 'profile', element: <ProfilePage /> },
              { path: 'preferences', element: <PreferencesPage /> },
              { path: 'workspace', element: <WorkspacePage /> },
              { path: 'categories', element: <CategoriesPage /> },
              { path: 'exchange-rates', element: <ExchangeRatesPage /> },
              { path: 'security', element: <SecurityPage /> },
            ],
          },
        ],
      },
      {
        path: '*',
        element: (
          <Message
            title="Page not found"
            text="The address may be mistyped, or the page may have moved."
            action={
              <Link to="/" className={buttonClass()}>
                Go to Home
              </Link>
            }
          />
        ),
      },
    ],
  },
]);

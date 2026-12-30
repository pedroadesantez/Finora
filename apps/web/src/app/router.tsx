import { createBrowserRouter, Link, Navigate, Outlet } from 'react-router';
import type { ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { buttonClass, Loading } from '../components/ui';
import {
  AuthLayout,
  ForgotPasswordPage,
  ResetPasswordPage,
  AccountDeletedPage,
  SignedOutOnly,
  SignInPage,
  SignUpPage,
  VerifyEmailPage,
} from '../features/auth';
import { BusinessOnly, InvoicingPage } from '../features/business';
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

/** Pages load when someone first opens them, which keeps the first visit small. */
const page =
  <Name extends string>(load: () => Promise<Record<Name, ComponentType>>, name: Name) =>
  async () => ({ Component: (await load())[name] });

export const router = createBrowserRouter([
  {
    element: <Root />,
    hydrateFallbackElement: <Loading />,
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
          { path: 'account-deleted', element: <AccountDeletedPage /> },
        ],
      },
      {
        element: <AppLayout />,
        children: [
          { index: true, lazy: page(() => import('../features/home'), 'HomePage') },
          {
            path: 'transactions',
            lazy: page(() => import('../features/transactions'), 'TransactionsPage'),
          },
          { path: 'accounts', lazy: page(() => import('../features/accounts'), 'AccountsPage') },
          { path: 'budgets', lazy: page(() => import('../features/budgets'), 'BudgetsPage') },
          { path: 'goals', lazy: page(() => import('../features/goals'), 'GoalsPage') },
          { path: 'bills', lazy: page(() => import('../features/bills'), 'BillsPage') },
          { path: 'net-worth', lazy: page(() => import('../features/net-worth'), 'NetWorthPage') },
          {
            path: 'investments',
            lazy: page(() => import('../features/investments'), 'InvestmentsPage'),
          },
          { path: 'assets', lazy: page(() => import('../features/assets'), 'AssetsPage') },
          { path: 'loans', lazy: page(() => import('../features/loans'), 'LoansPage') },
          {
            element: <BusinessOnly />,
            children: [
              {
                path: 'invoices',
                lazy: async () => {
                  const { InvoicesPage } = await import('../features/invoices');
                  return { element: <InvoicesPage key="sale" direction="sale" /> };
                },
              },
              {
                path: 'invoices/new',
                lazy: async () => {
                  const { NewInvoicePage } = await import('../features/invoice-form');
                  return { element: <NewInvoicePage key="sale" direction="sale" /> };
                },
              },
              {
                path: 'purchases',
                lazy: async () => {
                  const { InvoicesPage } = await import('../features/invoices');
                  return { element: <InvoicesPage key="purchase" direction="purchase" /> };
                },
              },
              {
                path: 'purchases/new',
                lazy: async () => {
                  const { NewInvoicePage } = await import('../features/invoice-form');
                  return { element: <NewInvoicePage key="purchase" direction="purchase" /> };
                },
              },
              {
                path: 'invoices/:id',
                lazy: page(() => import('../features/invoice'), 'InvoicePage'),
              },
              {
                path: 'invoices/:id/edit',
                lazy: page(() => import('../features/invoice-form'), 'EditInvoicePage'),
              },
              {
                path: 'purchases/:id',
                lazy: page(() => import('../features/invoice'), 'InvoicePage'),
              },
              {
                path: 'purchases/:id/edit',
                lazy: page(() => import('../features/invoice-form'), 'EditInvoicePage'),
              },
              {
                path: 'contacts',
                lazy: page(() => import('../features/contacts'), 'ContactsPage'),
              },
            ],
          },
          { path: 'reports', element: <Navigate to="income" replace /> },
          { path: 'reports/:kind', lazy: page(() => import('../features/reports'), 'ReportPage') },
          { path: 'insights', lazy: page(() => import('../features/insights'), 'InsightsPage') },
          { path: 'workbooks', lazy: page(() => import('../features/workbooks'), 'WorkbooksPage') },
          { path: 'workbooks/:id', lazy: () => import('../features/workbook') },
          { path: 'calendar', lazy: page(() => import('../features/calendar'), 'CalendarPage') },
          {
            path: 'notifications',
            lazy: page(() => import('../features/notifications'), 'NotificationsPage'),
          },
          {
            path: 'settings',
            lazy: page(() => import('../features/settings'), 'SettingsLayout'),
            children: [
              { index: true, element: <Navigate to="profile" replace /> },
              { path: 'profile', lazy: page(() => import('../features/settings'), 'ProfilePage') },
              {
                path: 'preferences',
                lazy: page(() => import('../features/settings'), 'PreferencesPage'),
              },
              {
                path: 'workspace',
                lazy: page(() => import('../features/settings'), 'WorkspacePage'),
              },
              {
                element: <BusinessOnly />,
                children: [{ path: 'business', element: <InvoicingPage /> }],
              },
              {
                path: 'categories',
                lazy: page(() => import('../features/lists'), 'CategoriesPage'),
              },
              {
                path: 'category-rules',
                lazy: page(() => import('../features/category-rules'), 'CategoryRulesPage'),
              },
              {
                path: 'exchange-rates',
                lazy: page(() => import('../features/lists'), 'ExchangeRatesPage'),
              },
              {
                path: 'security',
                lazy: page(() => import('../features/settings'), 'SecurityPage'),
              },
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

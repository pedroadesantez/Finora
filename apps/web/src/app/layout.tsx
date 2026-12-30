import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChartColumn,
  ArrowLeftRight,
  Bell,
  CalendarDays,
  Car,
  ChartLine,
  ChartPie,
  FileText,
  House,
  Landmark,
  Lightbulb,
  LogOut,
  Menu,
  PiggyBank,
  ReceiptText,
  Scale,
  Settings,
  ShoppingCart,
  Table2,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useToast } from '../components/toast';
import { Button, Loading, Logo, Notice, SelectField } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { notificationsQuery, useWorkspace } from '../lib/records';
import { sessionQuery, useAccount } from '../lib/session';
import { cx } from '../lib/util';
import { openWorkspace } from '../lib/workspace';

// Each module adds its entry here when it works end to end.
const navigation: {
  to: string;
  label: string;
  Icon: LucideIcon;
  end: boolean;
  /** Left out everywhere else. */
  only?: 'business' | 'personal';
}[] = [
  { to: '/', label: 'Home', Icon: House, end: true },
  { to: '/invoices', label: 'Invoices', Icon: FileText, end: false, only: 'business' },
  { to: '/purchases', label: 'Purchases', Icon: ShoppingCart, end: false, only: 'business' },
  { to: '/contacts', label: 'Contacts', Icon: Users, end: false, only: 'business' },
  { to: '/transactions', label: 'Transactions', Icon: ArrowLeftRight, end: false },
  { to: '/accounts', label: 'Accounts', Icon: Wallet, end: false },
  { to: '/budgets', label: 'Budgets', Icon: ChartPie, end: false },
  { to: '/goals', label: 'Goals', Icon: PiggyBank, end: false, only: 'personal' },
  { to: '/bills', label: 'Bills', Icon: ReceiptText, end: false },
  { to: '/calendar', label: 'Calendar', Icon: CalendarDays, end: false },
  { to: '/net-worth', label: 'Net worth', Icon: Scale, end: false },
  { to: '/investments', label: 'Investments', Icon: ChartLine, end: false },
  { to: '/assets', label: 'Assets', Icon: Car, end: false },
  { to: '/loans', label: 'Loans', Icon: Landmark, end: false },
  { to: '/reports', label: 'Reports', Icon: ChartColumn, end: false },
  { to: '/insights', label: 'Insights', Icon: Lightbulb, end: false },
  { to: '/workbooks', label: 'Spreadsheets', Icon: Table2, end: false },
  { to: '/notifications', label: 'Notifications', Icon: Bell, end: false },
  { to: '/settings', label: 'Settings', Icon: Settings, end: false },
];

function UnreadCount() {
  const { workspace } = useWorkspace();
  const unread = useQuery(notificationsQuery(workspace.id)).data?.unread ?? 0;
  if (unread === 0) return null;
  return (
    <span className="ml-auto min-w-6 rounded-full bg-accent px-1.5 text-center text-sm font-semibold text-on-accent">
      {unread > 99 ? '99+' : unread}
      <span className="sr-only"> unread</span>
    </span>
  );
}

/** Only for people who have more than one. */
function WorkspaceSwitch({ onNavigate }: { onNavigate?: () => void }) {
  const { workspaces } = useAccount();
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  if (workspaces.length < 2) return null;
  return (
    <SelectField
      label="Workspace"
      value={workspace.id}
      options={workspaces.map(({ id, name }) => ({ value: id, label: name }))}
      onChange={(event) => {
        openWorkspace(event.target.value);
        // A record on screen does not exist in the other workspace.
        navigate('/');
        onNavigate?.();
      }}
    />
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useAccount();
  const { isBusiness } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const signOut = useMutation({
    mutationFn: () => api('/auth/sign-out', { method: 'POST' }),
    onSuccess: () => {
      client.setQueryData(sessionQuery.queryKey, null);
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' });
    },
    onError: (error) => {
      if (!(error instanceof ApiError && error.status === 401)) toast(error.message, 'error');
    },
  });
  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-4">
      <div className="px-2 pt-2">
        <Logo />
      </div>
      <WorkspaceSwitch onNavigate={onNavigate} />
      <nav aria-label="Main" className="flex-1 space-y-1">
        {navigation
          .filter(({ only }) => !only || (only === 'business') === isBusiness)
          .map(({ to, label, Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={onNavigate}
              className={({ isActive }) =>
                cx(
                  'flex min-h-11 items-center gap-3 rounded-lg px-3 font-medium',
                  isActive ? 'bg-accent-soft text-ink' : 'text-muted hover:text-ink',
                )
              }
            >
              <Icon size={20} aria-hidden />
              {label}
              {to === '/notifications' && <UnreadCount />}
            </NavLink>
          ))}
      </nav>
      <div className="border-t border-line pt-4">
        <div className="px-3 pb-2">
          <p className="truncate font-medium">{user.displayName}</p>
          <p className="truncate text-sm text-muted">{user.email}</p>
        </div>
        <button
          type="button"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
          className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 font-medium text-muted hover:text-ink"
        >
          <LogOut size={20} aria-hidden />
          Sign out
        </button>
      </div>
    </div>
  );
}

function Shell() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const previous = useRef(pathname);
  // Move focus to the new page, so keyboard and screen reader users are not left in the menu.
  useEffect(() => {
    if (previous.current !== pathname) main.current?.focus();
    previous.current = pathname;
  }, [pathname]);
  return (
    <div className="min-h-full lg:grid print:block lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-accent px-4 py-2 text-on-accent focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-screen border-r border-line bg-sunken lg:block print:hidden">
        <Sidebar />
      </aside>
      <header className="flex items-center justify-between border-b border-line px-4 py-2 lg:hidden print:hidden">
        <Logo />
        <NavLink
          to="/notifications"
          className="ml-auto flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2"
        >
          <Bell aria-hidden />
          <span className="sr-only">Notifications</span>
          <UnreadCount />
        </NavLink>
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger
            aria-label="Open menu"
            className="grid size-11 place-items-center rounded-lg"
          >
            <Menu aria-hidden />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
            <Dialog.Content
              aria-describedby={undefined}
              className="fixed inset-y-0 left-0 z-50 w-[min(18rem,85vw)] bg-canvas shadow-xl"
            >
              <Dialog.Title className="sr-only">Menu</Dialog.Title>
              <Sidebar onNavigate={() => setOpen(false)} />
              <Dialog.Close
                aria-label="Close menu"
                className="absolute top-4 right-3 grid size-11 place-items-center rounded-lg"
              >
                <X aria-hidden />
              </Dialog.Close>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </header>
      <main
        id="main"
        ref={main}
        tabIndex={-1}
        className="px-5 py-8 sm:px-8 lg:px-12 lg:py-10 print:p-0"
      >
        <Outlet />
      </main>
    </div>
  );
}

/** Lets signed-in people through and sends everyone else to sign in. */
export function AppLayout() {
  const query = useQuery(sessionQuery);
  const { pathname, search } = useLocation();
  if (query.isPending) return <Loading />;
  if (query.data === undefined) {
    return (
      <div className="mx-auto max-w-md space-y-4 p-8">
        <Notice kind="error">{query.error?.message}</Notice>
        <Button onClick={() => query.refetch()} busy={query.isFetching}>
          Try again
        </Button>
      </div>
    );
  }
  if (query.data === null) {
    const next = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + search)}`;
    return <Navigate to={`/sign-in${next}`} replace />;
  }
  return <Shell />;
}

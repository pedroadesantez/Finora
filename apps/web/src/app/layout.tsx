import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bell,
  CalendarDays,
  Car,
  ChartColumn,
  ChartLine,
  ChartPie,
  FileText,
  House,
  Landmark,
  LayoutGrid,
  Lightbulb,
  LogOut,
  PiggyBank,
  Plus,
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
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  ScrollRestoration,
  useLocation,
  useNavigate,
  useNavigation,
} from 'react-router';
import { useToast } from '../components/toast';
import {
  Button,
  Drawer,
  Loading,
  Logo,
  Notice,
  overlayClass,
  SelectField,
  sheetClass,
  Splash,
} from '../components/ui';
import { api, ApiError } from '../lib/api';
import { notificationsQuery, useWorkspace } from '../lib/records';
import { sessionQuery, useAccount } from '../lib/session';
import { cx } from '../lib/util';
import { openWorkspace } from '../lib/workspace';

const EntryForm = lazy(() =>
  import('../features/entry-form').then((module) => ({ default: module.EntryForm })),
);

interface Destination {
  to: string;
  label: string;
  Icon: LucideIcon;
  /** Left out everywhere else. */
  only?: 'business' | 'personal';
}
const home: Destination = { to: '/', label: 'Home', Icon: House };
const transactions: Destination = {
  to: '/transactions',
  label: 'Transactions',
  Icon: ArrowLeftRight,
};
const accounts: Destination = { to: '/accounts', label: 'Accounts', Icon: Wallet };
const invoices: Destination = {
  to: '/invoices',
  label: 'Invoices',
  Icon: FileText,
  only: 'business',
};

// Each module adds its entry here when it works end to end.
const groups: { title: string; items: Destination[] }[] = [
  {
    title: 'Business',
    items: [
      invoices,
      { to: '/purchases', label: 'Purchases', Icon: ShoppingCart, only: 'business' },
      { to: '/contacts', label: 'Contacts', Icon: Users, only: 'business' },
    ],
  },
  {
    title: 'Plan',
    items: [
      { to: '/budgets', label: 'Budgets', Icon: ChartPie },
      { to: '/goals', label: 'Goals', Icon: PiggyBank, only: 'personal' },
      { to: '/bills', label: 'Bills', Icon: ReceiptText },
      { to: '/calendar', label: 'Calendar', Icon: CalendarDays },
    ],
  },
  {
    title: 'Wealth',
    items: [
      accounts,
      { to: '/net-worth', label: 'Net worth', Icon: Scale },
      { to: '/investments', label: 'Investments', Icon: ChartLine },
      { to: '/assets', label: 'Assets', Icon: Car },
      { to: '/loans', label: 'Loans', Icon: Landmark },
    ],
  },
  {
    title: 'Understand',
    items: [
      { to: '/reports', label: 'Reports', Icon: ChartColumn },
      { to: '/insights', label: 'Insights', Icon: Lightbulb },
      { to: '/workbooks', label: 'Spreadsheets', Icon: Table2 },
    ],
  },
];

/** Only for people who have more than one. */
function WorkspaceSwitch({ onNavigate }: { onNavigate: () => void }) {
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
        onNavigate();
      }}
    />
  );
}

function SignOut() {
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
    <button
      type="button"
      disabled={signOut.isPending}
      onClick={() => signOut.mutate()}
      className="flex min-h-12 flex-1 items-center justify-center gap-2.5 rounded-control bg-sunken font-medium active:opacity-70"
    >
      <LogOut size={18} aria-hidden />
      Sign out
    </button>
  );
}

const tabStyle = (active: boolean) =>
  cx(
    'flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[0.6875rem] font-medium transition-colors',
    active ? 'text-ink' : 'text-muted',
  );
const tabIcon = (active: boolean) =>
  cx(
    'grid h-7 w-12 place-items-center rounded-full transition-colors duration-200',
    active && 'bg-accent-soft',
  );

/** Everything that has no place of its own in the bar. */
function More() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const { user } = useAccount();
  const { isBusiness } = useWorkspace();
  const close = () => setOpen(false);
  const shown = groups
    .map((group) => ({
      ...group,
      items: group.items.filter(({ only }) => !only || (only === 'business') === isBusiness),
    }))
    .filter((group) => group.items.length > 0);
  const inBar = ['/', '/transactions', isBusiness ? '/invoices' : '/accounts'];
  const active = !inBar.some((path) =>
    path === '/' ? pathname === '/' : pathname.startsWith(path),
  );
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={tabStyle(active)}>
        <span className={tabIcon(active)}>
          <LayoutGrid size={20} strokeWidth={1.75} aria-hidden />
        </span>
        More
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={cx(overlayClass, 'z-40')} />
        <Dialog.Content
          aria-describedby={undefined}
          className={cx(sheetClass, 'z-50 max-h-[90dvh] overflow-y-auto overscroll-contain')}
        >
          <div className="flex items-center gap-3 px-5 pt-4 pb-3">
            <span
              aria-hidden
              className="grid size-11 shrink-0 place-items-center rounded-full bg-brand text-lg font-semibold text-lime"
            >
              {user.displayName.trim().charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{user.displayName}</p>
              <p className="truncate text-sm text-muted">{user.email}</p>
            </div>
            <Dialog.Title className="sr-only">More</Dialog.Title>
            <Dialog.Close aria-label="Close menu" className="icon-button bg-sunken text-ink">
              <X size={20} aria-hidden />
            </Dialog.Close>
          </div>
          <div className="space-y-6 px-5 pb-6">
            <WorkspaceSwitch onNavigate={close} />
            <nav aria-label="All pages" className="space-y-5">
              {shown.map(({ title, items }) => (
                <div key={title}>
                  <h2 className="mb-1 text-sm font-medium text-muted">{title}</h2>
                  <div className="-mx-2 grid grid-cols-2">
                    {items.map(({ to, label, Icon }) => (
                      <NavLink
                        key={to}
                        to={to}
                        onClick={close}
                        className={({ isActive }) =>
                          cx(
                            'flex min-h-12 items-center gap-3 rounded-control px-2 font-medium active:bg-sunken',
                            isActive && 'bg-accent-soft',
                          )
                        }
                      >
                        <Icon size={20} strokeWidth={1.75} aria-hidden className="shrink-0" />
                        {label}
                      </NavLink>
                    ))}
                  </div>
                </div>
              ))}
              <div className="flex gap-2.5">
                <NavLink
                  to="/settings"
                  onClick={close}
                  className="flex min-h-12 flex-1 items-center justify-center gap-2.5 rounded-control bg-sunken font-medium active:opacity-70"
                >
                  <Settings size={18} aria-hidden />
                  Settings
                </NavLink>
                <SignOut />
              </div>
            </nav>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Tab({ to, label, Icon }: Destination) {
  return (
    <NavLink to={to} end={to === '/'} className={({ isActive }) => tabStyle(isActive)}>
      {({ isActive }) => (
        <>
          <span className={tabIcon(isActive)}>
            <Icon size={20} strokeWidth={1.75} aria-hidden />
          </span>
          {label}
        </>
      )}
    </NavLink>
  );
}

function TabBar() {
  const { isBusiness, canWrite } = useWorkspace();
  return (
    <nav
      aria-label="Main"
      className="tab-bar fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] print:hidden"
    >
      <div className="mx-auto flex h-16 max-w-lg items-center px-1">
        <Tab {...home} />
        <Tab {...transactions} />
        {canWrite && (
          <div className="grid flex-1 place-items-center">
            <Drawer
              title="Add transaction"
              trigger={
                <button
                  type="button"
                  aria-label="Add transaction"
                  className="grid size-12 place-items-center rounded-full bg-brand text-lime transition active:scale-92 dark:bg-lime dark:text-on-lime"
                >
                  <Plus size={24} aria-hidden />
                </button>
              }
            >
              {(close) => (
                <Suspense fallback={<Loading />}>
                  <EntryForm close={close} />
                </Suspense>
              )}
            </Drawer>
          </div>
        )}
        <Tab {...(isBusiness ? invoices : accounts)} />
        <More />
      </div>
    </nav>
  );
}

/** The page a page belongs to. Android's own Back button follows the history instead. */
function parentOf(pathname: string) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 2 || parts[0] === 'reports') return '/';
  return `/${parts.slice(0, -1).join('/')}`;
}

function TopBar() {
  const { pathname } = useLocation();
  const { workspaces } = useAccount();
  const { workspace, isBusiness } = useWorkspace();
  const unread = useQuery(notificationsQuery(workspace.id)).data?.unread ?? 0;
  const opening = useNavigation().state !== 'idle';
  const top = ['/', '/transactions', isBusiness ? '/invoices' : '/accounts'].includes(pathname);
  return (
    <header className="sticky top-0 z-10 bg-canvas/92 pt-[env(safe-area-inset-top)] backdrop-blur-md print:hidden">
      <div className="mx-auto flex h-14 max-w-lg items-center justify-between px-3">
        {top ? (
          <div className="flex min-w-0 items-center gap-2.5 pl-2">
            <Logo />
            {workspaces.length > 1 && (
              <span className="truncate border-l border-line pl-2.5 text-sm text-muted">
                {workspace.name}
              </span>
            )}
          </div>
        ) : (
          <Link to={parentOf(pathname)} aria-label="Back" className="icon-button text-ink">
            <ArrowLeft size={22} aria-hidden />
          </Link>
        )}
        <NavLink to="/notifications" className="icon-button relative text-ink">
          <Bell size={21} strokeWidth={1.75} aria-hidden />
          <span className="sr-only">Notifications</span>
          {unread > 0 && (
            <span className="absolute top-1 right-0.5 min-w-4.5 rounded-full bg-accent px-1 text-center text-[0.6875rem] leading-4.5 font-semibold text-on-accent">
              {unread > 99 ? '99+' : unread}
              <span className="sr-only"> unread</span>
            </span>
          )}
        </NavLink>
      </div>
      {opening && (
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 animate-late overflow-hidden">
          <div className="h-full w-2/5 animate-progress rounded-full bg-accent" />
        </div>
      )}
    </header>
  );
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function Shell() {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const previous = useRef(pathname);
  // A spreadsheet needs the whole screen and has its own bars.
  const whole = /^\/workbooks\/./.test(pathname);
  useEffect(() => {
    if (previous.current !== pathname) {
      // Move focus to the new page, so keyboard and screen reader users are not left in the menu.
      main.current?.focus({ preventScroll: true });
      if (!still())
        main.current?.animate(
          [
            { opacity: 0, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        );
    }
    previous.current = pathname;
  }, [pathname]);
  return (
    <div className="min-h-full">
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-accent px-4 py-2 text-on-accent focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      {!whole && <TopBar />}
      <main
        id="main"
        ref={main}
        tabIndex={-1}
        className={cx(
          'print:max-w-none print:p-0',
          // Made for a phone: on anything wider the page keeps the width of one.
          !whole && 'mx-auto max-w-lg px-4 pt-2 pb-28',
        )}
      >
        <Outlet />
      </main>
      {!whole && <TabBar />}
      {/* Every fresh load has the key "default", so those are told apart by their address. */}
      <ScrollRestoration getKey={({ key, pathname }) => (key === 'default' ? pathname : key)} />
    </div>
  );
}

/** Lets signed-in people through and sends everyone else to sign in. */
export function AppLayout() {
  const query = useQuery(sessionQuery);
  const { pathname, search } = useLocation();
  if (query.isPending) return <Splash />;
  if (query.data === undefined) {
    return (
      <div className="mx-auto max-w-md space-y-4 px-5 py-20">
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

import { abs } from '@finora/finance';
import type { Notification } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Clock } from 'lucide-react';
import { Link } from 'react-router';
import { Button, EmptyState, LoadError, Loading, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { useAct } from '../lib/forms';
import { formatDate, formatMoney } from '../lib/money';
import { notificationsQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';

function describe({ type, data }: Notification, locale: string) {
  const amount =
    data.amount && data.currency ? formatMoney(abs(data.amount), data.currency, locale) : '';
  const date = data.date ? formatDate(data.date, locale) : '';
  switch (type) {
    case 'bill_due':
      return {
        text: `${data.name} is due ${date}`,
        detail: amount,
        to: '/bills',
        Icon: Clock,
        icon: 'text-accent',
      };
    case 'bill_overdue':
      return {
        text: `${data.name} was due ${date}`,
        detail: `${amount}, not paid yet`,
        to: '/bills',
        Icon: CircleAlert,
        icon: 'text-danger',
      };
    case 'budget_near':
      return {
        text: `Your ${data.name} budget is almost used`,
        detail: `${amount} left this month`,
        to: '/budgets',
        Icon: Clock,
        icon: 'text-accent',
      };
    case 'budget_over':
      return {
        text: `You are over your ${data.name} budget`,
        detail: `By ${amount}`,
        to: '/budgets',
        Icon: CircleAlert,
        icon: 'text-danger',
      };
    case 'invoice_overdue':
      return {
        text: `${data.name} has not paid you yet`,
        detail: `${amount}, due ${date}`,
        to: '/invoices?state=overdue',
        Icon: CircleAlert,
        icon: 'text-danger',
      };
    case 'purchase_due':
      return {
        text: `Pay ${data.name}`,
        detail: `${amount}, due ${date}`,
        to: '/purchases?state=open',
        Icon: Clock,
        icon: 'text-accent',
      };
    case 'spending_high':
      return {
        text: `You are spending more than usual on ${data.name}`,
        detail: `${amount} so far this month`,
        to: '/insights',
        Icon: CircleAlert,
        icon: 'text-accent',
      };
    case 'large_expense':
      return {
        text: `${data.name} was larger than usual`,
        detail: `${amount} on ${date}`,
        to: '/insights',
        Icon: CircleAlert,
        icon: 'text-accent',
      };
    case 'possible_duplicate':
      return {
        text: `${data.name} may be recorded twice`,
        detail: `${amount} on ${date}`,
        to: '/insights',
        Icon: CircleAlert,
        icon: 'text-accent',
      };
    case 'balance_low':
      return {
        text: `Your accounts may fall below zero on ${date}`,
        detail: 'A forecast from your bills and usual spending',
        to: '/insights',
        Icon: CircleAlert,
        icon: 'text-danger',
      };
    case 'goal_reached':
      return {
        text: `You reached your goal: ${data.name}`,
        detail: `${amount} saved`,
        to: '/goals',
        Icon: CircleCheck,
        icon: 'text-positive',
      };
  }
}

export function NotificationsPage() {
  const { workspace, isBusiness, settings, base } = useWorkspace();
  const query = useQuery(notificationsQuery(workspace.id));
  const { act, busy } = useAct();
  const read = (ids?: string[]) =>
    api(`${base}/notifications/read`, { method: 'POST', body: { ids } });
  return (
    <div>
      <PageHeader
        title="Notifications"
        action={
          query.data &&
          query.data.unread > 0 && (
            <Button
              variant="secondary"
              className="min-h-10 px-4 text-sm"
              busy={busy}
              onClick={() => act(() => read(), 'All marked as read')}
            >
              Mark all as read
            </Button>
          )
        }
      />
      {query.isPending ? (
        <Loading label="Loading notifications" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : query.data.items.length === 0 ? (
        <EmptyState
          title="You are up to date"
          text={`Reminders about bills, budgets and ${isBusiness ? 'invoices' : 'goals'} appear here.`}
        />
      ) : (
        <ul className="panel rows">
          {query.data.items.map((item) => {
            const { text, detail, to, Icon, icon } = describe(item, settings.locale);
            return (
              <li key={item.id}>
                <Link
                  to={to}
                  onClick={() => {
                    // Marking as read must not hold up opening the page.
                    if (!item.read)
                      read([item.id]).then(
                        () => query.refetch(),
                        () => {},
                      );
                  }}
                  className="flex min-h-18 items-center gap-3 py-3.5 active:opacity-60"
                >
                  <span
                    aria-hidden
                    className="grid size-10 shrink-0 place-items-center rounded-full bg-sunken"
                  >
                    <Icon size={18} strokeWidth={1.75} className={icon} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cx('block break-words', !item.read && 'font-semibold')}>
                      {text}
                    </span>
                    <span className="block text-[0.8125rem] text-muted">{detail}</span>
                  </span>
                  {!item.read && (
                    <span className="size-2 shrink-0 rounded-full bg-chart-in">
                      <span className="sr-only">New</span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

import { ArrowRight, CircleCheck } from 'lucide-react';
import { Link } from 'react-router';
import { useAccount } from '../lib/session';
import { countryOptions, currencyOptions } from '../lib/util';

const labelOf = (options: { value: string; label: string }[], value: string) =>
  options.find((option) => option.value === value)?.label ?? value;

export function HomePage() {
  const { user, settings, workspaces } = useAccount();
  const today = new Intl.DateTimeFormat(settings.locale, {
    dateStyle: 'full',
    timeZone: settings.timezone,
  }).format(new Date());
  return (
    <>
      <title>Home · Finora</title>
      <p className="text-muted">{today}</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight break-words">
        Hello, {user.displayName}
      </h1>
      {workspaces.map((workspace) => {
        const rows = [
          {
            label: 'Main currency',
            value: labelOf(currencyOptions, workspace.baseCurrency),
            to: '/settings/workspace',
          },
          {
            label: 'Country',
            value: workspace.country && labelOf(countryOptions, workspace.country),
            to: '/settings/workspace',
          },
          {
            label: 'Time zone',
            value: settings.timezone.replaceAll('_', ' '),
            to: '/settings/preferences',
          },
        ];
        return (
          <section key={workspace.id} className="mt-10 max-w-3xl">
            <h2 className="text-xl font-semibold">{workspace.name} workspace</h2>
            <p className="mt-1 text-muted">
              Check these before you add records: totals and dates depend on them.
            </p>
            <ul className="mt-5 divide-y divide-line border-y border-line">
              {rows.map((row) => (
                <li key={row.label}>
                  <Link
                    to={row.to}
                    className="group flex min-h-16 items-center gap-4 py-3 hover:bg-sunken"
                  >
                    {row.value ? (
                      <CircleCheck size={22} aria-hidden className="shrink-0 text-positive" />
                    ) : (
                      <span
                        aria-hidden
                        className="mx-px size-5 shrink-0 rounded-full border-2 border-control"
                      />
                    )}
                    <span className="min-w-0 flex-1 sm:flex sm:items-center">
                      <span className="block font-medium sm:w-44">{row.label}</span>
                      <span className="block break-words text-muted">{row.value ?? 'Not set'}</span>
                    </span>
                    <span className="font-semibold text-accent">
                      {row.value ? 'Change' : 'Set'}
                    </span>
                    <ArrowRight size={18} aria-hidden className="mr-2 text-accent" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

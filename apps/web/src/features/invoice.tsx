import { isZero, todayIn } from '@finora/finance';
import { payInvoiceSchema, type Account, type Invoice } from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import {
  Button,
  buttonClass,
  ConfirmDialog,
  Drawer,
  LoadError,
  Loading,
  Notice,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, showServerErrors, useAct } from '../lib/forms';
import { printPage } from '../lib/native';
import {
  amountExample,
  formatDate,
  formatMoney,
  formatNumber,
  formatPrice,
  parseAmount,
  toInput,
} from '../lib/money';
import { invoiceQuery, useWorkspace } from '../lib/records';
import { StateBadge, words } from './invoices';
import { AccountFields, accountPart, History, WithLists } from './wealth-parts';

function PaymentFields({
  invoice,
  accounts,
  close,
}: {
  invoice: Invoice;
  accounts: Account[];
  close: () => void;
}) {
  const { settings, base } = useWorkspace();
  const { locale } = settings;
  const { currency } = invoice;
  const { act, busy } = useAct(close);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const schema = z
    .object({
      date: z.string(),
      amount: z.string(),
      accountId: z.string(),
      accountAmount: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...accountPart(v, accounts, currency, locale),
      amount: parseAmount(v.amount, locale) ?? '',
    }))
    .pipe(checkedBy(payInvoiceSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      date: todayIn(settings.timezone),
      amount: toInput(invoice.open, locale),
      accountId: accounts.length === 1 ? accounts[0]!.id : '',
      accountAmount: '',
    },
  });
  const { errors } = form.formState;
  const accountId = useWatch({ control: form.control, name: 'accountId' });
  const sale = invoice.direction === 'sale';
  return (
    <form
      onSubmit={form.handleSubmit((body) =>
        act(
          () =>
            api(`${base}/invoices/${invoice.id}/payments`, {
              method: 'POST',
              body,
              idempotencyKey,
            }),
          'Payment recorded',
          (error) => showServerErrors(form, error),
        ),
      )}
      noValidate
      className="space-y-5"
    >
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <p className="text-muted">{formatMoney(invoice.open, currency, locale)} left to pay</p>
      <TextField label="Date" type="date" error={errors.date?.message} {...form.register('date')} />
      <TextField
        label={`Amount (${currency})`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(currency, locale)}
        error={errors.amount?.message}
        {...form.register('amount')}
      />
      <AccountFields
        accounts={accounts}
        accountId={accountId}
        currency={currency}
        label={words[invoice.direction].paid}
        none="No account in Finora"
        amountLabel={sale ? 'Amount that arrived' : 'Amount that left the account'}
        account={form.register('accountId')}
        amount={form.register('accountAmount')}
        errors={errors}
      />
      {!accountId && (
        <p className="text-sm text-muted">
          Without an account, this is not counted as {sale ? 'income' : 'an expense'}.
        </p>
      )}
      <Button type="submit" busy={busy}>
        Record payment
      </Button>
    </form>
  );
}

function Party({ title, party }: { title: string; party: Invoice['customer'] }) {
  return (
    <div className="min-w-0 break-words">
      <h2 className="text-sm text-muted">{title}</h2>
      <p className="font-semibold">{party.name}</p>
      {party.address && <p className="whitespace-pre-line">{party.address}</p>}
      {party.taxId && <p>Tax number: {party.taxId}</p>}
      {party.email && <p>{party.email}</p>}
      {party.phone && <p>{party.phone}</p>}
    </div>
  );
}

/** The invoice itself, on screen and on paper. */
function Paper({ invoice }: { invoice: Invoice }) {
  const { settings } = useWorkspace();
  const { locale } = settings;
  const money = (amount: string) => formatMoney(amount, invoice.currency, locale);
  const { seller } = invoice;
  return (
    <article className="rounded-xl border border-line bg-surface p-5 sm:p-8 print:border-0 print:p-0">
      <div className="grid gap-6 sm:grid-cols-2 print:grid-cols-2">
        <Party title="From" party={seller} />
        <Party title="To" party={invoice.customer} />
      </div>
      <dl className="mt-6 flex flex-wrap gap-x-12 gap-y-3">
        {[
          ['Invoice number', invoice.number ?? 'Not issued yet'],
          ['Invoice date', formatDate(invoice.issueDate, locale)],
          ['Due date', formatDate(invoice.dueDate, locale)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <table className="mt-8 w-full text-left">
        <caption className="sr-only">Lines</caption>
        <thead className="border-b border-line text-sm text-muted">
          <tr>
            <th className="py-2 pr-3 font-medium">Description</th>
            <th className="hidden px-3 text-right font-medium sm:table-cell print:table-cell">
              Quantity
            </th>
            <th className="hidden px-3 text-right font-medium sm:table-cell print:table-cell">
              Price
            </th>
            <th className="hidden px-3 text-right font-medium sm:table-cell print:table-cell">
              Tax
            </th>
            <th className="pl-3 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {invoice.lines.map((line, i) => {
            const quantity = formatNumber(line.quantity, locale);
            const price = formatPrice(line.unitPrice, invoice.currency, locale);
            const rate = `${formatNumber(line.taxRate, locale)}%`;
            return (
              <tr key={i} className="break-inside-avoid align-top tabular-nums">
                <td className="py-3 pr-3 [overflow-wrap:anywhere]">
                  {line.description}
                  <span className="block text-sm text-muted sm:hidden print:hidden">
                    {quantity} × {price}, {rate} tax
                  </span>
                </td>
                <td className="hidden p-3 text-right sm:table-cell print:table-cell">{quantity}</td>
                <td className="hidden p-3 text-right sm:table-cell print:table-cell">{price}</td>
                <td className="hidden p-3 text-right sm:table-cell print:table-cell">{rate}</td>
                <td className="py-3 pl-3 text-right whitespace-nowrap">{money(line.net)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className="ml-auto grid max-w-sm break-inside-avoid grid-cols-[1fr_auto] gap-x-6 gap-y-1 border-t border-line pt-4 tabular-nums">
        <dt className="text-muted">Before tax</dt>
        <dd className="text-right">{money(invoice.net)}</dd>
        {invoice.taxes.map((tax) => (
          <div key={tax.rate} className="contents">
            <dt className="text-muted">
              Tax {formatNumber(tax.rate, locale)}% on {money(tax.base)}
            </dt>
            <dd className="text-right">{money(tax.amount)}</dd>
          </div>
        ))}
        <dt className="text-lg font-semibold">Total</dt>
        <dd className="text-right text-lg font-semibold">{money(invoice.total)}</dd>
        {!isZero(invoice.paid) && (
          <>
            <dt className="text-muted">Paid</dt>
            <dd className="text-right">{money(invoice.paid)}</dd>
            <dt className="font-semibold">Left to pay</dt>
            <dd className="text-right font-semibold">{money(invoice.open)}</dd>
          </>
        )}
      </dl>
      {[
        ['Notes', invoice.notes],
        ['How to pay', seller.paymentDetails],
      ].map(
        ([title, text]) =>
          text && (
            <div key={title} className="mt-6 break-inside-avoid">
              <h2 className="text-sm text-muted">{title}</h2>
              <p className="break-words whitespace-pre-line">{text}</p>
            </div>
          ),
      )}
      {seller.footer && (
        <p className="mt-8 border-t border-line pt-4 text-sm break-words whitespace-pre-line text-muted">
          {seller.footer}
        </p>
      )}
    </article>
  );
}

function Actions({ invoice }: { invoice: Invoice }) {
  const { base, canWrite } = useWorkspace();
  const navigate = useNavigate();
  const { act, busy } = useAct();
  const path = `${base}/invoices/${invoice.id}`;
  const body = { version: invoice.version };
  const { state, direction, payments } = invoice;
  const word = words[direction];
  const draft = state === 'draft';
  const open = state === 'unpaid' || state === 'overdue';
  const changeable = draft || (direction === 'purchase' && payments.length === 0);
  return (
    <div className="mb-6 flex flex-wrap gap-3 print:hidden">
      {canWrite && draft && (
        <ConfirmDialog
          trigger={<Button busy={busy}>Issue invoice</Button>}
          title="Issue this invoice?"
          description="It gets its number and can no longer be changed. To correct it later, you void it and make a new one."
          action="Issue invoice"
          onConfirm={() =>
            act(() => api(`${path}/issue`, { method: 'POST', body }), 'Invoice issued')
          }
        />
      )}
      {canWrite && open && (
        <Drawer title="Record payment" trigger={<Button>Record payment</Button>}>
          {(close) => (
            <WithLists>
              {({ accounts }) => (
                <PaymentFields invoice={invoice} accounts={accounts} close={close} />
              )}
            </WithLists>
          )}
        </Drawer>
      )}
      {direction === 'sale' && !draft && (
        <Button variant="secondary" onClick={printPage}>
          <Printer size={20} aria-hidden /> Print or save as PDF
        </Button>
      )}
      {canWrite && changeable && (
        <>
          <Link to={`${word.path}/${invoice.id}/edit`} className={buttonClass('secondary')}>
            Edit
          </Link>
          <ConfirmDialog
            trigger={
              <Button variant="secondary" busy={busy}>
                Delete
              </Button>
            }
            title={`Delete this ${draft ? 'draft' : word.one}?`}
            description="It is removed from your lists and totals."
            action="Delete"
            onConfirm={() =>
              act(async () => {
                await api(`${path}?version=${invoice.version}`, { method: 'DELETE' });
                navigate(word.path);
              }, 'Deleted')
            }
          />
        </>
      )}
      {canWrite && direction === 'sale' && open && payments.length === 0 && (
        <ConfirmDialog
          trigger={
            <Button variant="secondary" busy={busy}>
              Void
            </Button>
          }
          title="Void this invoice?"
          description="It keeps its number, but nobody owes it any more. You cannot undo this."
          action="Void invoice"
          onConfirm={() =>
            act(() => api(`${path}/void`, { method: 'POST', body }), 'Invoice is void')
          }
        />
      )}
    </div>
  );
}

export function InvoicePage() {
  const { id = '' } = useParams();
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const query = useQuery(invoiceQuery(workspace.id, id));
  const payments = useQuery({
    ...invoiceQuery(workspace.id, id),
    select: (loaded) => loaded.payments,
  });
  if (query.isPending) return <Loading label="Loading invoice" />;
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  const invoice = query.data;
  const word = words[invoice.direction];
  const title =
    invoice.direction === 'sale'
      ? `Invoice ${invoice.number ?? 'draft'}`
      : `Purchase ${invoice.number ?? `from ${invoice.contactName}`}`;
  return (
    <div className="max-w-4xl">
      <title>{`${title} · Finora`}</title>
      <Link
        to={word.path}
        className="mb-3 inline-flex min-h-11 items-center gap-2 font-semibold text-accent print:hidden"
      >
        <ArrowLeft size={18} aria-hidden /> {word.title}
      </Link>
      <div className="mb-5 flex flex-wrap items-center gap-4">
        <h1 className="text-3xl font-semibold tracking-tight break-words">{title}</h1>
        <span className={invoice.state === 'void' ? undefined : 'print:hidden'}>
          <StateBadge state={invoice.state} />
        </span>
      </div>
      <Actions invoice={invoice} />
      <Paper invoice={invoice} />
      {invoice.payments.length > 0 && (
        <div className="print:hidden">
          <History
            title="Payments"
            query={payments}
            path={`${base}/invoices/${invoice.id}/payments`}
            empty=""
            describe={(p) => ({
              title: formatMoney(p.amount, invoice.currency, locale),
              detail: `${formatDate(p.date, locale)} · ${p.accountName ?? 'No account in Finora'}`,
            })}
            note="Its entry in your account is removed too."
          />
        </div>
      )}
    </div>
  );
}

import { addDays, invoiceTotals, todayIn } from '@finora/finance';
import {
  createInvoiceSchema,
  type Category,
  type Contact,
  type Invoice,
  type InvoiceDirection,
} from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import {
  Button,
  buttonClass,
  EmptyState,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  TextAreaField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, orNull, showServerErrors, useAct } from '../lib/forms';
import { amountExample, formatMoney, parseAmount, toInput } from '../lib/money';
import {
  businessQuery,
  categoriesQuery,
  contactsQuery,
  invoiceQuery,
  useWorkspace,
} from '../lib/records';
import { currencyOptions } from '../lib/util';
import { AddContact } from './contacts';
import { words } from './invoices';
import { CategoryField } from './wealth-parts';

const emptyLine = (taxRate = '0') => ({ description: '', quantity: '1', unitPrice: '', taxRate });

function Fields({
  direction,
  invoice,
  contacts,
  categories,
  paymentDays,
}: {
  direction: InvoiceDirection;
  invoice?: Invoice;
  contacts: Contact[];
  categories: Category[];
  paymentDays: number;
}) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const word = words[direction];
  const navigate = useNavigate();
  const client = useQueryClient();
  const { act, busy } = useAct();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [today] = useState(() => todayIn(settings.timezone));
  const read = (text: string) => parseAmount(text, locale) ?? '';
  const schema = z
    .object({
      contactId: z.string(),
      currency: z.string(),
      issueDate: z.string(),
      dueDate: z.string(),
      number: z.string(),
      categoryId: z.string(),
      notes: z.string(),
      lines: z.array(
        z.object({
          description: z.string(),
          quantity: z.string(),
          unitPrice: z.string(),
          taxRate: z.string(),
        }),
      ),
    })
    .transform((v) => ({
      ...v,
      direction,
      number: orNull(v.number),
      categoryId: orNull(v.categoryId),
      notes: orNull(v.notes),
      lines: v.lines.map((line) => ({
        description: line.description,
        quantity: read(line.quantity),
        unitPrice: read(line.unitPrice),
        taxRate: read(line.taxRate),
      })),
    }))
    .pipe(checkedBy(createInvoiceSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      contactId: invoice?.contactId ?? '',
      currency: invoice?.currency ?? workspace.baseCurrency,
      issueDate: invoice?.issueDate ?? today,
      dueDate: invoice?.dueDate ?? addDays(today, paymentDays),
      number: invoice?.number ?? '',
      categoryId: invoice?.categoryId ?? '',
      notes: invoice?.notes ?? '',
      lines: invoice
        ? invoice.lines.map(({ description, quantity, unitPrice, taxRate }) => ({
            description,
            quantity: toInput(quantity, locale),
            unitPrice: toInput(unitPrice, locale),
            taxRate: toInput(taxRate, locale),
          }))
        : [emptyLine()],
    },
  });
  const { errors } = form.formState;
  const rows = useFieldArray({ control: form.control, name: 'lines' });
  const [currency, lines] = useWatch({ control: form.control, name: ['currency', 'lines'] });
  const money = (amount: string) => formatMoney(amount, currency, locale);
  // Lines that are still being typed count as nothing.
  const readable = lines.map((line) => {
    const parts = {
      quantity: read(line.quantity),
      unitPrice: read(line.unitPrice),
      taxRate: read(line.taxRate),
    };
    return parts.quantity && parts.unitPrice && parts.taxRate
      ? parts
      : { quantity: '0', unitPrice: '0', taxRate: '0' };
  });
  const totals = invoiceTotals(readable, currency);
  const linesError = errors.lines?.message ?? errors.lines?.root?.message;

  const submit = form.handleSubmit((body) => {
    return act(
      async () => {
        const saved = invoice
          ? await api<Invoice>(`${base}/invoices/${invoice.id}`, {
              method: 'PUT',
              body: { ...body, version: invoice.version },
            })
          : await api<Invoice>(`${base}/invoices`, { method: 'POST', body, idempotencyKey });
        // The next page must start from what was just saved, not from an older copy.
        client.setQueryData(invoiceQuery(workspace.id, saved.id).queryKey, saved);
        navigate(`${word.path}/${saved.id}`);
      },
      invoice ? 'Changes saved' : direction === 'sale' ? 'Draft saved' : 'Purchase added',
      (error) => showServerErrors(form, error),
    );
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-8">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField
          label={word.contact}
          placeholder={`Choose a ${word.role}`}
          options={contacts.map((c) => ({ value: c.id, label: c.name }))}
          error={errors.contactId?.message}
          {...form.register('contactId')}
        />
        <SelectField
          label="Currency"
          options={currencyOptions}
          error={errors.currency?.message}
          {...form.register('currency')}
        />
        <TextField
          label="Invoice date"
          type="date"
          error={errors.issueDate?.message}
          {...form.register('issueDate')}
        />
        <TextField
          label="Due date"
          type="date"
          error={errors.dueDate?.message}
          {...form.register('dueDate')}
        />
        {direction === 'purchase' && (
          <TextField
            label="Invoice number (optional)"
            autoComplete="off"
            hint="As printed by the supplier. Finora warns you if you add it twice."
            error={errors.number?.message}
            {...form.register('number')}
          />
        )}
        <CategoryField
          categories={categories}
          kind={direction === 'sale' ? 'income' : 'expense'}
          field={form.register('categoryId')}
          error={errors.categoryId?.message}
        />
      </div>

      <fieldset>
        <legend className="text-xl font-semibold">Lines</legend>
        <p className="mt-1 text-muted">
          Prices are before tax. For a discount, use a price below zero.
        </p>
        {linesError && (
          <p role="alert" className="mt-2 font-medium text-danger">
            {linesError}
          </p>
        )}
        <ol className="mt-4 divide-y divide-line border-y border-line">
          {rows.fields.map((row, i) => {
            const wrong = errors.lines?.[i];
            return (
              <li
                key={row.id}
                aria-label={`Line ${i + 1}`}
                className="grid grid-cols-3 gap-3 py-4 md:grid-cols-[minmax(0,1fr)_6rem_9rem_6rem_2.75rem]"
              >
                <div className="col-span-3 md:col-span-1">
                  <TextField
                    label="Description"
                    autoComplete="off"
                    maxLength={200}
                    error={wrong?.description?.message}
                    {...form.register(`lines.${i}.description`)}
                  />
                </div>
                <TextField
                  label="Quantity"
                  inputMode="decimal"
                  autoComplete="off"
                  error={wrong?.quantity?.message}
                  {...form.register(`lines.${i}.quantity`)}
                />
                <TextField
                  label="Price"
                  inputMode="text"
                  autoComplete="off"
                  placeholder={amountExample(currency, locale)}
                  error={wrong?.unitPrice?.message}
                  {...form.register(`lines.${i}.unitPrice`)}
                />
                <TextField
                  label="Tax %"
                  inputMode="decimal"
                  autoComplete="off"
                  error={wrong?.taxRate?.message}
                  {...form.register(`lines.${i}.taxRate`)}
                />
                <button
                  type="button"
                  aria-label={`Remove line ${i + 1}`}
                  disabled={rows.fields.length === 1}
                  onClick={() => rows.remove(i)}
                  className="order-last col-start-3 grid size-11 place-items-center self-start justify-self-end rounded-lg text-muted hover:bg-sunken hover:text-ink disabled:opacity-40 md:order-none md:col-start-auto md:mt-7.5"
                >
                  <Trash2 size={18} aria-hidden />
                </button>
                <p className="col-span-2 self-center text-muted tabular-nums md:col-span-5">
                  Before tax: {money(totals.nets[i] ?? '0')}
                </p>
              </li>
            );
          })}
        </ol>
        <Button
          variant="secondary"
          className="mt-4"
          disabled={rows.fields.length >= 100}
          onClick={() => rows.append(emptyLine(lines.at(-1)?.taxRate))}
        >
          <Plus size={20} aria-hidden /> Add line
        </Button>
        <dl
          aria-live="polite"
          className="mt-6 ml-auto grid max-w-xs grid-cols-2 gap-y-1 tabular-nums"
        >
          <dt className="text-muted">Before tax</dt>
          <dd className="text-right">{money(totals.net)}</dd>
          <dt className="text-muted">Tax</dt>
          <dd className="text-right">{money(totals.tax)}</dd>
          <dt className="text-lg font-semibold">Total</dt>
          <dd className="text-right text-lg font-semibold">{money(totals.total)}</dd>
        </dl>
      </fieldset>

      <TextAreaField
        label="Notes (optional)"
        hint={direction === 'sale' ? 'Your customer sees these on the invoice.' : undefined}
        error={errors.notes?.message}
        {...form.register('notes')}
      />
      <div className="flex flex-wrap gap-3 border-t border-line pt-5">
        <Button type="submit" busy={busy}>
          {invoice ? 'Save changes' : direction === 'sale' ? 'Save draft' : 'Add purchase'}
        </Button>
        <Link
          to={invoice ? `${word.path}/${invoice.id}` : word.path}
          className={buttonClass('secondary')}
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}

/** Loads the lists first: a select cannot show a saved value before its options are there. */
function Editor({ direction, invoice }: { direction: InvoiceDirection; invoice?: Invoice }) {
  const { workspace, canWrite } = useWorkspace();
  const word = words[direction];
  const contacts = useQuery(contactsQuery(workspace.id));
  const categories = useQuery(categoriesQuery(workspace.id));
  const profile = useQuery(businessQuery(workspace.id));
  if (!canWrite) return <Navigate to={word.path} replace />;
  const failed = [contacts, categories, profile].find((query) => query.isError && !query.data);
  const usable = contacts.data?.filter(
    (c) =>
      c.id === invoice?.contactId ||
      (!c.archived && (direction === 'sale' ? c.isCustomer : c.isSupplier)),
  );
  const add = (variant?: 'secondary') => (
    <AddContact role={word.role} label={`Add ${word.role}`} variant={variant} />
  );
  return (
    <div className="max-w-4xl">
      <PageHeader
        title={invoice ? `Edit ${word.one}` : word.add}
        action={Boolean(usable?.length) && add('secondary')}
      />
      {failed ? (
        <LoadError error={failed.error!} retry={failed.refetch} />
      ) : !usable || !categories.data || !profile.data ? (
        <Loading />
      ) : usable.length === 0 ? (
        <EmptyState
          title={`Add a ${word.role} first`}
          text="Every invoice needs one. You can use the same contact again later."
          action={add()}
        />
      ) : (
        <Fields
          direction={direction}
          invoice={invoice}
          contacts={usable}
          categories={categories.data.filter((c) => !c.archived || c.id === invoice?.categoryId)}
          paymentDays={profile.data.paymentDays}
        />
      )}
    </div>
  );
}

export const NewInvoicePage = ({ direction }: { direction: InvoiceDirection }) => (
  <Editor direction={direction} />
);

export function EditInvoicePage() {
  const { id = '' } = useParams();
  const { workspace } = useWorkspace();
  const query = useQuery(invoiceQuery(workspace.id, id));
  if (query.isPending) return <Loading />;
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  const invoice = query.data;
  // Issued and paid invoices do not change.
  const fixed =
    invoice.payments.length > 0 || (invoice.direction === 'sale' && invoice.state !== 'draft');
  if (fixed) return <Navigate to={`${words[invoice.direction].path}/${id}`} replace />;
  return <Editor direction={invoice.direction} invoice={invoice} />;
}

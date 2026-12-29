import { createContactSchema, type Contact } from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router';
import { z } from 'zod';
import {
  Button,
  ConfirmDialog,
  Drawer,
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
import { contactsQuery, useWorkspace } from '../lib/records';

const contactForm = z
  .object({
    name: z.string(),
    isCustomer: z.boolean(),
    isSupplier: z.boolean(),
    address: z.string(),
    taxId: z.string(),
    email: z.string(),
    phone: z.string(),
    notes: z.string(),
  })
  .transform((v) => ({
    ...v,
    address: orNull(v.address),
    taxId: orNull(v.taxId),
    email: orNull(v.email),
    phone: orNull(v.phone),
    notes: orNull(v.notes),
  }))
  .pipe(checkedBy(createContactSchema));

function ContactFields({
  contact,
  role = 'customer',
  close,
}: {
  contact?: Contact;
  role?: 'customer' | 'supplier';
  close: () => void;
}) {
  const { base } = useWorkspace();
  const { act, busy } = useAct(close);
  const form = useForm<z.input<typeof contactForm>, unknown, z.output<typeof contactForm>>({
    resolver: zodResolver(contactForm),
    defaultValues: {
      name: contact?.name ?? '',
      isCustomer: contact?.isCustomer ?? role === 'customer',
      isSupplier: contact?.isSupplier ?? role === 'supplier',
      address: contact?.address ?? '',
      taxId: contact?.taxId ?? '',
      email: contact?.email ?? '',
      phone: contact?.phone ?? '',
      notes: contact?.notes ?? '',
    },
  });
  const { errors } = form.formState;
  const fail = (error: unknown) => showServerErrors(form, error);
  const put = (body: z.output<typeof contactForm>, archived: boolean) =>
    api(`${base}/contacts/${contact!.id}`, {
      method: 'PUT',
      body: { ...body, archived, version: contact!.version },
    });
  const submit = form.handleSubmit((body) =>
    act(
      () =>
        contact ? put(body, contact.archived) : api(`${base}/contacts`, { method: 'POST', body }),
      contact ? 'Changes saved' : 'Contact added',
      fail,
    ),
  );
  const archive = form.handleSubmit((body) =>
    act(
      () => put(body, !contact!.archived),
      contact!.archived ? 'Contact restored' : 'Contact archived',
      fail,
    ),
  );
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Name"
        autoComplete="off"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <fieldset>
        <legend className="mb-1 font-medium">This is a</legend>
        <div className="flex gap-8">
          {(['isCustomer', 'isSupplier'] as const).map((key) => (
            <label key={key} className="flex min-h-11 items-center gap-3">
              <input type="checkbox" className="size-5 accent-accent" {...form.register(key)} />
              {key === 'isCustomer' ? 'Customer' : 'Supplier'}
            </label>
          ))}
        </div>
        {errors.isCustomer && (
          <p role="alert" className="text-sm font-medium text-danger">
            {errors.isCustomer.message}
          </p>
        )}
      </fieldset>
      <TextAreaField
        label="Address (optional)"
        error={errors.address?.message}
        {...form.register('address')}
      />
      <TextField
        label="Tax number (optional)"
        autoComplete="off"
        error={errors.taxId?.message}
        {...form.register('taxId')}
      />
      <TextField
        label="Email (optional)"
        type="email"
        autoComplete="off"
        error={errors.email?.message}
        {...form.register('email')}
      />
      <TextField
        label="Phone (optional)"
        type="tel"
        autoComplete="off"
        error={errors.phone?.message}
        {...form.register('phone')}
      />
      <TextAreaField
        label="Notes (optional)"
        hint="Only for you. Not on invoices."
        error={errors.notes?.message}
        {...form.register('notes')}
      />
      <div className="flex flex-wrap gap-3 border-t border-line pt-5">
        <Button type="submit" busy={busy}>
          {contact ? 'Save changes' : 'Add contact'}
        </Button>
        {contact && (
          <Button variant="secondary" busy={busy} onClick={() => archive()}>
            {contact.archived ? 'Restore' : 'Archive'}
          </Button>
        )}
        {contact && contact.invoiceCount === 0 && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" busy={busy}>
                Delete
              </Button>
            }
            title={`Delete ${contact.name}?`}
            description="This contact has no invoices, so nothing else changes."
            action="Delete"
            onConfirm={() =>
              act(
                () =>
                  api(`${base}/contacts/${contact.id}?version=${contact.version}`, {
                    method: 'DELETE',
                  }),
                'Contact deleted',
                fail,
              )
            }
          />
        )}
      </div>
    </form>
  );
}

export function AddContact({
  role,
  label = 'Add contact',
  variant,
}: {
  role?: 'customer' | 'supplier';
  label?: string;
  variant?: 'primary' | 'secondary';
}) {
  return (
    <Drawer
      title={label}
      trigger={
        <Button variant={variant}>
          <Plus size={20} aria-hidden /> {label}
        </Button>
      }
    >
      {(close) => <ContactFields role={role} close={close} />}
    </Drawer>
  );
}

const views = {
  all: { label: 'All', test: (c: Contact) => !c.archived },
  customers: { label: 'Customers', test: (c: Contact) => !c.archived && c.isCustomer },
  suppliers: { label: 'Suppliers', test: (c: Contact) => !c.archived && c.isSupplier },
  archived: { label: 'Archived', test: (c: Contact) => c.archived },
};

export function ContactsPage() {
  const { workspace, canWrite } = useWorkspace();
  const query = useQuery(contactsQuery(workspace.id));
  const [view, setView] = useState<keyof typeof views>('all');
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLowerCase();
  const shown = (query.data ?? [])
    .filter(views[view].test)
    .filter((c) => [c.name, c.email, c.taxId].some((v) => v?.toLowerCase().includes(wanted)));
  const invoicesOf = (c: Contact) =>
    [
      c.isCustomer && { to: `/invoices?contactId=${c.id}`, label: 'Invoices' },
      c.isSupplier && { to: `/purchases?contactId=${c.id}`, label: 'Purchases' },
    ].filter((link) => link !== false);
  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Contacts"
        action={canWrite && Boolean(query.data?.length) && <AddContact />}
      />
      {query.isPending ? (
        <Loading label="Loading contacts" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : query.data.length === 0 ? (
        <EmptyState
          title="Add your customers and suppliers"
          text="Their details are filled in on every invoice."
          action={canWrite && <AddContact />}
        />
      ) : (
        <>
          <div className="mb-6 grid max-w-xl gap-3 sm:grid-cols-2">
            <TextField
              label="Search"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <SelectField
              label="Show"
              value={view}
              options={Object.entries(views).map(([value, { label }]) => ({ value, label }))}
              onChange={(event) => setView(event.target.value as keyof typeof views)}
            />
          </div>
          {shown.length === 0 ? (
            <p role="status" className="text-muted">
              Nobody matches.
            </p>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {shown.map((contact) => (
                <li
                  key={contact.id}
                  className="flex min-h-16 flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3"
                >
                  <div className="min-w-0">
                    {canWrite ? (
                      <Drawer
                        title="Edit contact"
                        trigger={
                          <button
                            type="button"
                            className="max-w-full text-left font-semibold break-words underline-offset-4 hover:underline"
                          >
                            {contact.name}
                          </button>
                        }
                      >
                        {(close) => <ContactFields contact={contact} close={close} />}
                      </Drawer>
                    ) : (
                      <p className="font-semibold break-words">{contact.name}</p>
                    )}
                    <p className="text-sm break-words text-muted">
                      {[
                        contact.isCustomer && 'Customer',
                        contact.isSupplier && 'Supplier',
                        contact.email,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <p className="flex gap-5">
                    {invoicesOf(contact).map(({ to, label }) => (
                      <Link
                        key={to}
                        to={to}
                        aria-label={`${label} of ${contact.name}`}
                        className="inline-flex min-h-11 items-center font-semibold text-accent underline underline-offset-4"
                      >
                        {label}
                      </Link>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

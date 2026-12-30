import {
  categoryRuleInputSchema,
  MAX_RULE_MATCHES,
  type Category,
  type CategoryRule,
  type RuleMatch,
} from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  Button,
  ConfirmDialog,
  Drawer,
  LoadError,
  Loading,
  Notice,
  Section,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors, useAct } from '../lib/forms';
import { formatDate, formatMoney } from '../lib/money';
import {
  categoriesQuery,
  categoryRulesQuery,
  ruleMatchesQuery,
  ruleSuggestionsQuery,
  useRefreshRecords,
  useWorkspace,
} from '../lib/records';

const iconButton =
  'grid size-11 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink';

function RuleForm(props: { rule?: CategoryRule; close?: () => void }) {
  const { workspace } = useWorkspace();
  const query = useQuery(categoriesQuery(workspace.id));
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  if (!query.data) return <Loading />;
  return <LoadedRuleForm {...props} categories={query.data} />;
}

function LoadedRuleForm({
  rule,
  close,
  categories,
}: {
  rule?: CategoryRule;
  close?: () => void;
  categories: Category[];
}) {
  const { base } = useWorkspace();
  const form = useForm({
    resolver: zodResolver(categoryRuleInputSchema),
    defaultValues: {
      match: rule?.match ?? '',
      categoryId: rule && !rule.categoryArchived ? rule.categoryId : '',
    },
  });
  const { act, busy } = useAct(() => {
    if (!close) form.reset({ match: '', categoryId: '' });
    close?.();
  });
  const { errors } = form.formState;
  const submit = form.handleSubmit((body) =>
    act(
      () =>
        rule
          ? api(`${base}/category-rules/${rule.id}`, { method: 'PUT', body })
          : api(`${base}/category-rules`, { method: 'POST', body }),
      rule ? 'Changes saved' : 'Rule added',
      (error) => showServerErrors(form, error),
    ),
  );
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="When the description contains"
        autoComplete="off"
        maxLength={80}
        hint="Capitals and accents make no difference."
        error={errors.match?.message}
        {...form.register('match')}
      />
      <SelectField
        label="Use the category"
        placeholder="Choose a category"
        options={categories
          .filter((c) => !c.archived)
          .map((c) => ({
            value: c.id,
            label: c.kind === 'income' ? `${c.name} (income)` : c.name,
          }))}
        error={errors.categoryId?.message}
        {...form.register('categoryId')}
      />
      <Button type="submit" busy={busy}>
        {rule ? 'Save changes' : 'Add rule'}
      </Button>
    </form>
  );
}

function Suggestions() {
  const { workspace, base } = useWorkspace();
  const { data } = useQuery(ruleSuggestionsQuery(workspace.id));
  const { act, busy } = useAct();
  if (!data?.length) return null;
  return (
    <Section title="Suggestions" description="Descriptions you always give the same category.">
      <ul className="divide-y divide-line">
        {data.map(({ match, kind, categoryId, categoryName, uses }) => (
          <li key={kind + match} className="flex min-h-14 items-center gap-3 py-2">
            <span className="min-w-0 flex-1 break-words">
              “{match}” → {categoryName}
              <span className="block text-sm text-muted">Used {uses} times</span>
            </span>
            <Button
              variant="secondary"
              disabled={busy}
              aria-label={`Add rule for ${match}`}
              onClick={() =>
                act(
                  () =>
                    api(`${base}/category-rules`, { method: 'POST', body: { match, categoryId } }),
                  'Rule added',
                )
              }
            >
              Add
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Matches({ items }: { items: RuleMatch[] }) {
  const { settings, base } = useWorkspace();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const refresh = useRefreshRecords();
  const { act, busy } = useAct();
  const chosen = items.filter((item) => !skipped.has(item.id));
  const apply = () =>
    act(async () => {
      const { changed } = await api<{ changed: number }>(`${base}/category-rules/apply`, {
        method: 'POST',
        body: { entries: chosen.map(({ id, categoryId }) => ({ id, categoryId })) },
      });
      if (changed === chosen.length) return;
      await refresh();
      throw new Error(
        `${changed} of ${chosen.length} entries changed. The others were edited meanwhile.`,
      );
    }, 'Categories set');
  return (
    <>
      <ul className="divide-y divide-line">
        {items.map((item) => (
          <li key={item.id}>
            <label className="flex min-h-14 cursor-pointer items-center gap-3 py-2">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-accent"
                checked={!skipped.has(item.id)}
                onChange={() => {
                  const next = new Set(skipped);
                  if (!next.delete(item.id)) next.add(item.id);
                  setSkipped(next);
                }}
              />
              <span className="min-w-0 flex-1">
                <span className="block break-words">
                  {item.description} → {item.categoryName}
                </span>
                <span className="block text-sm text-muted">
                  {formatDate(item.date, settings.locale)} · {item.accountName}
                </span>
              </span>
              <span className="whitespace-nowrap tabular-nums">
                {formatMoney(item.amount, item.currency, settings.locale, true)}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {items.length === MAX_RULE_MATCHES && (
        <p className="mt-3 text-muted">
          These are the newest {MAX_RULE_MATCHES}. More appear once they are done.
        </p>
      )}
      <Button className="mt-4" busy={busy} disabled={chosen.length === 0} onClick={apply}>
        {chosen.length === 1
          ? 'Set category of 1 entry'
          : `Set category of ${chosen.length} entries`}
      </Button>
    </>
  );
}

export function CategoryRulesPage() {
  const { workspace, base, canWrite } = useWorkspace();
  const query = useQuery(categoryRulesQuery(workspace.id));
  const matches = useQuery(ruleMatchesQuery(workspace.id));
  const { act } = useAct();
  return (
    <>
      <title>Category rules · Finora</title>
      {canWrite && (
        <Section
          title="Add a rule"
          description="Rules choose the category while you add a transaction. You can always pick another one."
        >
          <RuleForm />
        </Section>
      )}
      {canWrite && <Suggestions />}
      <Section
        title="Your rules"
        description="If several fit, the one with the longest text is used."
      >
        {query.isPending ? (
          <Loading label="Loading rules" />
        ) : query.isError ? (
          <LoadError error={query.error} retry={query.refetch} />
        ) : query.data.length === 0 ? (
          <p className="text-muted">None yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {query.data.map((rule) => (
              <li key={rule.id} className="flex min-h-14 items-center gap-1 py-1">
                <span className="min-w-0 flex-1 break-words">
                  “{rule.match}” → {rule.categoryName}
                  {rule.categoryArchived && (
                    <span className="block text-sm text-muted">
                      Not used, because the category is archived
                    </span>
                  )}
                </span>
                {canWrite && (
                  <>
                    <Drawer
                      title="Edit rule"
                      trigger={
                        <button
                          type="button"
                          aria-label={`Edit rule ${rule.match}`}
                          className={iconButton}
                        >
                          <Pencil size={18} aria-hidden />
                        </button>
                      }
                    >
                      {(close) => <RuleForm rule={rule} close={close} />}
                    </Drawer>
                    <ConfirmDialog
                      trigger={
                        <button
                          type="button"
                          aria-label={`Delete rule ${rule.match}`}
                          className={iconButton}
                        >
                          <Trash2 size={18} aria-hidden />
                        </button>
                      }
                      title={`Delete the rule for “${rule.match}”?`}
                      description="Transactions keep the category they have."
                      action="Delete"
                      onConfirm={() =>
                        act(
                          () => api(`${base}/category-rules/${rule.id}`, { method: 'DELETE' }),
                          'Rule deleted',
                        )
                      }
                    />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {canWrite && Boolean(query.data?.length) && (
        <Section
          title="Earlier transactions"
          description="Transactions without a category that fit a rule. Nothing changes until you confirm."
        >
          {matches.isPending ? (
            <Loading label="Looking for transactions" />
          ) : matches.isError ? (
            <LoadError error={matches.error} retry={matches.refetch} />
          ) : matches.data.length === 0 ? (
            <p className="text-muted">None to change.</p>
          ) : (
            <Matches items={matches.data} />
          )}
        </Section>
      )}
    </>
  );
}

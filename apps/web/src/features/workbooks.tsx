import { MAX_WORKBOOK_BYTES, type Workbook } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FileUp, Plus, Table2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  Button,
  EmptyState,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  RowIcon,
} from '../components/ui';
import { api } from '../lib/api';
import { useAct } from '../lib/forms';
import { useWorkspace, workbooksQuery } from '../lib/records';
import { csvCells, engineLocale, toBase64 } from '../lib/sheet';

/** Loads the formula engine only when it is needed: it is larger than the rest of the app. */
const engineModule = () =>
  import('../lib/engine').then(async (engine) => {
    await engine.loadEngine();
    return engine;
  });

export function WorkbooksPage() {
  const { workspace, settings, base, canWrite } = useWorkspace();
  const query = useQuery(workbooksQuery(workspace.id));
  const navigate = useNavigate();
  const { act, busy } = useAct();
  const [problem, setProblem] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const locale = engineLocale(settings.locale);
  const when = new Intl.DateTimeFormat(settings.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: settings.timezone,
  });

  const add = async (name: string, content: Uint8Array) => {
    if (content.length > MAX_WORKBOOK_BYTES) throw new Error('This workbook is larger than 5 MB.');
    const saved = await api<Workbook>(`${base}/workbooks`, {
      method: 'POST',
      body: { name: name.trim().slice(0, 80) || 'Workbook', content: toBase64(content) },
      idempotencyKey: crypto.randomUUID(),
    });
    navigate(`/workbooks/${saved.id}`);
  };
  const run = (work: () => Promise<void>, message: string) => {
    setProblem('');
    return act(work, message, (error) => setProblem((error as Error).message));
  };
  const create = () =>
    run(async () => {
      const { newModel } = await engineModule();
      await add('Untitled workbook', newModel(locale, settings.timezone).toXlsx());
    }, 'Workbook added');
  const importFile = (file: File) =>
    run(async () => {
      if (file.size > MAX_WORKBOOK_BYTES) throw new Error('This file is larger than 5 MB.');
      const name = file.name.replace(/\.[^.]+$/, '');
      const engine = await engineModule();
      if (/\.xlsx$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let model;
        try {
          model = engine.openXlsx(bytes, locale, settings.timezone);
        } catch {
          throw new Error('Finora could not read this Excel file. It may be damaged or protected.');
        }
        return add(name, model.toXlsx());
      }
      if (/\.(csv|tsv|txt)$/i.test(file.name)) {
        const cells = csvCells(await file.text(), locale);
        if (cells.length === 0) throw new Error('This file is empty.');
        const model = engine.newModel(locale, settings.timezone);
        engine.pasteRows(model, 0, 1, 1, cells);
        engine.fitColumns(model, 0, cells);
        return add(name, model.toXlsx());
      }
      throw new Error('Choose an Excel file (.xlsx) or a CSV file. Older .xls files do not work.');
    }, 'File imported');

  const actions = canWrite && (
    <div className="flex w-full flex-wrap gap-2.5 *:grow">
      <Button onClick={create} busy={busy}>
        <Plus size={20} aria-hidden /> New workbook
      </Button>
      <Button variant="secondary" busy={busy} onClick={() => picker.current?.click()}>
        <FileUp size={20} aria-hidden /> Import a file
      </Button>
      <input
        ref={picker}
        type="file"
        accept=".xlsx,.csv,.tsv,.txt"
        aria-label="File to import"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // So the same file can be chosen again.
          event.target.value = '';
          if (file) void importFile(file);
        }}
      />
    </div>
  );
  return (
    <div>
      <PageHeader title="Spreadsheets" action={Boolean(query.data?.length) && actions} />
      {problem && (
        <div className="mb-6">
          <Notice kind="error">{problem}</Notice>
        </div>
      )}
      {query.isPending ? (
        <Loading label="Loading workbooks" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : query.data.length === 0 ? (
        <EmptyState
          title="Work with your numbers your way"
          text="Sheets can read your Finora records and follow them. Nothing you do in a sheet changes your records."
          action={actions}
        />
      ) : (
        <>
          <ul className="panel rows">
            {query.data.map((workbook) => (
              <li key={workbook.id}>
                <Link
                  to={`/workbooks/${workbook.id}`}
                  className="flex min-h-18 items-center gap-3 py-3 active:opacity-60"
                >
                  <RowIcon Icon={Table2} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{workbook.name}</span>
                    <span className="block truncate text-[0.8125rem] text-muted">
                      {when.format(new Date(workbook.updatedAt))}
                      {workbook.updatedBy && ` · ${workbook.updatedBy}`}
                    </span>
                  </span>
                  <ChevronRight size={18} aria-hidden className="text-muted" />
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-3 px-1 text-[0.8125rem] text-muted">
            Imported Excel files keep values, formulas and formatting. Charts, images and macros are
            left out.
          </p>
        </>
      )}
    </div>
  );
}

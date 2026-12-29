import { useState } from 'react';
import type { FieldValues, Path, UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import { useToast } from '../components/toast';
import { ApiError } from './api';
import { useRefreshRecords } from './records';

/** Shows API errors beside their fields, and anything else as a message for the whole form. */
export function showServerErrors<T extends FieldValues>(
  form: Pick<UseFormReturn<T>, 'setError' | 'getValues'>,
  error: unknown,
  /** API field names that differ from the form's. */
  aliases: Record<string, string> = {},
) {
  const known = Object.keys(form.getValues());
  const fields =
    error instanceof ApiError
      ? Object.entries(error.fields).map(
          ([name, message]) => [aliases[name] ?? name, message] as const,
        )
      : [];
  const matching = fields.filter(([name]) => known.includes(name));
  matching.forEach(([name, message], index) =>
    form.setError(name as Path<T>, { message }, { shouldFocus: index === 0 }),
  );
  if (matching.length === 0) {
    form.setError('root', {
      message: error instanceof Error ? error.message : 'Something went wrong. Try again.',
    });
  }
}

/** Runs a change, reloads the records, says it worked and closes the form. Errors go to `onError`. */
export function useAct(onDone?: () => void) {
  const refresh = useRefreshRecords();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (
    work: () => Promise<unknown>,
    message: string,
    onError: (error: unknown) => void = (error) => toast((error as Error).message, 'error'),
  ) => {
    setBusy(true);
    try {
      await work();
      await refresh();
      toast(message);
      onDone?.();
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };
  return { act, busy };
}

/** An empty optional field is null. */
export const orNull = (value: string) => value.trim() || null;

/**
 * Lets a form hand its converted text to a request schema. Fields are plain text until this schema
 * has checked them, so what goes in is not typed; what comes out is.
 */
export const checkedBy = <S extends z.ZodType>(schema: S) =>
  schema as unknown as z.ZodType<z.output<S>, never>;

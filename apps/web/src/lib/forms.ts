import type { FieldValues, Path, UseFormReturn } from 'react-hook-form';
import { ApiError } from './api';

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

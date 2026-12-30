interface DatabaseError extends Error {
  code?: string;
  table?: string;
  column?: string;
  constraint?: string;
}

/**
 * What the log says about an error. A failed query carries its values, such as emails, amounts and
 * password hashes, in its message, in `params` and in PostgreSQL's `detail`. None of those are kept.
 */
export function describeError(error: unknown): Record<string, unknown> & {
  type: string;
  message: string;
  stack: string;
} {
  if (!(error instanceof Error)) return { type: typeof error, message: 'Not an error', stack: '' };
  // The first lines of a stack repeat the message.
  const stack = (error.stack ?? '')
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .join('\n');
  const type = error.name;
  if (!('query' in error)) return { type, message: error.message, stack };
  const { code, table, column, constraint } = (error.cause ?? {}) as DatabaseError;
  return {
    type,
    message: 'A database query failed',
    // The text of a query has placeholders where its values go.
    query: String(error.query),
    code,
    table,
    column,
    constraint,
    stack,
  };
}

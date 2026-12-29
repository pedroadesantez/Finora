import type { ApiErrorBody, PageMeta } from '@finora/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

let onUnauthenticated = () => {};
/** Called when a request finds that the session has ended. */
export const setUnauthenticatedHandler = (handler: () => void) => {
  onUnauthenticated = handler;
};

interface Options {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Sent when creating money records, so a repeated submission is recorded once. */
  idempotencyKey?: string;
}

async function request(
  path: string,
  { method = 'GET', body, idempotencyKey }: Options = {},
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: {
        'x-finora-client': 'web',
        ...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      'Could not reach Finora. Check your connection and try again.',
    );
  }
  if (response.status === 204) return undefined;
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (json as ApiErrorBody | null)?.error;
    if (error?.code === 'UNAUTHENTICATED') onUnauthenticated();
    throw new ApiError(
      response.status,
      error?.code ?? 'UNKNOWN',
      error?.message ?? 'Something went wrong. Try again in a moment.',
      error?.fields,
    );
  }
  return json;
}

export async function api<T = void>(path: string, options?: Options) {
  return ((await request(path, options)) as { data: T } | undefined)?.data as T;
}

/** For lists that come in pages. */
export const apiPage = async <T>(path: string) =>
  (await request(path)) as { data: T[]; meta: PageMeta };

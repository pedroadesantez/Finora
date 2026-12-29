export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

export const notFound = () => new AppError(404, 'NOT_FOUND', 'Not found.');
export const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
export const forbidden = () =>
  new AppError(403, 'FORBIDDEN', 'You do not have permission to do that.');

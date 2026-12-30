import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    APP_ORIGIN: z
      .url()
      .refine((value) => new URL(value).origin === value, 'Use only scheme, host and port'),
    API_HOST: z.string().default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(0).max(65535).default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    WEB_DIST: optional,
    /** Encrypts the keys of authenticator apps. Whoever loses it has to turn two-step sign-in off. */
    SECRET_KEY: z
      .string()
      .refine((value) => value === '' || value.length >= 32, 'Use at least 32 random characters')
      .default(''),
    SMTP_URL: optional,
    /** Sends email through Brevo over https, for hosts that block the ports of SMTP. */
    BREVO_API_KEY: optional,
    /** Who may create an account, separated by commas. Empty means everyone. */
    SIGN_UP_EMAILS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.email())),
    MAIL_FROM: z.string().default('Finora <no-reply@localhost>'),
    OUTBOX_DIR: z
      .string()
      .default(fileURLToPath(new URL('../../../.local/outbox', import.meta.url))),
  })
  .superRefine((config, ctx) => {
    if (config.NODE_ENV !== 'production') return;
    if (!config.APP_ORIGIN.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['APP_ORIGIN'],
        message: 'Must be https in production',
      });
    }
    if (!config.SECRET_KEY) {
      ctx.addIssue({ code: 'custom', path: ['SECRET_KEY'], message: 'Required in production' });
    }
    if (!config.SMTP_URL && !config.BREVO_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'Required in production, unless BREVO_API_KEY is set',
      });
    }
  });

export type Config = z.infer<typeof configSchema>;

/** Reads the root .env when there is one. Variables that are already set win. */
export function loadEnvFile() {
  const file = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file);
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    // Names and reasons only: values may be secrets.
    const problems = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment variables:\n${problems.join('\n')}`);
  }
  return result.data;
}

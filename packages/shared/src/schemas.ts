import { z } from 'zod';
import { COUNTRIES, CURRENCIES, FORMAT_LOCALES } from './codes';
import { ROLES } from './permissions';

const currencies = new Set(CURRENCIES);
const countries = new Set(COUNTRIES);

export const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email('Enter a valid email address'));
export const newPasswordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(128, 'Use at most 128 characters');
const passwordInput = z.string().min(1, 'Enter your password').max(128, 'Password is too long');
export const displayNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter your name')
  .max(80, 'Use at most 80 characters');
export const currencySchema = z
  .string()
  .refine((value) => currencies.has(value), 'Choose a currency from the list');
export const countrySchema = z
  .string()
  .refine((value) => countries.has(value), 'Choose a country from the list');
export const timezoneSchema = z.string().max(64).refine(isTimeZone, 'Choose a valid time zone');
const tokenSchema = z.string().min(20, 'This link is not valid').max(200, 'This link is not valid');

export const signUpSchema = z.object({
  displayName: displayNameSchema,
  email: emailSchema,
  password: newPasswordSchema,
  baseCurrency: currencySchema,
  timezone: timezoneSchema.default('UTC'),
});
export const signInSchema = z.object({ email: emailSchema, password: passwordInput });
export const emailOnlySchema = z.object({ email: emailSchema });
export const tokenOnlySchema = z.object({ token: tokenSchema });
export const resetPasswordSchema = z.object({ token: tokenSchema, password: newPasswordSchema });
export const changePasswordSchema = z.object({
  currentPassword: passwordInput,
  newPassword: newPasswordSchema,
});

const someField = (value: object) => Object.values(value).some((field) => field !== undefined);
export const updateProfileSchema = z.object({ displayName: displayNameSchema });

export const settingsSchema = z.object({
  locale: z.enum(FORMAT_LOCALES),
  timezone: timezoneSchema,
  theme: z.enum(['system', 'light', 'dark']),
  weekStartsOn: z.union([z.literal(0), z.literal(1), z.literal(6)]),
});
export const updateSettingsSchema = settingsSchema
  .partial()
  .refine(someField, 'Provide at least one setting');

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(80, 'Use at most 80 characters');
export const updateWorkspaceSchema = z
  .object({
    name: workspaceNameSchema,
    baseCurrency: currencySchema,
    country: countrySchema.nullable(),
  })
  .partial()
  .refine(someField, 'Provide at least one field');

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  createdAt: z.iso.datetime(),
});
export const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(['personal', 'shared', 'business']),
  baseCurrency: z.string(),
  country: z.string().nullable(),
  role: z.enum(ROLES),
});
export const accountContextSchema = z.object({
  user: userSchema,
  settings: settingsSchema,
  workspaces: z.array(workspaceSchema),
});
export const sessionSchema = z.object({
  id: z.uuid(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  current: z.boolean(),
});
export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.string()).optional(),
  }),
});

export type User = z.infer<typeof userSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type AccountContext = z.infer<typeof accountContextSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type ApiErrorBody = z.infer<typeof errorSchema>;

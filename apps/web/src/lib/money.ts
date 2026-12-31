import { currencyDigits } from '@finora/finance';

const formats = new Map<string, Intl.NumberFormat>();
function cached(locale: string, options: Intl.NumberFormatOptions) {
  const key = locale + JSON.stringify(options);
  let format = formats.get(key);
  if (!format) formats.set(key, (format = new Intl.NumberFormat(locale, options)));
  return format;
}

/**
 * Currencies whose cents nobody uses: whole amounts are written without ".00". Cents that are there
 * still show, so that no money is hidden.
 */
const withoutCents = new Set(['KES']);
const money = (currency: string): Intl.NumberFormatOptions => ({
  style: 'currency',
  currency,
  trailingZeroDisplay: withoutCents.has(currency) ? 'stripIfInteger' : 'auto',
});

/** Formats decimal text without turning it into a floating point number. */
export const formatMoney = (amount: string, currency: string, locale: string, signed = false) =>
  cached(locale, {
    ...money(currency),
    signDisplay: signed ? 'exceptZero' : 'negative',
  }).format(amount as Intl.StringNumericLiteral);

/** The same text in two parts: up to the decimals, and the decimals. */
export function splitMoney(amount: string, currency: string, locale: string): [string, string] {
  const parts = cached(locale, {
    ...money(currency),
    signDisplay: 'negative',
  }).formatToParts(amount as Intl.StringNumericLiteral);
  const at = parts.findIndex((part) => part.type === 'decimal');
  // Without decimals, or where the currency comes last, everything stays together.
  if (at < 0 || parts[parts.length - 1]!.type !== 'fraction')
    return [parts.map((p) => p.value).join(''), ''];
  const text = (some: typeof parts) => some.map((part) => part.value).join('');
  return [text(parts.slice(0, at)), text(parts.slice(at))];
}

/** Plain numbers such as units, with every decimal they have. */
export const formatNumber = (value: string, locale: string) =>
  cached(locale, { maximumFractionDigits: 10 }).format(value as Intl.StringNumericLiteral);
/** The price of one unit can have more decimals than the currency. */
export const formatPrice = (value: string, currency: string, locale: string) =>
  cached(locale, { ...money(currency), maximumFractionDigits: 8 }).format(
    value as Intl.StringNumericLiteral,
  );

export const formatCompact = (value: number, locale: string) =>
  cached(locale, { notation: Math.abs(value) >= 10_000 ? 'compact' : 'standard' }).format(value);

function separators(locale: string) {
  const parts = cached(locale, { useGrouping: 'always' }).formatToParts(-1234567.5);
  const find = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return { decimal: find('decimal') || '.', group: find('group') };
}

/**
 * Reads what a person typed, in their number format, as plain decimal text.
 * Returns null when it is unclear: "1,5" in a format where the comma groups thousands is refused,
 * not read as 15.
 */
export function parseAmount(text: string, locale: string): string | null {
  const { decimal, group } = separators(locale);
  // Some formats group with a non-breaking space; people type a normal one.
  const spaced = /\s/.test(group);
  let value = text.trim().replace(/^[−–]/, '-');
  if (spaced) value = value.replace(/\s/g, ' ');
  const [whole = '', fraction, ...rest] = value.split(decimal);
  if (rest.length > 0 || (fraction !== undefined && !/^\d+$/.test(fraction))) return null;
  const separator = spaced ? ' ' : group;
  const groups = separator ? whole.split(separator) : [whole];
  if (groups.length > 1) {
    const [first = '', ...others] = groups;
    // Indian grouping uses pairs: 12,34,567.
    const valid =
      /^-?\d{1,3}$/.test(first) &&
      others.at(-1)?.length === 3 &&
      others.every((part) => /^\d{2,3}$/.test(part)) &&
      (locale === 'en-IN' || others.every((part) => part.length === 3));
    if (!valid) return null;
  }
  const digits = groups.join('');
  if (!/^-?\d+$/.test(digits)) return null;
  return fraction === undefined ? digits : `${digits}.${fraction}`;
}

/** Decimal text as the person would type it: 500 and not 500.00. */
export const toInput = (amount: string, locale: string) =>
  amount.replace(/\.0+$/, '').replace('.', separators(locale).decimal);

export const amountExample = (currency: string, locale: string) =>
  cached(locale, {
    minimumFractionDigits: withoutCents.has(currency) ? 0 : currencyDigits(currency),
  }).format(1234);

/** Dates are calendar days without a time, so they are formatted without shifting time zones. */
export const formatDate = (
  date: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' },
) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
/** A month, or a whole year when only that is given. */
export const formatMonth = (month: string, locale: string, style: 'long' | 'short' = 'long') =>
  month.length === 4
    ? month
    : formatDate(
        `${month}-01`,
        locale,
        style === 'long' ? { month: 'long', year: 'numeric' } : { month: 'short' },
      );

/** A day without its year, for charts. */
export const formatDay = (date: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );

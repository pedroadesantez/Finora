import { COUNTRIES, CURRENCIES } from '@finora/shared';
import { currencyNames } from './currency-names';

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(' ');

/** Accepts only paths inside this app, so a crafted link cannot send people elsewhere after sign-in. */
export function safePath(value: string | null | undefined) {
  if (!value) return '/';
  try {
    const url = new URL(value, 'https://finora.invalid');
    const local = value.startsWith('/') && url.origin === 'https://finora.invalid';
    return local && !url.pathname.startsWith('//') ? url.pathname + url.search + url.hash : '/';
  } catch {
    return '/';
  }
}

const names = (type: 'currency' | 'region', codes: string[]) => {
  const display = new Intl.DisplayNames(['en'], { type });
  const nameOf = (code: string) => {
    const name = display.of(code) ?? code;
    return name === code ? (currencyNames[code] ?? code) : name;
  };
  return codes
    .map((code) => ({ code, name: nameOf(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
};
export const currencyOptions = names('currency', CURRENCIES).map(({ code, name }) => ({
  value: code,
  label: `${name} (${code})`,
}));
export const countryOptions = names('region', COUNTRIES).map(({ code, name }) => ({
  value: code,
  label: name,
}));

export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const timeZoneOptions = (current: string) =>
  [...new Set(['UTC', current, ...Intl.supportedValuesOf('timeZone')])]
    .sort()
    .map((value) => ({ value, label: value.replaceAll('_', ' ') }));

/** A short device name for the session list. */
export function describeDevice(userAgent: string | null) {
  if (!userAgent) return 'Unknown device';
  if (/FinoraApp\//.test(userAgent)) return 'Finora app on Android';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  const system = /Windows/.test(userAgent)
    ? 'Windows'
    : /Android/.test(userAgent)
      ? 'Android'
      : /iPhone|iPad/.test(userAgent)
        ? 'iOS'
        : /Mac OS/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : null;
  return system ? `${browser} on ${system}` : browser;
}

/** Sets the value the way the browser does, so forms and `onChange` hear of it. */
export function setNativeValue(field: HTMLInputElement | HTMLSelectElement, value: string) {
  if (field.value === value) return;
  const { prototype } = field instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
}

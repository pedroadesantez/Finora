import { describe, expect, it } from 'vitest';
import {
  can,
  COUNTRIES,
  CURRENCIES,
  PERMISSIONS,
  signUpSchema,
  updateSettingsSchema,
} from '../src';

describe('permissions', () => {
  it('gives owners everything and viewers read access only', () => {
    expect(PERMISSIONS.every((permission) => can('owner', permission))).toBe(true);
    expect(PERMISSIONS.filter((permission) => can('viewer', permission))).toEqual([
      'workspace:read',
      'records:read',
    ]);
  });
  it('separates editors from admins', () => {
    expect(can('editor', 'records:write')).toBe(true);
    expect(can('editor', 'workspace:update')).toBe(false);
    expect(can('admin', 'workspace:update')).toBe(true);
    expect(can('admin', 'workspace:delete')).toBe(false);
  });
});

describe('schemas', () => {
  const valid = {
    displayName: ' Ana ',
    email: ' Ana@Example.COM ',
    password: 'long enough password',
    baseCurrency: 'EUR',
  };
  it('normalizes sign-up input', () => {
    expect(signUpSchema.parse(valid)).toMatchObject({
      displayName: 'Ana',
      email: 'ana@example.com',
      timezone: 'UTC',
    });
  });
  it.each([
    ['email', 'nope'],
    ['password', 'short'],
    ['baseCurrency', 'XXX'],
    ['timezone', 'Mars/Base'],
    ['displayName', '   '],
  ])('rejects a bad %s', (field, value) => {
    const result = signUpSchema.safeParse({ ...valid, [field]: value });
    expect(result.error?.issues[0]?.path).toEqual([field]);
  });
  it('rejects empty settings updates', () => {
    expect(updateSettingsSchema.safeParse({}).success).toBe(false);
  });
  it('has unique, well-formed codes', () => {
    expect(new Set(CURRENCIES).size).toBe(CURRENCIES.length);
    expect(CURRENCIES.every((code) => /^[A-Z]{3}$/.test(code))).toBe(true);
    expect(new Set(COUNTRIES).size).toBe(249);
    expect(COUNTRIES.every((code) => /^[A-Z]{2}$/.test(code))).toBe(true);
  });
});

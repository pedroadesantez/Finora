import { describe, expect, it } from 'vitest';
import {
  amountExample,
  formatDate,
  formatMoney,
  formatMonth,
  formatPrice,
  parseAmount,
  splitMoney,
  toInput,
} from './money';

describe('parseAmount', () => {
  it.each([
    ['1,234.56', 'en-US', '1234.56'],
    ['1234.5', 'en-US', '1234.5'],
    [' 12 ', 'en-US', '12'],
    ['-20', 'en-US', '-20'],
    ['1,5', 'en-US', null],
    ['12,34', 'en-US', null],
    ['1.234,56', 'de-DE', '1234.56'],
    ['1.234', 'de-DE', '1234'],
    ['1.5', 'de-DE', null],
    ['12,5', 'pt-PT', '12.5'],
    ['1 234,50', 'fr-FR', '1234.50'],
    ['12,34,567.5', 'en-IN', '1234567.5'],
    ['', 'en-US', null],
    ['abc', 'en-US', null],
    ['1e3', 'en-US', null],
    ['1.2.3', 'en-US', null],
    ['5.', 'en-US', null],
  ])('reads %j in %s as %j', (text, locale, expected) => {
    expect(parseAmount(text, locale)).toBe(expected);
  });
  it('reads back what it writes', () => {
    for (const locale of ['en-US', 'de-DE', 'fr-FR', 'en-IN', 'ja-JP']) {
      expect(parseAmount(toInput('-1234567.89', locale), locale)).toBe('-1234567.89');
    }
  });
});

describe('formatting', () => {
  it('keeps every digit of large amounts', () => {
    expect(formatMoney('9007199254740993.01', 'USD', 'en-US')).toBe('$9,007,199,254,740,993.01');
    expect(formatMoney('150', 'JPY', 'en-US')).toBe('¥150');
    expect(formatMoney('5', 'USD', 'en-US', true)).toBe('+$5.00');
  });
  it('leaves out the cents of shillings unless there are any', () => {
    const text = (amount: string) => formatMoney(amount, 'KES', 'en-GB').replace(/\s/g, ' ');
    expect(text('1000.0000')).toBe('KES 1,000');
    expect(text('-0.00')).toBe('KES 0');
    expect(text('99.50')).toBe('KES 99.50');
    expect(formatPrice('50', 'KES', 'en-GB')).toMatch(/50$/);
    expect(splitMoney('1000', 'KES', 'en-GB')[1]).toBe('');
    expect(splitMoney('99.5', 'KES', 'en-GB')[1]).toBe('.50');
    expect(amountExample('KES', 'en-GB')).toBe('1,234');
    expect(amountExample('EUR', 'en-GB')).toBe('1,234.00');
    expect(toInput('500.00', 'en-GB')).toBe('500');
    expect(toInput('500.50', 'de-DE')).toBe('500,50');
  });
  it('does not shift calendar days', () => {
    expect(formatDate('2026-01-01', 'en-US')).toBe('Jan 1, 2026');
    expect(formatMonth('2026-01', 'en-US')).toBe('January 2026');
  });
});

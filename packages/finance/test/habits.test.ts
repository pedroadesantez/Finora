import { describe, expect, it } from 'vitest';
import { judgeMonth, type MonthOfMoney } from '../src/index';

const month = (change: Partial<MonthOfMoney> = {}): MonthOfMoney => ({
  income: '1000',
  needs: '400',
  wants: '100',
  future: '0',
  unsorted: '0',
  invested: '0',
  debt: '0',
  assets: '0',
  held: '5000',
  topNeed: 'Housing',
  topWant: { name: 'Eating out', amount: '80' },
  finished: true,
  ...change,
});
const judge = (change: Partial<MonthOfMoney> = {}) => {
  const { verdict, suggestions, kept, forward } = judgeMonth(month(change));
  return {
    verdict,
    kept: kept.toFixed(),
    forward: forward.toFixed(),
    tips: suggestions.map((s) => [s.type, s.amount.toFixed(), s.compare?.toFixed() ?? null]),
    names: suggestions.map((s) => s.name),
  };
};

describe('judging a month', () => {
  it('needs income to say anything', () => {
    const nothing = { income: '0', needs: '0', wants: '0' };
    expect(judge(nothing)).toMatchObject({ verdict: 'empty', tips: [] });
    expect(judge({ income: '0' })).toMatchObject({
      verdict: 'no_income',
      tips: [['record_income', '500', null]],
    });
  });

  it('puts spending more than was earned first', () => {
    expect(judge({ needs: '700', wants: '400' })).toMatchObject({
      verdict: 'overspent',
      kept: '-100',
      tips: [
        ['close_gap', '100', null],
        ['cut_extras', '100', '300'],
        ['trim', '20', '240'],
        ['check_essentials', '700', '500'],
      ],
    });
  });

  it('calls extras too high only above 30% of income', () => {
    expect(judge({ needs: '300', wants: '300' }).verdict).toBe('wise');
    const over = judge({ needs: '300', wants: '300.01' });
    expect(over.verdict).toBe('extras_high');
    expect(over.tips[0]).toEqual(['cut_extras', '0.01', '300']);
    expect(over.names[1]).toBe('Eating out');
  });

  it('separates little left, steady and wise by what is kept', () => {
    expect(judge({ needs: '801' }).verdict).toBe('little_left');
    expect(judge({ needs: '800' })).toMatchObject({ verdict: 'steady', kept: '100' });
    expect(judge({ needs: '701' }).verdict).toBe('steady');
    expect(judge({ needs: '700' }).verdict).toBe('wise');
    expect(judge({ needs: '750' }).tips).toContainEqual(['save_first', '50', '200']);
  });

  it('counts investments, repaid loans and spending for the future as moving forward', () => {
    expect(judge({ invested: '100', debt: '50', future: '50' })).toMatchObject({
      verdict: 'investing',
      kept: '500',
      forward: '200',
    });
    // Money that was invested is not spending, but it cannot hide spending too much.
    expect(judge({ needs: '950', invested: '300' }).verdict).toBe('overspent');
  });

  it('suggests a cushion before investments, and neither while the month runs', () => {
    expect(judge({ held: '1499.99' }).tips).toEqual([['cushion', '1499.99', '1500']]);
    expect(judge({ held: '-20' }).tips).toEqual([['cushion', '0', '1500']]);
    expect(judge({ held: '1500', invested: '100', assets: '50' }).tips).toEqual([
      ['invest', '350', null],
    ]);
    expect(judge({ finished: false }).tips).toEqual([]);
  });

  it('asks to sort spending when too much of it has no purpose', () => {
    expect(judge({ unsorted: '50' }).tips.map(([type]) => type)).not.toContain('sort');
    expect(judge({ unsorted: '60' }).tips[0]).toEqual(['sort', '60', '560']);
  });
});

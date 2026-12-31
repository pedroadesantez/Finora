import { addDays, todayIn } from '@finora/finance';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { users } from '../src/db/schema';
import type { Message } from '../src/lib/mailer';
import { sendReminders } from '../src/modules/reminders';
import { createHarness, ORIGIN, type Harness } from './harness';

let h: Harness;
let sent: Message[] = [];
let broken = false;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());
beforeEach(() => {
  sent = [];
  broken = false;
});
afterEach(() => vi.useRealTimers());

const today = todayIn('UTC');
/** Moves the clock, in UTC. Timers keep running, because the database needs them. */
const clock = (time: string, days = 0) =>
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${addDays(today, days)}T${time}:00Z`) });
const run = () =>
  sendReminders(h.app, {
    async send(message) {
      if (broken) throw new Error('No connection');
      sent.push(message);
    },
  });
async function person(settings: object = {}) {
  const l = await h.ledger();
  await l.browser.patch('/users/me/settings', {
    timezone: 'UTC',
    locale: 'en-GB',
    emailReminders: true,
    ...settings,
  });
  const bill = (change: object = {}) =>
    l.browser.post(l.at('/bills'), {
      kind: 'bill',
      name: 'Power',
      amount: '1234',
      currency: 'EUR',
      unit: 'once',
      nextDue: today,
      ...change,
    });
  const mine = () => sent.filter((m) => m.to === l.email);
  return { ...l, bill, mine };
}

it('emails what is new once a day, without amounts', async () => {
  const p = await person();
  expect((await p.bill()).status).toBe(201);
  clock('07:59');
  await run();
  expect(p.mine()).toEqual([]);
  clock('08:00');
  // Two servers at once, as during a deployment.
  await Promise.all([run(), run()]);
  await run();
  expect(p.mine()).toHaveLength(1);
  const [{ subject, text }] = p.mine() as [Message];
  expect(subject).toBe('Power is due today');
  expect(text).toContain('- Power is due today\n');
  expect(text).toContain(`${ORIGIN}/notifications`);
  expect(subject + text).not.toMatch(/1[.,]?234|EUR|€/);
});

it('comes back to a bill on the day it is due, and once when it is late', async () => {
  const p = await person();
  await p.bill({ nextDue: addDays(today, 2), remindDays: 3 });
  const subjects = [];
  for (const days of [0, 1, 2, 3, 4]) {
    clock('08:10', days);
    sent = [];
    await run();
    subjects.push(p.mine().map((m) => m.subject));
  }
  const due = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const date = due.format(new Date(addDays(today, 2)));
  expect(subjects).toEqual([
    [`Power is due on ${date}`],
    [],
    ['Power is due today'],
    [`Power was due on ${date} and is not paid yet`],
    [],
  ]);
});

it('puts several in one email and leaves out what was read', async () => {
  const p = await person();
  await p.bill({ name: 'Old' });
  await p.browser.get(p.at('/notifications'));
  await p.browser.post(p.at('/notifications/read'), {});
  await p.bill({ name: 'Water\nand sewer' });
  await p.bill({ name: 'Internet' });
  clock('09:00');
  await run();
  expect(p.mine()).toHaveLength(1);
  expect(p.mine()[0]!.subject).toBe('2 new reminders from Finora');
  expect(p.mine()[0]!.text).toContain('- Water and sewer is due today\n');
  expect(p.mine()[0]!.text).not.toContain('Old');
});

it('tries again when the email was not taken', async () => {
  const p = await person();
  await p.bill();
  clock('08:00');
  broken = true;
  await run();
  broken = false;
  clock('08:10');
  await run();
  expect(p.mine()).toHaveLength(1);
});

it('goes by the clock of each person and stays quiet at night', async () => {
  const [nairobi, utc] = [await person({ timezone: 'Africa/Nairobi' }), await person()];
  await nairobi.bill();
  await utc.bill();
  clock('05:03');
  await run();
  expect([nairobi.mine().length, utc.mine().length]).toEqual([1, 0]);
  clock('21:00');
  await run();
  expect(utc.mine()).toEqual([]);
});

it('writes only to people who asked for it and whose account is in use', async () => {
  const [off, unconfirmed, nothing] = [
    await person({ emailReminders: false }),
    await person(),
    await person(),
  ];
  await off.bill();
  await unconfirmed.bill();
  await h.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, unconfirmed.userId));
  clock('10:00');
  await run();
  expect([off, unconfirmed, nothing].flatMap((p) => p.mine())).toEqual([]);
});

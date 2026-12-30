import { addAccount, createUser, drawer, expect, signIn, test } from './helpers';

/** Stands in for the Android app: keeps what the pages send to it. */
const fakeApp = () => {
  const sent: object[] = [];
  Object.assign(window, {
    sent,
    FinoraApp: { postMessage: (text: string) => sent.push(JSON.parse(text)) },
    print: () => sent.push({ type: 'browser print' }),
  });
};

test('inside the Android app, files, printing, colors and Back go through it', async ({
  page,
  request,
}) => {
  await page.addInitScript(fakeApp);
  const email = await createUser(request);
  await page.goto('/accounts');
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Accounts', level: 1 })).toBeVisible();
  await addAccount(page, { name: 'Daily', opening: '10.00' });
  const sent = (type: string) =>
    page.evaluate(
      (wanted) =>
        (window as unknown as { sent: Record<string, string>[] }).sent.filter(
          (m) => m.type === wanted,
        ),
      type,
    );
  const back = () =>
    page.evaluate(() => (window as unknown as { finoraBack: () => string }).finoraBack());
  expect((await sent('theme')).at(-1)).toEqual({ type: 'theme', color: '#ffffff', dark: false });

  expect(await back()).toBe('back');
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(drawer(page)).toBeVisible();
  await expect
    .poll(async () => {
      const answer = await back();
      return [answer, await drawer(page).count()];
    })
    .toEqual(['closed', 0]);
  await expect(page).toHaveURL('/accounts');

  await page.goto('/reports/income');
  await page.getByRole('button', { name: 'CSV' }).click();
  await expect.poll(async () => (await sent('save')).length).toBe(1);
  const [file] = await sent('save');
  expect(file).toMatchObject({ mime: 'text/csv', name: expect.stringMatching(/\.csv$/) });
  expect(Buffer.from(file!.data!, 'base64').toString('utf8')).toContain('Income');
  await page.getByRole('button', { name: 'Print or save as PDF' }).click();
  expect(await sent('print')).toHaveLength(1);
  expect(await sent('browser print')).toHaveLength(0);

  await page.goto('/');
  expect(await back()).toBe('leave');
});

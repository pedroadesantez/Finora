import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs, workspaceMemberships, workspaces } from '../src/db/schema';
import { createHarness, PASSWORD, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

describe('profile and settings', () => {
  it('updates and keeps the profile', async () => {
    const { browser } = await h.signedInUser();
    expect(
      (await browser.patch('/users/me', { displayName: '  Rui  ' })).body.data.displayName,
    ).toBe('Rui');
    expect((await browser.get('/auth/session')).body.data.user.displayName).toBe('Rui');
  });

  it('ignores fields a person may not change', async () => {
    const { browser, email } = await h.signedInUser();
    const { body } = await browser.patch('/users/me', {
      displayName: 'Rui',
      email: 'other@example.com',
    });
    expect(body.data.email).toBe(email);
  });

  it('updates only the settings that were sent', async () => {
    const { browser } = await h.signedInUser();
    const { body } = await browser.patch('/users/me/settings', { theme: 'dark', weekStartsOn: 0 });
    expect(body.data).toEqual({
      theme: 'dark',
      weekStartsOn: 0,
      locale: 'en-US',
      timezone: 'Europe/Lisbon',
      emailReminders: false,
    });
  });

  it.each([[{}], [{ theme: 'neon' }], [{ timezone: 'Nowhere' }], [{ weekStartsOn: 3 }]])(
    'rejects settings %j',
    async (payload) => {
      const { browser } = await h.signedInUser();
      expect((await browser.patch('/users/me/settings', payload)).status).toBe(422);
    },
  );
});

describe('password change', () => {
  it('needs the current password and ends other sessions only', async () => {
    const { browser, email } = await h.signedInUser();
    const phone = h.client();
    await phone.post('/auth/sign-in', { email, password: PASSWORD });
    const newPassword = 'another good password';
    const wrong = await browser.post('/users/me/password', {
      currentPassword: 'nope',
      newPassword,
    });
    expect([wrong.status, wrong.body.error.code]).toEqual([400, 'WRONG_PASSWORD']);
    const right = await browser.post('/users/me/password', {
      currentPassword: PASSWORD,
      newPassword,
    });
    expect(right.status).toBe(204);
    expect((await browser.get('/auth/session')).status).toBe(200);
    expect((await phone.get('/auth/session')).status).toBe(401);
  });
});

describe('session list', () => {
  it('lists your sessions and ends a chosen one', async () => {
    const { browser, email } = await h.signedInUser();
    const phone = h.client();
    await phone.post('/auth/sign-in', { email, password: PASSWORD });
    const { body } = await browser.get('/users/me/sessions');
    expect(body.data).toHaveLength(2);
    const other = body.data.find((s: { current: boolean }) => !s.current);
    expect(Object.keys(other)).not.toContain('tokenHash');
    expect((await browser.delete(`/users/me/sessions/${other.id}`)).status).toBe(204);
    expect((await phone.get('/auth/session')).status).toBe(401);
  });

  it("does not end someone else's session", async () => {
    const [a, b] = [await h.signedInUser(), await h.signedInUser()];
    const { body } = await b.browser.get('/users/me/sessions');
    expect((await a.browser.delete(`/users/me/sessions/${body.data[0].id}`)).status).toBe(404);
    expect((await b.browser.get('/auth/session')).status).toBe(200);
  });
});

describe('workspaces', () => {
  it('lets the owner update a workspace and records it', async () => {
    const { browser, workspaceId } = await h.signedInUser();
    const change = { name: 'Home', baseCurrency: 'BRL', country: 'BR' };
    expect((await browser.patch(`/workspaces/${workspaceId}`, change)).body.data).toMatchObject(
      change,
    );
    const [entry] = await h.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, 'workspace.updated')),
      );
    expect(entry?.metadata).toEqual({ changes: change });
  });

  it('hides workspaces from people who are not members', async () => {
    const [owner, stranger] = [await h.signedInUser(), await h.signedInUser()];
    const path = `/workspaces/${owner.workspaceId}`;
    const real = await stranger.browser.get(path);
    const invented = await stranger.browser.get(`/workspaces/${randomUUID()}`);
    expect(real.status).toBe(404);
    expect(real.body).toEqual(invented.body);
    expect((await stranger.browser.patch(path, { name: 'Mine now' })).status).toBe(404);
    expect((await stranger.browser.get('/workspaces')).body.data).toHaveLength(1);
    expect((await owner.browser.get(path)).body.data.name).toBe('Personal');
  });

  it.each([
    ['viewer', 403],
    ['editor', 403],
    ['admin', 200],
  ] as const)('gives a %s status %i when updating', async (role, expected) => {
    const [owner, member] = [await h.signedInUser(), await h.signedInUser()];
    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: owner.workspaceId, userId: member.userId, role });
    const path = `/workspaces/${owner.workspaceId}`;
    expect((await member.browser.get(path)).body.data.role).toBe(role);
    expect((await member.browser.patch(path, { name: 'Renamed' })).status).toBe(expected);
  });

  it('hides deleted workspaces', async () => {
    const { browser, workspaceId } = await h.signedInUser();
    await h.db
      .update(workspaces)
      .set({ deletedAt: new Date() })
      .where(eq(workspaces.id, workspaceId));
    expect((await browser.get(`/workspaces/${workspaceId}`)).status).toBe(404);
    expect((await browser.get('/workspaces')).body.data).toEqual([]);
  });

  it('rejects invalid ids and values', async () => {
    const { browser, workspaceId } = await h.signedInUser();
    expect((await browser.get('/workspaces/not-an-id')).status).toBe(404);
    const { status, body } = await browser.patch(`/workspaces/${workspaceId}`, {
      baseCurrency: 'QQQ',
    });
    expect(status).toBe(422);
    expect(body.error.fields).toHaveProperty('baseCurrency');
  });
});

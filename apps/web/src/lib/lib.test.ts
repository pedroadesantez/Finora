import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, setUnauthenticatedHandler } from './api';
import { describeDevice, safePath } from './util';

describe('safePath', () => {
  it.each([
    ['/settings/profile?a=1#b', '/settings/profile?a=1#b'],
    [null, '/'],
    ['https://evil.example', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['/.//evil.example', '/'],
    ['javascript:alert(1)', '/'],
  ])('turns %s into %s', (input, expected) => expect(safePath(input)).toBe(expected));
});

describe('describeDevice', () => {
  it('names the browser and system', () => {
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36')).toBe(
      'Chrome on Windows',
    );
    expect(describeDevice(null)).toBe('Unknown device');
  });
});

describe('api', () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (status: number, body: unknown) =>
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));

  it('unwraps data', async () => {
    respond(200, { data: { id: 1 } });
    expect(await api('/x')).toEqual({ id: 1 });
  });
  it('keeps field errors', async () => {
    respond(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Check', fields: { email: 'Bad' } },
    });
    await expect(api('/x')).rejects.toMatchObject({ status: 422, fields: { email: 'Bad' } });
  });
  it('reports an ended session, but not wrong credentials', async () => {
    const ended = vi.fn();
    setUnauthenticatedHandler(ended);
    respond(401, { error: { code: 'INVALID_CREDENTIALS', message: 'No' } });
    await expect(api('/x')).rejects.toThrow('No');
    expect(ended).not.toHaveBeenCalled();
    respond(401, { error: { code: 'UNAUTHENTICATED', message: 'No' } });
    await expect(api('/x')).rejects.toThrow('No');
    expect(ended).toHaveBeenCalledOnce();
  });
  it('explains network failures and non-JSON replies', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('failed');
    });
    await expect(api('/x')).rejects.toMatchObject({ code: 'NETWORK' });
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 502 }));
    await expect(api('/x')).rejects.toMatchObject({ status: 502, code: 'UNKNOWN' });
  });
});

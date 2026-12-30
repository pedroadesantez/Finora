import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, brotliCompressSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './harness';

let h: Harness;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'finora-web-'));
  await writeFile(join(dir, 'index.html'), '<title>Finora</title>');
  await writeFile(join(dir, 'app.js'), 'console.log(1)');
  await writeFile(join(dir, 'app.js.br'), brotliCompressSync('console.log(1)'));
  h = await createHarness({ WEB_DIST: dir });
});
// Dropping a database can take several seconds on Windows, so it stays out of the tests themselves.
afterAll(async () => {
  await h.close();
  await rm(dir, { recursive: true });
});
const get = (url: string, accept = 'text/html') => h.app.inject({ url, headers: { accept } });

describe('serving the web app', () => {
  it('limits API calls but not page files', async () => {
    const file = await get('/index.html');
    expect(file.statusCode).toBe(200);
    expect(file.headers).not.toHaveProperty('x-ratelimit-limit');
    expect((await get('/api/v1/health')).headers['x-ratelimit-remaining']).toBe('299');
    expect((await get('/api/v1/health')).headers['x-ratelimit-remaining']).toBe('298');
  });

  it('serves the app for page addresses only', async () => {
    expect((await get('/settings/profile')).body).toContain('<title>Finora');
    expect((await get('/api/v1/nope')).json().error.code).toBe('NOT_FOUND');
    expect((await get('/missing.js', '*/*')).statusCode).toBe(404);
  });

  it('sends compressed files to browsers that take them, but never compresses API answers', async () => {
    const ask = (url: string, encoding: string) =>
      h.app.inject({ url, headers: { 'accept-encoding': encoding } });
    const small = await ask('/app.js', 'gzip, br');
    expect(small.headers).toMatchObject({ 'content-encoding': 'br', vary: 'accept-encoding' });
    expect(small.headers['content-type']).toContain('javascript');
    expect(brotliDecompressSync(small.rawPayload).toString()).toBe('console.log(1)');
    const plain = await ask('/app.js', 'identity');
    expect([plain.headers['content-encoding'], plain.body]).toEqual([undefined, 'console.log(1)']);
    expect((await ask('/api/v1/health', 'br')).headers['content-encoding']).toBeUndefined();
  });
});

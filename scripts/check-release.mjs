// Runs release/ like a real server would: pnpm release:check
// It copies the release out of the project, starts it in production mode behind an https proxy with a
// mail server, signs someone up in Chrome, saves a backup, restores it into a second database and
// signs in there. Everything it creates is temporary and removed afterwards.
import { chromium } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttps } from 'node:https';
import { request } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, root } from './postgres.mjs';

const [API, HTTPS, SMTP] = [4200, 4443, 4525];
const origin = `https://localhost:${HTTPS}`;
const cleanups = [];
/** What to show when something fails. */
const details = [];
const done = (text) => console.log(`  ok  ${text} (${Math.round(performance.now() / 1000)} s)`);
const need = (condition, text) => {
  if (!condition) throw new Error(text);
};
const wait = async (check, text) => {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await new Promise((next) => setTimeout(next, 100));
  }
  throw new Error(`Waited too long for ${text}`);
};

/** A mail server that wants a password and keeps what it gets. */
function mailServer(password) {
  const messages = [];
  const server = createTcp((socket) => {
    let buffer = '';
    let data = null;
    let known = false;
    const say = (line) => socket.write(`${line}\r\n`);
    say('220 localhost ready');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\r\n')) >= 0;) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line !== '.') data.push(line.replace(/^\.\./, '.'));
          else {
            messages.push(data.join('\r\n'));
            data = null;
            say('250 kept');
          }
        } else if (/^EHLO/i.test(line)) say('250-localhost\r\n250 AUTH PLAIN');
        else if (/^AUTH PLAIN /i.test(line)) {
          known = Buffer.from(line.slice(11), 'base64').toString() === `\0finora\0${password}`;
          say(known ? '235 welcome' : '535 wrong password');
        } else if (/^(MAIL|RCPT)/i.test(line)) say(known ? '250 ok' : '530 sign in first');
        else if (/^DATA/i.test(line)) {
          data = [];
          say('354 go on');
        } else if (/^QUIT/i.test(line)) {
          say('221 bye');
          socket.end();
        } else say('250 ok');
      }
    });
  });
  const linkTo = (path) =>
    messages
      .map((m) => m.replace(/=\r\n/g, '').replace(/=3D/g, '='))
      .map((m) => m.match(new RegExp(`${origin}${path}#token=[\\w-]+`))?.[0])
      .findLast(Boolean);
  return { server, messages, linkTo };
}

/** Adds https in front of the app, as Caddy or nginx would. */
function proxy(folder) {
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => join(folder, name));
  // Without a conversion of "/CN=" into a Windows path by Git Bash.
  const made = spawnSync(
    'openssl',
    // prettier-ignore
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert],
    { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
  );
  need(made.status === 0, `openssl could not make a certificate: ${made.error ?? made.stderr}`);
  return createHttps({ key: readFileSync(key), cert: readFileSync(cert) }, (incoming, outgoing) => {
    const { method, url, headers, socket } = incoming;
    const forward = request(
      {
        host: '127.0.0.1',
        port: API,
        method,
        path: url,
        headers: { ...headers, 'x-forwarded-for': socket.remoteAddress },
      },
      (answer) => {
        outgoing.writeHead(answer.statusCode, answer.headers);
        answer.pipe(outgoing);
      },
    );
    forward.on('error', () => outgoing.destroy());
    incoming.pipe(forward);
  });
}
const listen = (server, port, host = 'localhost') =>
  new Promise((ready, failed) => {
    server.once('error', failed);
    server.listen(port, host, ready);
    cleanups.push(() => {
      server.closeAllConnections?.();
      server.close();
    });
  });

try {
  const label = readFileSync(join(root, 'release/RELEASE'), 'utf8').trim();
  need(label.startsWith('Finora '), 'release/ is not complete. Run pnpm release first.');
  console.log(label);
  process.loadEnvFile(join(root, '.env'));
  const admin = process.env.TEST_DATABASE_URL;
  const work = mkdtempSync(join(tmpdir(), 'finora-release-'));
  cleanups.push(() => rmSync(work, { recursive: true, force: true, maxRetries: 10 }));
  const app = join(work, 'app');
  cpSync(join(root, 'release'), app, { recursive: true });

  const newDatabase = () => {
    const name = `finora_release_${randomBytes(5).toString('hex')}`;
    query(`create database ${name}`, admin);
    cleanups.push(() => query(`drop database if exists ${name} with (force)`, admin));
    const url = new URL(admin);
    url.pathname = `/${name}`;
    return url.href;
  };
  const [first, second] = [newDatabase(), newDatabase()];
  const mailPassword = 'p@ss:word/1';
  const configure = (database, change = {}) => {
    const settings = {
      NODE_ENV: 'production',
      DATABASE_URL: database,
      APP_ORIGIN: origin,
      API_HOST: '127.0.0.1',
      API_PORT: API,
      TRUST_PROXY_HOPS: 1,
      WEB_DIST: 'apps/web/dist',
      LOG_LEVEL: 'info',
      SECRET_KEY: randomBytes(32).toString('base64'),
      SMTP_URL: `smtp://finora:${encodeURIComponent(mailPassword)}@127.0.0.1:${SMTP}`,
      MAIL_FROM: 'Finora <no-reply@example.com>',
      ...change,
    };
    const lines = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
    writeFileSync(join(app, '.env'), lines.join('\n'));
  };
  // Only what the system needs, so that the release has to find its settings in its own .env.
  const names = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'PG_BIN'];
  const env = Object.fromEntries(
    names.flatMap((n) => (process.env[n] ? [[n, process.env[n]]] : [])),
  );
  const node = (...args) =>
    spawnSync(process.execPath, args, { cwd: app, env, encoding: 'utf8', timeout: 60_000 });
  let log = '';
  details.push(() => `Server log:\n${log.slice(-2500)}`);
  const start = async () => {
    const server = spawn(process.execPath, ['apps/api/dist/server.js'], { cwd: app, env });
    for (const stream of [server.stdout, server.stderr]) stream.on('data', (text) => (log += text));
    const exited = new Promise((end) => server.once('exit', end));
    const stop = async () => {
      if (server.exitCode === null) server.kill();
      await exited;
    };
    cleanups.push(stop);
    await wait(async () => {
      need(server.exitCode === null, `The server stopped:\n${log}`);
      const url = `http://127.0.0.1:${API}/api/v1/health/ready`;
      return (await fetch(url).catch(() => null))?.ok;
    }, 'the server');
    return stop;
  };

  configure(first, { APP_ORIGIN: 'http://localhost', SMTP_URL: '', SECRET_KEY: '' });
  const refused = node('apps/api/dist/server.js');
  need(
    refused.status !== 0 && /Must be https/.test(refused.stderr),
    'Unsafe settings were accepted',
  );
  done('refuses to start without https, a mail server and a secret key');

  configure(first);
  for (const round of ['creates the tables', 'can be run again']) {
    const result = node('apps/api/dist/migrate.js');
    need(result.status === 0, `Migration failed: ${result.stderr}`);
    done(`database update ${round}`);
  }
  const stopFirst = await start();
  const mail = mailServer(mailPassword);
  details.push(() => `Last email:\n${mail.messages.at(-1) ?? 'none'}`);
  await listen(mail.server, SMTP, '127.0.0.1');
  await listen(proxy(work), HTTPS);

  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' });
  cleanups.push(() => browser.close());
  const open = async () => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'en-US' });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    details.push(async () => `Page ${page.url()}:\n${await page.locator('body').innerText()}`);
    const problems = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    return { page, context, problems };
  };
  const [email, password] = ['ana@example.com', randomBytes(12).toString('hex')];
  const signIn = async (page) => {
    await page.goto(`${origin}/sign-in`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };

  const { page, context } = await open();
  const answer = await page.goto(`${origin}/sign-up`);
  const headers = answer.headers();
  need(headers['strict-transport-security'], 'No Strict-Transport-Security header');
  need(headers['content-security-policy'], 'No Content-Security-Policy header');
  need(headers['content-encoding'] === 'br', 'Pages are not compressed');
  need(
    (await context.request.get(`${origin}/api/docs`)).status() === 404,
    'The API description is public',
  );
  done('serves the app over https with its security headers, and no API description');

  await page.getByLabel('Name').fill('Ana');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  const link = await wait(() => mail.linkTo('/verify-email'), 'the confirmation email');
  need(mail.messages[0].includes('From: Finora <no-reply@example.com>'), 'Wrong sender');
  done('sends email through a mail server with a password');

  await page.goto(link);
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await page.getByRole('link', { name: 'Continue to sign in' }).waitFor();
  await signIn(page);
  await page.getByRole('heading', { name: 'Hello, Ana' }).waitFor();
  await page.goto(`${origin}/accounts`);
  await page.getByRole('button', { name: 'Add account' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Account name').fill('Main account');
  await form.getByLabel('Opening balance').fill('1234.56');
  await form.getByRole('button', { name: 'Add account' }).click();
  await page.getByText('1,234.56').first().waitFor();
  const cookie = (await context.cookies()).find((c) => c.name === '__Host-finora_session');
  need(cookie?.secure && cookie.httpOnly, 'The session cookie is not protected');
  done('signs up, confirms, signs in and records money in Chrome');

  const folder = join(work, 'backups');
  for (let i = 0; i < 2; i++) {
    const backup = node('scripts/backup.mjs', folder, '1');
    need(backup.status === 0, `Backup failed: ${backup.stderr}`);
    await new Promise((next) => setTimeout(next, 1100));
  }
  const files = readdirSync(folder);
  need(files.length === 1, `Expected one backup, found ${files.join(', ')}`);
  done('saves a backup and removes the older one');

  const file = join(folder, files[0]);
  const again = node('scripts/restore.mjs', file);
  need(
    again.status !== 0 && /already has tables/.test(again.stderr),
    'Restored over existing data',
  );
  done('refuses to restore over existing data');

  await stopFirst();
  configure(second);
  const restored = node('scripts/restore.mjs', file);
  need(restored.status === 0, `Restore failed: ${restored.stderr}`);
  const migrated = node('apps/api/dist/migrate.js');
  need(migrated.status === 0, `Update after the restore failed: ${migrated.stderr}`);
  const counts = `select string_agg(t || ':' || n, ',' order by t) from (
    select table_name t, (xpath('/row/n/text()', query_to_xml('select count(*) n from ' || quote_ident(table_name), false, true, '')))[1]::text n
    from information_schema.tables where table_schema = 'public') x`;
  need(query(counts, first) === query(counts, second), 'The restored tables have other row counts');
  await start();
  const later = await open();
  await signIn(later.page);
  await later.page.getByRole('heading', { name: 'Overview' }).waitFor();
  await later.page.goto(`${origin}/accounts`);
  await later.page.getByText('1,234.56').first().waitFor();
  await later.page.goto(`${origin}/workbooks`);
  await later.page.getByRole('heading', { name: 'Spreadsheets' }).waitFor();
  const real = later.problems.filter((text) => !/401/.test(text));
  need(real.length === 0, `The page reported: ${real.join('; ')}`);
  done('restores the backup into a new database, with the same password and money');

  need(!/"level":(50|60)/.test(log), `The log has errors:\n${log.slice(-3000)}`);
  need(!log.includes(email) && !log.includes(password), 'The log contains personal data');
  done('keeps errors and personal data out of the log');
  console.log('\nThe release works.');
} catch (error) {
  console.error(`\nFAILED: ${error.message}`);
  for (const detail of details) console.error(`\n${await detail()}`);
  process.exitCode = 1;
} finally {
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      console.error(`Could not clean up: ${error.message}`);
    }
  }
}

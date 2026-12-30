import { setTimeout as pause } from 'node:timers/promises';
import fp from 'fastify-plugin';
import type { Mailer, Message } from '../lib/mailer';

declare module 'fastify' {
  interface FastifyInstance {
    /** Runs work the response must not wait for. A failure is logged. */
    inBackground(name: string, work: () => Promise<void>): void;
    deliver(message: Message): void;
    /** Resolves when nothing is running in the background. */
    settled(): Promise<void>;
  }
}

/** How long to wait before trying again when the mail server does not take a message. */
const RETRY_AFTER = [5_000, 60_000, 300_000];

export const backgroundPlugin = (mailer: Mailer, retryAfter = RETRY_AFTER) =>
  fp(async (app) => {
    const stopping = new AbortController();
    const send = async (message: Message) => {
      for (const delay of retryAfter) {
        try {
          return await mailer.send(message);
        } catch (error) {
          app.log.warn({ err: error }, 'An email was not taken and is tried again');
          // When the server stops, the last try comes right away.
          await pause(delay, undefined, { signal: stopping.signal }).catch(() => {});
          if (stopping.signal.aborted) break;
        }
      }
      return mailer.send(message);
    };
    const running = new Set<Promise<void>>();
    app.decorate('inBackground', (name: string, work: () => Promise<void>) => {
      const job = work()
        .catch((error: unknown) => app.log.error({ err: error }, `Failed: ${name}`))
        .finally(() => running.delete(job));
      running.add(job);
    });
    app.decorate('deliver', (message: Message) =>
      app.inBackground(`email “${message.subject}”`, () => send(message)),
    );
    app.decorate('settled', async () => {
      // Work may start more work, such as an email.
      while (running.size > 0) await Promise.all(running);
    });
    app.addHook('onClose', () => {
      stopping.abort();
      return app.settled();
    });
  });

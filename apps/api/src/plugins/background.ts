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

export const backgroundPlugin = (mailer: Mailer) =>
  fp(async (app) => {
    const running = new Set<Promise<void>>();
    app.decorate('inBackground', (name: string, work: () => Promise<void>) => {
      const job = work()
        .catch((error: unknown) => app.log.error({ err: error }, `Failed: ${name}`))
        .finally(() => running.delete(job));
      running.add(job);
    });
    app.decorate('deliver', (message: Message) =>
      app.inBackground(`email “${message.subject}”`, () => mailer.send(message)),
    );
    app.decorate('settled', async () => {
      // Work may start more work, such as an email.
      while (running.size > 0) await Promise.all(running);
    });
    app.addHook('onClose', () => app.settled());
  });

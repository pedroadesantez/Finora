import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTransport } from 'nodemailer';
import type { Config } from '../config';

export interface Message {
  to: string;
  subject: string;
  text: string;
}
export interface Mailer {
  send(message: Message): Promise<void>;
}

export function createMailer(config: Config): Mailer {
  if (config.SMTP_URL) {
    const transport = createTransport(config.SMTP_URL);
    return {
      async send(message) {
        await transport.sendMail({ from: config.MAIL_FROM, ...message });
      },
    };
  }
  let sequence = 0;
  return {
    async send(message) {
      await mkdir(config.OUTBOX_DIR, { recursive: true });
      const name = `${Date.now()}-${String(sequence++).padStart(4, '0')}.json`;
      await writeFile(join(config.OUTBOX_DIR, name), JSON.stringify(message, null, 2));
      if (config.NODE_ENV === 'development') {
        console.log(`\n[email to ${message.to}] ${message.subject}\n${message.text}\n`);
      }
    },
  };
}

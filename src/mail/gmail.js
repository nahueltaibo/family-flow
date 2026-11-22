import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

/**
 * The agent's Gmail inbox over IMAP. Handled mail is labelled agent/<status>
 * and archived, so the inbox holds only what's still to do.
 */
export function gmailInbox({ user, password, host = 'imap.gmail.com', logger = false }) {
  const connect = async () => {
    const client = new ImapFlow({ host, port: 993, secure: true, auth: { user, pass: password }, logger });
    await client.connect();
    return client;
  };
  let client = null;
  return {
    async *messages() {
      client = await connect();
      try {
        const lock = await client.getMailboxLock('INBOX');
        try {
          const uids = (await client.search({ all: true }, { uid: true })) || [];
          for (const uid of uids) {
            const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
            if (msg?.source) yield { uid, raw: msg.source };
          }
        } finally {
          lock.release();
        }
      } finally {
        await client.logout().catch(() => {});
        client = null;
      }
    },
    async file(uid, status) {
      const c = client ?? await connect();
      // Gmail labels by name; moving to All Mail archives. Found by its special-use flag, since its name follows the account's language.
      await c.messageFlagsAdd(String(uid), [`agent/${status}`], { uid: true, useLabels: true });
      const all = (await c.list()).find((box) => box.specialUse === '\\All');
      if (all) await c.messageMove(String(uid), all.path, { uid: true });
    },
  };
}

export function gmailTransport({ user, password, host = 'smtp.gmail.com' }) {
  return nodemailer.createTransport({ host, port: 465, secure: true, auth: { user, pass: password } });
}

/** Sends one plain message, like a verification code. */
export function gmailMailer(transport, from) {
  return ({ to, subject, text }) => transport.sendMail({ from, to, subject, text });
}

/** Replies from the agent's address to the verified sender, never to Reply-To, in the same thread. */
export function gmailSender(transport, from) {
  return async (msg, text) => {
    const subject = /^re:/i.test(msg.subject) ? msg.subject : `Re: ${msg.subject}`;
    await transport.sendMail({
      from,
      to: msg.from,
      subject,
      text,
      inReplyTo: msg.messageId ?? undefined,
      references: msg.messageId ? [...msg.references, msg.messageId] : undefined,
    });
  };
}

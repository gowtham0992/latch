// The home service on a real mailbox: inbox from IMAP, family messages sent as real email.
// The calendar stays the home service's own. Returns null if no mailbox is set up.
import { createHome, operatorTokenFrom, seed } from './home.mjs';
import { mailboxConfig, mailboxInbox, sendMail } from './mailbox.mjs';

export function realHome(root, { token, state = seed() } = {}) {
  const cfg = mailboxConfig(root); if (!cfg) return null;
  state.inbox = []; state.people = Object.fromEntries(Object.keys(cfg.people ?? {}).map((k) => [k, k[0].toUpperCase() + k.slice(1)]));
  const mail = mailboxInbox(cfg);
  const send = cfg.smtp ? (who, text) => sendMail({ ...cfg.smtp, user: cfg.user, pass: cfg.pass, to: cfg.people[who], subject: `A message from ${cfg.ownerName ?? 'Mum'}’s assistant`, text }) : undefined;
  return { ...createHome({ token, operatorToken: operatorTokenFrom(root), state, mail, send }), cfg, mail };
}

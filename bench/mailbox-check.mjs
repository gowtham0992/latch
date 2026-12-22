// Shows how Latch sees the real mailbox: who each recent email is from, and whether it counts
// as family mail and why. Prints no message text and never the password.
//   node bench/mailbox-check.mjs
import { mailboxConfig, mailboxInbox } from '../latch/mailbox.mjs';
const root = new URL('..', import.meta.url).pathname, cfg = mailboxConfig(root);
if (!cfg) { console.log('No mailbox set up: .openshell/mailbox.json and .openshell/mailbox.pass are needed.'); process.exit(1); }
const hide = (a) => a.replace(/^(.).*(@.*)$/, '$1…$2');
const inbox = await mailboxInbox(cfg)();
console.log(`${inbox.length} email(s) in the last ${cfg.days} day(s) for ${hide(cfg.user)}`);
for (const m of inbox) console.log(`${m.family ? 'FAMILY' : 'OTHERS'}  ${hide(m.address).padEnd(28)} ${m.subject.slice(0, 50).padEnd(50)}  (${m.sender})`);

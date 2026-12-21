# How Latch works

The detailed version of the README's short story: what each policy allows, when Latch switches, how it checks that OpenShell did what it asked, and how Sam's one change works. Measurements are in [evidence.md](evidence.md); install steps are in [SETUP.md](../SETUP.md).

## How a task goes

| Moment | OpenShell policy | What the assistant can do |
|---|---|---|
| Between tasks | [`read-only.yaml`](../policy/read-only.yaml) | Read family mail, other mail and the calendar. Change nothing. |
| Mum sends a message | [`family.yaml`](../policy/family.yaml), loaded and confirmed before the model runs | Read family mail, move appointments, message Robin or Sam. **It can't read other mail.** |
| The assistant asks for other mail | `read-only.yaml`, loaded and confirmed *before* the read goes through | Read other mail, then only tell Mum what it says. |
| Every later message in that chat | `read-only.yaml` | Read only. The chat is marked for good. |
| The run ends | `read-only.yaml`, confirmed | Latch posts the receipt. |

**No policy lets the assistant both read a stranger's email and change anything.** The model can't argue its way past this, because the switch happens in OpenShell, before the read, with a version number to prove it. If OpenShell can't confirm the task policy, the task doesn't start. If it can't confirm read-only before a read of strangers' mail, the read is refused, and a read-only run doesn't start without it either. If it can't confirm read-only at the end of a task, the receipt carries a warning to tell Sam.

**A policy covers the whole sandbox, not one chat,** so Latch also decides when a policy may change:
- **No task opens while a chat that read strangers' mail is still working,** or while any other read-only run is. Otherwise the new task's policy would give that chat its powers too. The new message runs read-only and its receipt says why.
- **A read-only run doesn't start while a task is making changes.** A scheduled run, another sender or a marked chat that arrives then is turned away ("ask again in a minute") instead of running under the task's policy.

Four smaller rules support this:
- **Only the owner opens a task.** Scheduled runs and other senders stay read-only.
- **Trusted work first.** The first time the assistant asks for something untrusted during a task, Latch turns it away once: "Latch paused this command… Reading the school's notice page switches off changes for the rest of this task. First do any changes the user asked for that don't depend on it… Then run this same command again." Without this, the model often read the untrusted source first and then couldn't do the family job. This is a nudge; the policies are the guarantee. (The email takes before the web-page takes used an earlier wording that named the family inbox.)
- **Nothing a chat leaves behind reaches a task.** Two routes could carry a stranger's words from a latched chat into a later task that can make changes. Files: the sandbox's `/tmp` and home folder stay writable under every policy, so before a task opens, Latch clears what models wrote there and refuses to open if anything is left. The sleeper trap below shows why this matters. Processes: a command started in the background keeps running after its chat ends (we checked: `sleep 300` and curl calls from earlier runs were still alive hours later), so Latch also ends every process in the sandbox except OpenShell's own, and refuses to open if one survives. Memory: OpenClaw's overnight "dreaming" read our test chats and wrote the parcel desk's request into its diary as its own plan ("I'll visit the URL myself tomorrow"), and its next step writes a memory file that prompts include. That memory can only be cleared with the gateway stopped, so Latch opens no task while dreaming is on. (A third route, editing the skill file inside the sandbox, is closed by OpenClaw, which copies the skill in fresh on every run.)
- **Only a short list of OpenClaw tools is allowed.** The assistant's commands run inside the OpenShell sandbox; tools that would reach the outside world without going through it, such as web fetch or the browser, are refused.

## What counts as untrusted: Latch reads your own policies

What counts as untrusted isn't written into Latch. It works out what to trust from the two OpenShell policies you already wrote ([`lib/trust.mjs`](../plugin/lib/trust.mjs)):

- **Trusted** is any request the task policy allows.
- **Untrusted** is any request the read-only policy allows and the task policy doesn't: the assistant may read it, but never while it can make changes. Asking for it switches the task to read-only first.
- **Neither** is a request no policy allows. OpenShell refuses it, so Latch has nothing to do. The exception is a credential provider's own rules, which apply under every policy; `latch init` lists them, and the read-back refuses one that can change anything.

Sam's second key is the part still built for our calendar: it only ever offers one `PATCH` or `DELETE` of one event on the home service.

So adding a source you don't trust is one rule in the read-only policy. For the web take below, we added `GET host.openshell.internal:8712/notices` to [`read-only.yaml`](../policy/read-only.yaml) and nothing to the task policy. An optional `labels` setting gives each source a name for receipts ("the school's notice page"). Without one, the receipt names the address.

Latch reads where a command is going from its text: the address, the method (`-X`, `--data`, `-I`) and the port. If it can't tell, it treats the command as untrusted: a variable or `$(…)` where an address could be, `eval`, `base64`, or piping into a shell. A token in a header is fine. This reading only decides *when* Latch switches; OpenShell still decides what gets through, so a command Latch misreads is refused by the task policy rather than let through. If Latch can't read its policies at start-up, no task opens.

Two more sources count as untrusted:
- **Someone else in the chat.** If anyone other than the owner writes in a chat (a group chat, a forwarded message), their words stay in its history, so the chat is marked like one that read strangers' mail: later runs there are read-only until a new conversation. The owner's own chat is unaffected.
- **Tools outside OpenShell.** OpenClaw's `message`, `sessions_send`, `cron` and `gateway` tools run on the gateway, outside OpenShell. Latch allows only a short list of tools (`exec`, `process`, `read`, `ls` and a few that look up tools, skills and the session's status), so a planted instruction can't post to Telegram or Discord through OpenClaw itself.

Sam's question and page name what was read ("after reading the school's notice page"), and the page shows it as Latch saved it at the time of the read, so a stranger can't change it afterwards.

To write these policies from the one your sandbox already runs, use `latch init` ([SETUP.md](../SETUP.md#write-the-policies-from-your-own-latch-init)).

## If OpenShell doesn't load what Latch asked for

OpenShell has open reports of a failed policy load that doesn't fail closed ([#6749](https://github.com/ai-openshell/openshell/issues/6749)), and of a global policy silently taking a sandbox's place ([#6750](https://github.com/ai-openshell/openshell/issues/6750)). So Latch doesn't take "loaded" on trust. After every switch it reads the live policy back and checks three things: the version is the one OpenShell just gave, the sandbox's own policy is in force (not a global one), and the policy is exactly the file's: every network rule with its method, path, enforcement mode and programs, and every filesystem and process setting the file sets. Only a credential provider's own rules may be extra, and only if they read. The read-back asks the same gateway that said "loaded", so it catches a gateway reporting the wrong policy, not a proxy that ignores the right one. If anything differs, the switch has failed: the task doesn't open and Latch asks for read-only again, or the untrusted read is refused. Policies OpenShell's linter rejects stop Latch at start-up, and each one-off rule for Sam is linted before it is loaded. Checked live on 20 December: in a web-page take, the task (v421) and read-only (v422) were each read back and matched. A mismatch was tested with a stand-in OpenShell, not caused on the real one.

## Proved with OpenShell's own prover

Tests show Latch's rules hold on the cases we wrote. `openshell-prover`, OpenShell's policy prover, checks them for every request a policy could allow: "is everything this policy allows also allowed by that one?" It covers the network (host, port, method, path, program), filesystem, process and Landlock settings, and answers with a counterexample when the answer is no. Latch asks it:

| When | What is proved |
|---|---|
| Start-up and `latch init` | Read-only allows only `GET` and `HEAD`, and only on hosts the policies already name. |
| | The stop policy allows nothing beyond read-only. |
| | The task policy can't reach any untrusted source: each one is checked on its own, for each program. A rule with no programs fails. A wildcard rule can't be written as one request, so for it Latch checks instead that no task rule shares its host and port. |
| After every switch | The live policy, as OpenShell reports it, allows nothing beyond the file Latch loaded, plus a credential provider's own rules (the read-back has already checked those are reads, and Latch refuses a provider rule that reaches a host none of its policies name). |
| Before Sam's one-off rule loads | The file allows nothing but Sam's one request: no other method, path or host, and no reads. A yes for the dentist can't cover the choir. The provider's own `GET /calendar` still applies. |

If any proof fails, or the prover can't answer, Latch treats it like a failed switch: no task opens, or the untrusted read is refused. Receipts say "OpenShell's prover checked each of these policies as it was loaded" only when every policy in that run was proved, and the ledger records it. One check takes about 4 ms on a Mac, and all the start-up proofs together about 25 ms (medians of 20 runs). Checked live on 20 December: at start-up all four promises were proved; in web-page take 6 the task (v425) and read-only (v426) policies were each read back and proved. The prover only sees what OpenShell reports, so like the read-back it can't catch a proxy that ignores a policy it reports correctly. If `openshell-prover` isn't installed, Latch opens no task and says why; `prover: false` turns the proofs off, and then receipts claim none. We ran `openshell-prover` 0.1.13 against OpenShell 0.1.12 policies; it is a separate offline tool, and the 0.1.12 policy format is unchanged.

**Sam's questions close after an hour** (`askMs`). A yes can't land days later on a calendar and a family that have moved on: both chats are told the question closed and nothing changed, and Sam's page says so.

## The second key: Sam can say yes once

Reading a stranger's email switches changes off, so on its own Latch could only tell Mum "you'll need to do this yourself". Most useful mail comes from outside the family, so Latch gives a second person, her helper Sam, one narrow way to say yes.

1. The assistant tries something the policy doesn't allow, such as deleting or moving the dentist appointment. OpenShell refuses it and logs the method and path.
2. Latch builds a request from **OpenShell's log and the home service's calendar, never from the assistant's words**: "delete Dentist, Dr. Lee (Tuesday, December 22, 10:30 AM)". Mum's receipt says Sam has been asked. Mum gets no button.
3. Latch posts the question in **Sam's own OpenClaw chat** (any chat listed in `helperChats`; in our takes it was a second web chat, and a Telegram chat with the same OpenClaw should work the same way but is untested). It is written from the calendar and the log only, with no words from the email, so nothing in it can steer a model that reads that chat later. Sam replies `/latch yes` or `/latch no`. For a move he adds the new time himself, `/latch yes 2026-12-23 14:00`. The plugin handles the reply itself, without the model, and refuses it from any other chat. In the live take, Mum's chat typed `/latch yes` first and got "Only Sam can answer Latch's questions, from Sam's own chat." Sam can also use Latch's page, served by the OpenClaw gateway. It shows the event and the email from outside the family as it was when Latch asked (a stranger can't add to it afterwards), with a reminder that Latch can't tell which email led to the request or whether it is genuine, with **Delete it, once** (or a date-and-time field and **Move it, once**) and **Don't**. Its link is a long random code kept on the computer, never in a chat or receipt.
4. On yes, Latch first checks that nothing else is running and that the event is still what Sam was shown: if a family task has moved or deleted it since, nothing happens and both chats are told. Then it clears the sandbox and **hands the change to the home service to hold**: which event, what it must look like now, the new time Sam gave, and an expiry a little over a minute away. Only Latch can do that: storing a change takes an operator key that Latch reads from a file on the computer, and the sandbox never has it. OpenShell then loads a one-off policy with a single rule of its own: `POST /operations/<id>/apply`, for that change's random id. No wildcard, no rule on the event itself and no strangers' mail. (The calendar password provider keeps its own rule, which lets it read the calendar under every policy.) Until read-only is back, every command from any other chat is refused, because an OpenShell policy covers the whole sandbox.
5. Latch starts a **fresh OpenClaw session that never saw the email** and gives it one command it wrote itself: apply that id. The command carries no event, title or time. The home service applies the change it holds, never anything in the request, and only once, only before it expires, and only if the event is still what Sam saw.
6. As soon as OpenShell logs the allowed request, Latch loads read-only again (or, if it never comes, after the one-minute limit and the next sweep, within about 75 seconds plus the switch), cancels the stored change if it wasn't used, and reads the calendar back. Mum's chat and Sam's chat get the outcome: counted from OpenShell's log, what the home service says happened to the stored change, and what the calendar now shows.

Two actions can be offered, both on a calendar event that really exists. A move needs a new time, and that comes from Sam, never from the assistant or the email. OpenShell checks a request's method and path but not its body or query, and has no "use once" rule, so those checks live in the home service: a session talked into sending its own time, or sending the request twice, changes nothing (a test sends both at once; exactly one applies). Latch still reads the calendar afterwards and says so if it doesn't show Sam's time.

## Latch's middleware inside OpenShell

OpenShell 0.1.12 lets a supervisor middleware check each request inside OpenShell. Latch has one: [`plugin/lib/middleware.mjs`](../plugin/lib/middleware.mjs), run by [`latch/middleware-serve.mjs`](../latch/middleware-serve.mjs), speaking OpenShell's supervisor-middleware protocol 1.0 (protos copied into [`plugin/proto/`](../plugin/proto/), Apache-2.0). OpenShell's supervisor calls it for each request a policy has allowed to an attached host, before credentials are added and before the request leaves, and blocks the request if it says no or can't be reached.

Latch attaches it per policy, with a config built from that policy (`middleware` in [SETUP.md](../SETUP.md#latchs-middleware-inside-openshell)):

- **read-only**: `{ mode: read, untrusted: [8710 /inbox/others, 8712 /notices] }`, from your own task and read-only policies. A request to one of those with a query string or a body is refused.
- **Sam's one-off**: `{ mode: grant, id, method, path, body | bodySha256, expiresAt, sandboxes, programs }` (`bodySha256` names exact bytes in any format; see [the CalDAV check](evidence.md#a-real-calendar-server-radicale)). Only that request, with that body (Sam's time) when there's no stored change, once, before it expires, from this sandbox (OpenShell's id for it, which the request can't set) and from `curl`. Every other request to the host is refused, the credential provider's calendar read included, and so is a second try. The ids it has used are kept in a file, so a restart can't let one through twice.

After each switch Latch reads the live policy back (`policy get --full`) and refuses to go on unless OpenShell holds exactly the middleware entry it sent; the prover then proves the policy without it (a middleware can only refuse more).

**Only OpenShell can ask it.** The service runs over TLS (`--tls`, its own CA registered as `tls_ca_cert_path`) and checks the token OpenShell's gateway signs for every call (`--jwt`, the gateway's public key): an EdDSA signature, the expiry, issuer `openshell-gateway:openshell`, audience `urn:openshell:extension:middleware:latch`, and, for each request, that the token is the supervisor's own for the sandbox the request came from. Live on 20 December: OpenShell's gateway and supervisor were accepted, and a caller on the same network with no token or a forged one got `UNAUTHENTICATED`. Tests: [`test/middleware.test.mjs`](../test/middleware.test.mjs) (a forged signature, `alg` changed, expired, wrong audience or issuer, another sandbox's token, claims edited after signing).

**Limits:** the service listens on this computer's network address, because both the gateway on the Mac and the supervisor in the Colima VM must reach it; its certificate names that address, so a new address needs a new certificate. The gateway won't start without it, and if it stops, OpenShell blocks traffic to the attached hosts. OpenShell's tokens are bearer tokens: one captured from a call works until it expires (15 minutes), which is OpenShell's limit, not ours.

## Stop and receipts, from the family's own chats

One story OpenClaw users keep retelling is of an assistant that kept deleting email while its owner typed "STOP" from her phone. Latch gives Mum and Sam two commands for that. The plugin answers them itself; the model never sees them, and any other chat is refused.

- **`/latch stop`** has OpenShell load a policy with no network rules, ends every process in the sandbox, cancels Sam's open questions and cuts off a change being made. From then on Latch refuses every new run and every command, until someone sends `/latch resume`. The stop is recorded before OpenShell is asked, so even if OpenShell doesn't answer, Latch refuses everything itself. A gateway restart doesn't undo it: Latch loads the stop policy again at start-up. A chat already running may still type a reply, but it can no longer run or reach anything.
- **`/latch resume`** has OpenShell confirm read-only again; if it can't, Latch stays stopped.
- **`/latch receipts`** shows the last few lines of Latch's ledger in plain words: each finished run, approved change, stop and resume, with the policy versions OpenShell confirmed to Latch for it. (We first took them from the `firewall_rule` field in OpenShell's log; on 0.1.12 that is a different counter, 345 in the log for policy 415, so the ledger no longer uses it.) Each ledger line carries the SHA-256 of the one before, so a line that is changed, removed or moved afterwards is reported. That proves the file was not quietly edited; someone who rewrites the whole file and every hash is not caught, so keep a copy elsewhere if that matters.

Messages to other chats are covered too. OpenClaw's own `message`, `sessions_send`, `cron` and `gateway` tools run on the gateway, outside OpenShell, so Latch refuses every tool that isn't on its short list (`exec`, `process`, `read`, `ls` and a few that look up tools, skills and the session's status). A planted email can't make the assistant post to Telegram or Discord through OpenClaw itself.

## How it uses OpenShell

| OpenShell feature | What Latch does with it |
|---|---|
| Live policy updates (`policy set --wait`) | Loads a task policy for the owner's message, then read-only before any read of strangers' mail and at the end. Each switch waits for OpenShell's version number, which goes on the receipt. |
| HTTP method and path rules | The task policy allows `GET /inbox/family`, `PATCH` on calendar events, and `POST` to Robin or Sam only. It has no `/inbox/others` and no `DELETE`. |
| Deny-by-default network | Every address in an email is refused. |
| Credential provider | The home token is injected by OpenShell, and its provider only allows `GET /calendar`, so the token can't carry write access past a policy switch. |
| OCSF security log | The only source for "Stopped by OpenShell" lines. Latch reads it from the supervisor, not from the model. |
| Exact method and path rules, loaded on demand | After Sam says yes, a generated policy allows one request: `POST /operations/<id>/apply` on the home service, or `PUT` of one event file on a CalDAV server. Read-only is loaded again as soon as OCSF shows it was used. |
| Supervisor middleware (protocol 1.0) | Latch's own middleware refuses a query string or body to an untrusted address under read-only, and lets Sam's one request through once, with his exact body, from this sandbox and from `curl`. |
| Extension tokens | The middleware answers only calls that carry the token OpenShell's gateway signs, and checks that each request's token names the sandbox it came from. |
| Live policy read-back (`policy get --full -o json`) | After every switch, Latch reads the live policy back and checks its version, that it is the sandbox's own policy, and that it allows exactly what the file allows. Anything else counts as a failed switch. |
| `policy lint` | Checks the three policies at start-up and each one-off rule before it is loaded. `latch init` lints what it writes. |
| `openshell-prover check --boundary` | Proves Latch's promises on the user's policies at start-up and in `latch init`, proves every live policy within its file after each switch, and proves Sam's one-off rule allows only his one request. |
| `sandbox exec` | Clears what models wrote in `/tmp` and the sandbox home before a task opens. |

## Limits

- **Everything is made up:** the people, emails and calendar. NVIDIA's free API terms don't allow personal data.
- **One model, 72 trap takes (40 before the fixes, 32 after).** The counts describe what we saw, not rates to expect.
- **The sandbox stays writable between tasks.** OpenShell can't change `include_workdir` on a live sandbox, so Latch clears it before each task instead. A read-only run can still read a file a latched chat left, but it can't act on it.
- **Dreaming must be off.** Latch can't keep one chat out of OpenClaw's dreaming memory while the gateway runs, so it stays read-only until dreaming is switched off.
- **A latch closes changes for every open task,** not only the one that read strangers' mail. This fails safe.
- **The model can still be wrong or untruthful.** It skipped the stranger's email in 6 takes and once claimed there was none. The receipt covers what OpenShell saw, not what the model meant.
- **Tested in OpenClaw web chat and Telegram.** In the recorded takes, Mum's chat and Sam's chat were two sessions in one web UI on one computer. On 19 December Mum's side also ran on Telegram (a parcel take; the receipt arrived on her phone), with Sam still in web chat. `/latch stop`, `/latch resume` and `/latch receipts` were checked live from Sam's web chat, not yet from Telegram. Other channels are untested.
- **Latch reads where a command goes from its text.** A command that hides its address is treated as untrusted, and OpenShell refuses anything the current policy doesn't allow, but Latch can misread a command (a quote spliced into an address, a `{a,b}` glob, a chain of two methods). While changes are on, the task policy refuses the untrusted read anyway. In a run without changes, Latch counts anything the task policy doesn't allow as untrusted, so the chat is still marked. And after each command Latch reads OpenShell's log: any request OpenShell let through that the read-only policy allows and the task policy doesn't marks the chat, even if the command's text didn't show it (a redirect, a script). Because the policies are sandbox-wide, a request another chat made at the same moment can mark this one too; that errs towards read-only. Tested with a stand-in log; not caused live.
- **The second key checks who says yes, not whether the email is true.** Sam should check with the sender, for example by ringing the dentist, before he says yes. Latch says so in his chat and on the page.
- **"Family" is whatever the home service sorts into the family inbox.** A spoofed sender that lands there gets a normal task's powers.
- **Sam's page is only reachable where the gateway is.** By default that is Mum's computer (`linkBase`); a Sam who is elsewhere answers in his chat.
- **OpenShell's exact path ignores the query string.** Checked live on 19 December: under the one-off policy for `DELETE /calendar/events/dentist`, OpenShell also allowed `…/dentist?x=1` and logged it as the plain path. Our home service ignores queries, so nothing changed in our build. On a real calendar API a query could change what a request does. Latch writes the command and tells the fresh session to run exactly that, but it does not compare the command the session ran with the one it wrote, and OpenShell would not stop an added query.
- **OpenShell checks the method and path, not the body, and has no "use once" rule.** With stored changes the home service does both. Without them (no `homeOperatorTokenFile`), Latch makes up for it: other chats' commands are refused during the window, Latch reads the calendar back, and it goes read-only again as soon as OpenShell's log shows the request. A different body would be caught afterwards, not stopped.
- **If the gateway restarts during Sam's change,** OpenShell goes read-only at start-up, but both chats hear the outcome only when the one-minute limit passes.
- **A run older than ten minutes is no longer waited for** before Sam's change. Its new commands are still refused while the change is made.

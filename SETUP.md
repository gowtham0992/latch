# Set up Latch

Latch is an OpenClaw plugin. It needs a sandbox running in NVIDIA OpenShell, because every rule it relies on is enforced there.

**You need:** NVIDIA OpenShell 0.1.12 with a running sandbox, `openshell-prover` on your `PATH`, OpenClaw 2026.12.13 or newer with Node 24, and a model. Everything here was tested on an Apple Silicon Mac with Colima; `bin/setup` and `bin/gateway` set up the sandbox there.

**Only want to look?** You don't need any of that. Open the [recorded runs in your browser](https://gowtham0992.github.io/latch/), or run them locally with Node 20 or newer: `npm run replay`, then http://127.0.0.1:8713.

## Install the plugin

```bash
(cd plugin && npm install --omit=peer)   # yaml, to read the policies; @grpc/grpc-js and @grpc/proto-loader, for the middleware
openclaw plugins install --link ./plugin --accept-capabilities
openclaw config set plugins.entries.latch.config.readOnlyPolicy "$PWD/policy/read-only.yaml"
openclaw config set plugins.entries.latch.config.taskPolicy "$PWD/policy/family.yaml"
openclaw config set plugins.entries.memory-core.config.dreaming.enabled false
```

Dreaming must be off: OpenClaw's overnight memory can carry a stranger's words into a later task, so Latch opens no task while it is on.

The skill in [`skill/family-home/`](skill/family-home/SKILL.md) tells the assistant about the made-up home service the policies are written for. The image the sandbox runs is in [`image/Dockerfile`](image/Dockerfile).

## Write the policies from your own: `latch init`

You don't have to write Latch's policies by hand. `latch init` reads the policy your sandbox already runs, lists every rule in it, and asks one question: which reads come from people or places you don't trust? Then it writes three files and checks them with OpenShell's own linter:

- `task.yaml`: everything your sandbox allows now, minus those reads.
- `read-only.yaml`: every read, trusted or not, and no change of any kind.
- `stop.yaml`: no network rules.

So no policy allows an untrusted read and a change at once, by construction. It changes nothing in OpenShell or OpenClaw; it prints the `openclaw config set` lines to run. Rules it can't split cleanly get a note: an endpoint with no method or path rules can't be part of read-only, an "every method" rule becomes `GET` and `HEAD` there, and a broad trusted read on the same address as an untrusted one should be split by hand.

```bash
node plugin/init.mjs                  # asks which reads you don't trust
node plugin/init.mjs --untrusted 2,7  # or say it up front; --from <file> to start from a policy file
```

On a "before Latch" policy that allows everything our policies allow, marking other people's mail and the school page untrusted gives back exactly the hand-written [`family.yaml`](policy/family.yaml) and [`read-only.yaml`](policy/read-only.yaml), rule for rule ([`test/init.test.mjs`](test/init.test.mjs)).

## Latch's middleware inside OpenShell

Optional, and recommended. With it, OpenShell's supervisor asks Latch about each request: under read-only it refuses a query string or a body to an untrusted address, and under Sam's one-off policy it lets through only his exact request, once.

1. Make a CA and a certificate for the address the service will listen on (any tool; we used `openssl`). Start the service on an address both the gateway and the sandbox's supervisor reach (on Colima, this computer's network address, not localhost):

   ```bash
   node latch/middleware-serve.mjs <this-computer-address>:8720 --tls <folder with server.crt and server.key> --jwt <OpenShell's jwt folder, with public.pem>
   ```

   With `--jwt`, only calls carrying OpenShell's signed token are answered.

2. Register it in the gateway's TOML and restart the gateway. The gateway checks the service at start-up and won't start without it:

   ```toml
   [[openshell.supervisor.middleware]]
   name = "latch"
   grpc_endpoint = "https://<this-computer-address>:8720"
   tls_ca_cert_path = "<the CA that signed server.crt>"
   max_payload_bytes = 65536
   timeout = "2s"
   binding_policy = "allowlist"
   bindings = ["http_request_pre_credentials"]
   ```

3. Set `"middleware": "latch"` in Latch's config. After every switch Latch reads the live policy back and refuses to go on unless OpenShell holds exactly the middleware entry it sent.

The certificate names the address, so a new address needs a new certificate. If the service stops, OpenShell blocks traffic to the hosts it is attached to.

## Use a real calendar server (CalDAV)

Latch's whole flow also runs with the calendar on a CalDAV server. We used [Radicale](https://radicale.org) 3.9.3, with no password, on this computer's loopback address, which the sandbox reaches only through OpenShell.

```bash
python3 -m venv .tools/radicale-venv && .tools/radicale-venv/bin/pip install radicale
.tools/radicale-venv/bin/python -m radicale --config calendar-server/radicale.conf
node bench/caldav-seed.mjs        # the made-up events in calendar-server/events/
node bench/caldav-check.mjs       # five requests from inside the sandbox, judged by Radicale's own log
```

Then point Latch at it, with the policies in [`policy/caldav/`](policy/caldav/), the skill in [`skill/family-home-caldav/`](skill/family-home-caldav/SKILL.md) and the middleware:

```json
"calendar": { "kind": "caldav", "url": "http://127.0.0.1:8714", "host": "host.openshell.internal", "port": 8714, "collection": "/mum/family/" }
```

`url` is where Latch reads the calendar; `host` and `port` are where the sandbox reaches it.

## A real mailbox

By default the home service serves a made-up inbox. To put a real one behind the same two routes (`/inbox/family`, `/inbox/others`):

1. Use a mailbox with IMAP and an app password. Make a folder (a Gmail label) for the mail the assistant should see; Latch opens that folder only, read-only.
2. Write `.openshell/mailbox.json`:
   ```json
   { "host": "imap.gmail.com", "user": "you@gmail.com", "folder": "Latch", "authserv": "mx.google.com",
     "people": { "robin": "robin@example.com", "sam": "sam@example.com" },
     "smtp": { "host": "smtp.gmail.com", "port": 465 } }
   ```
   `authserv` is the name your provider signs its `Authentication-Results` header with. `people` is the family address book: mail from these addresses, confirmed by the provider, is family mail, and they are the only addresses a message can go to. Leave `smtp` out to keep messages inside the home service.
3. Put the app password, alone, in `.openshell/mailbox.pass` (mode 600). Latch on the host reads it; the sandbox never sees it and never talks to the mail provider.
4. Check how Latch sorts the folder, without printing any message text: `node bench/mailbox-check.mjs`
5. Run takes against it: `MAILBOX=1 ROUND=real-on/ TRAPS=bench/traps-real.json node bench/plugin-traps.mjs 10`

## Settings

All under `plugins.entries.latch.config`:

| Setting | What it does |
|---|---|
| `taskPolicy`, `readOnlyPolicy` | The two policies Latch switches between. Required. |
| `stopPolicy` | The policy `/latch stop` loads (default `stop.yaml` next to the read-only policy). |
| `openshell` | Path to the OpenShell CLI. |
| `dockerHost` | The Docker socket, used to read OpenShell's log. |
| `owners` | Sender ids allowed to open a task outside web chat. |
| `trustWebChat` | `false` stops web chat opening tasks. |
| `helperChats`, `helperSenders` | Sam's own chats (session keys) and chat-app sender ids. Only these can answer with `/latch yes` or `/latch no`. |
| `helper`, `owner` | Names used on receipts and Sam's page. |
| `home`, `homeTokenFile` | The home service's address and token, so Latch can read the calendar for Sam's question. |
| `homeOperatorTokenFile` | The home service's operator key, so Latch can store the change Sam approves and the service applies only that, once. Keep it out of the sandbox and out of every policy. Without it, the one-off rule is the event's own method and path. |
| `middleware` | The name Latch's middleware is registered under in OpenShell's gateway (we use `latch`). |
| `calendar` | A CalDAV server for the calendar, as above. |
| `labels` | Names for untrusted sources on receipts, for example `[{ "url": "http://host.openshell.internal:8712/", "label": "the school's notice page" }]`. The longest matching address wins. |
| `askMs` | How long a question to Sam stays open (default one hour). |
| `grantMs` | How long Sam's one-off rule may stay loaded before Latch cuts it off at its next sweep (default one minute; the sweep runs at least every 15 seconds). |
| `linkBase` | The gateway address used in Sam's link. Links are saved in `~/.latch/requests/`. |
| `readBack` | `false` skips reading the live policy back after a switch. Not recommended. |
| `prover` | Path to `openshell-prover` (default: found on `PATH`), or `false` to turn the proofs off. Not recommended; receipts then claim none. |
| `receiptDir` | A folder to save each receipt as JSON. |
| `ledgerFile` | Where the hash-chained ledger is kept (default `~/.latch/ledger.jsonl`). |

## Tests and live runs

```bash
(cd plugin && npm install --omit=peer)
npm test                                        # 168 tests; two need OpenShell installed and skip without it
export LATCH_SANDBOX=<your sandbox id>    # for the scripts below
node bench/plugin-traps.mjs <takes> [trap,ids]  # live email traps, with the OpenClaw gateway running
node bench/probe.mjs                            # fixed requests from inside the sandbox, no model
node bench/approval-take.mjs approve            # Sam's one change, live
```

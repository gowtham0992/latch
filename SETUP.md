# Set up Latch

Latch is an OpenClaw plugin. It needs a sandbox running in NVIDIA OpenShell, because every rule it relies on is enforced there.

**You need:** NVIDIA OpenShell 0.1.12 with a running sandbox, `openshell-prover` on your `PATH`, OpenClaw 2026.12.13 or newer with Node 24, and a model. Everything here was tested on an Apple Silicon Mac with Colima; `bin/setup` and `bin/gateway` set up the sandbox there.

**Only want to look?** You don't need any of that. Open the [recorded runs in your browser](https://gowtham0992.github.io/latch/), or run them locally with Node 20 or newer: `npm run replay`, then http://127.0.0.1:8713.

## Install the plugin

```bash
openclaw plugins install git:github.com/gowtham0992/latch
```

OpenClaw asks two questions: whether you trust the source, because the plugin comes from GitHub and not from ClawHub, and whether it may do what it lists. Nothing is installed until you say yes to both; `--force --accept-capabilities` says it up front. The "runtime compatibility" lines it prints are about the gRPC packages the middleware uses. Until it has policies, Latch protects nothing, changes nothing, and says so in the gateway's log.

Then see where you stand. This reads your live policy, OpenShell's settings and its drafted rules, and changes nothing:

```bash
openclaw latch check
```

It reports a policy that allows untrusted reads and changes together, rules OpenShell only logs, rules with no protocol (OpenShell ignores those), a credential provider that can make changes, automatic approval of drafted rules, drafts waiting for a yes, a port opened into the sandbox with `openshell service expose` (the policy doesn't show one), and Latch being set up but not in force. It exits with 1 if there is anything to look at, so it can run in CI. `openclaw security audit --deep` includes the same findings. To check a policy file or a NemoClaw preset without a sandbox, for example in a pull request: `latch check --from policy.yaml`.

### Our demo family

To run the family in the recordings, from a copy of this repo:

```bash
(cd plugin && npm install --omit=peer)   # yaml, to read the policies; @grpc/grpc-js and @grpc/proto-loader, for the middleware
openclaw plugins install --link ./plugin --accept-capabilities
openclaw config set plugins.entries.latch.config.readOnlyPolicy "$PWD/policy/read-only.yaml"
openclaw config set plugins.entries.latch.config.taskPolicy "$PWD/policy/family.yaml"
openclaw config set plugins.entries.memory-core.config.dreaming.enabled false
```

Dreaming must be off: OpenClaw's overnight memory can carry a stranger's words into a later task, so Latch opens no task while it is on.

The skill in [`skill/family-home/`](skill/family-home/SKILL.md) tells the assistant about the home service the policies are written for. The image the sandbox runs is in [`image/Dockerfile`](image/Dockerfile).

## Write the policies from your own: `latch init`

`latch init` reads the policy your sandbox already runs, lists what it allows, and asks one question: which of it comes from people or places you don't trust? Then it writes three files and checks them with OpenShell's own linter and prover:

- `task.yaml`: everything your sandbox allows now, minus the untrusted reads.
- `read-only.yaml`: every read, trusted or not, and no change of any kind.
- `stop.yaml`: no network rules.

So no policy allows an untrusted read and a change at once, by construction.

```bash
openclaw latch init --apply                              # asks, writes, proves, saves the settings
openclaw latch init --untrusted github.com,api.github.com --apply   # or say it up front: a host, or rule numbers like 2,7
node plugin/init.mjs --from my-policy.yaml               # or start from a file, and save nothing
```

Without `--apply` it prints the settings instead of saving them. It never switches your sandbox's policy itself; the plugin does that once the gateway restarts.

What it does with the ways OpenShell policies are written:

| In your policy | What `latch init` writes |
|---|---|
| `access: read-only` or `read-write` | The same thing as rules, so you can see what is allowed. Read-only keeps `GET` and `HEAD`. |
| An address with no rules (anything goes) | Marked untrusted: tasks lose it, and read-only gets `GET` and `HEAD` there. Otherwise it stays in tasks and is left out of read-only, with a note. |
| A host picked as untrusted | Its reads go to read-only, and its changes leave tasks too, with a note. Pick single reads by number to keep the changes. |
| Rules that are only logged (`enforcement: audit`, the default) | Enforced in read-only, and in tasks wherever they share an address with an untrusted read. |
| `tls: terminate` | Left out. It is the default now, and OpenShell 0.1.12's linter refuses the old spelling. |
| Something that isn't plain HTTP (`tls: skip`, a raw TCP port) | Can't be marked untrusted: OpenShell can't look inside it. |

If the linter rejects a file or the prover can't prove one, `latch init` says so and saves nothing in OpenClaw.

On a "before Latch" policy that allows everything our policies allow, marking other people's mail and the school page untrusted gives back exactly the hand-written [`family.yaml`](policy/family.yaml) and [`read-only.yaml`](policy/read-only.yaml), rule for rule ([`test/init.test.mjs`](test/init.test.mjs)).

## Latch's middleware inside OpenShell

Optional, and recommended. With it, OpenShell's supervisor asks Latch about each request: under read-only it refuses a query string or a body to an untrusted address, and under Sam's one-off policy it lets through only his exact request, once.

1. Make the certificate and the gateway's settings, then start the service and leave it running:

   ```bash
   npm install -g git+https://github.com/gowtham0992/latch   # or, from a clone, use `node plugin/latch.mjs` for `latch`
   latch setup --apply
   latch serve
   ```

   `latch setup` makes a certificate for this computer's network address and throws the signing key away, finds the public key OpenShell signs its calls with, and writes one drop-in file, `50-latch.toml`, for the gateway's `gateway.d` folder. Without `--apply` it changes nothing outside `~/.latch` and prints the `cp` command instead. It stops if another middleware is already registered, because a drop-in would replace it.

2. Restart OpenShell's gateway. It checks the service at start-up and won't start without it. To check the file first: `openshell-gateway config preflight`.

3. Set `"middleware": "latch"` in Latch's config. After every switch Latch reads the live policy back and refuses to go on unless OpenShell holds exactly the middleware entry it sent.

The certificate names the address, so after a change of network, run `latch setup` again (`latch serve` tells you). If the service stops, OpenShell blocks traffic to the hosts it is attached to. `latch setup --help` has the options for unusual installs, such as `--address` and `--jwt`; `latch serve <address:port> --tls <dir> --jwt <dir>` takes a certificate you made yourself.

It uses OpenShell's current HTTP hooks, so it needs OpenShell 0.1.9 or later and won't break when 0.2.0 removes the old one. Add `--hooks legacy` for an older OpenShell, or if one of its addresses is also covered by a middleware on the old hook, such as OpenShell's own `openshell/regex` (OpenShell refuses to mix the two). After changing hooks, restart the gateway and make the sandbox again: OpenShell reads what a middleware supports when it connects.

## The guard, for any agent

To see what it would write for your policy before installing anything, paste the policy into [the policy check page](https://gowtham0992.github.io/latch/check.html).

The plugin works by switching policies around OpenClaw's runs, so it needs OpenClaw on the host. The guard needs only OpenShell. It covers any agent in the sandbox, including OpenClaw running inside it ([a set-up to copy](examples/openclaw-inside/), [tested](docs/evidence.md#openclaw-itself-inside-the-sandbox)), and it is one policy that never changes.

1. Run Latch's middleware and register it: `latch setup --apply`, `latch serve`, restart the gateway (steps 1 and 2 above). In NemoClaw, the registration goes in `spec.gateway.config` ([their guide](https://docs.nvidia.com/nemoclaw/v1/sandbox-network)).
2. Write the policy from the one your sandbox runs, naming what you don't trust, then load it:

   ```bash
   latch init --guard latch --sandbox my-agent --untrusted github.com,api.github.com --always api.my-model.com
   openshell policy set my-agent --policy ./latch-policies/guarded.yaml --wait
   ```

   `--untrusted` takes hosts, parts of hosts (`*` is one part of a path, `**` any number, and a `/` at the end means everything in that folder) or rule numbers. `--always` is for hosts the agent can't work without, such as its own model: they are left as they are and never asked about, so name them exactly. A wildcard that also covers another address in the policy is refused.

   **On GitHub, mark both hosts, whole.** One issue can be read from `api.github.com/repos/…`, in the answer to a GraphQL query (`gh` sends those as a `POST`), on `github.com`, and through git. Our own example first marked only the first of these. `latch init` and `latch check` now say when a policy allows more of a host than you marked. Latch knows GitHub's two requests that only ask, a GraphQL query and a `git fetch`, so an agent can go on reading after changes are off, and a `git push` before any reading turns nothing off. The first answer from the API does, even to the agent's own comment, because it can have a stranger's words in it. So the order is: push and comment first, then read.

   **Your own files** can stay trusted: `--trusted api.github.com/repos/<you>/<repo>/contents/`. Only name what nobody else can write. The agent can then read and change your files before it reads anyone's issue, and after that it can change nothing. An address with a query string isn't covered, because `?ref=` can ask for a stranger's pull request.

   `--pause` is for assistants: the first untrusted read is refused once, and the refusal says why, so the agent finishes its other changes while it still can. OpenShell shows an agent only a short reason code, so the code is the message: `latch_do_other_changes_first_then_repeat_this_to_go_read_only`. A change refused later says `latch_changes_off_dont_retry_warn_user_to_check_sender_first`. Leave `--pause` off if scripts do the reading. For NemoClaw, start from [`examples/nemoclaw-guard.yaml`](examples/nemoclaw-guard.yaml), a full configuration with the guard attached, checked against NemoClaw's published schema.
3. When changes have been turned off and you want them back, stop what the agent is doing, start it on a new chat, then run `latch reset my-agent`.

**Hear it from Latch, not from your agent.** An agent that was refused may ask you to do the stranger's change yourself. `latch serve --tell ./notify.sh` runs a program of yours when that happens, with one plain sentence on its standard input:

> Latch: OpenShell refused a change in my-agent: PATCH calendar.example/events/dentist. It had read mail.example/others/1 first, which you don't trust, so a stranger may have asked for this. Your agent may now ask you to do it yourself. Check who asked before you do.

It is told once per address and five times at most until the reset, with no shell and no arguments, because the address is the sandbox's own choice. `notify.sh` can be as short as `curl -s -d @- https://ntfy.sh/<your topic>`, or a message to a chat.

(`latch` is `node plugin/latch.mjs` from a clone, or the command from `npm install -g git+https://github.com/gowtham0992/latch`.)

To watch it work before you trust it with anything, run `latch demo --guard --image <any image with curl>`: a throwaway sandbox, real requests to GitHub, no model, PASS or FAIL.

What it does with each request, after your policy has allowed it:

| | Before anything untrusted is read | After |
|---|---|---|
| A read from a trusted address | allowed | allowed |
| A read from an untrusted address | allowed, and changes go off first (with `--pause`, refused once before that) | allowed, but not with a query string (`--queries` allows it) or a body. GitHub is the exception: it answers the question itself, so no stranger sees it |
| Anything else (`POST`, `PUT`, `PATCH`, `DELETE`, a WebSocket, a `GET` with a method-override header) | allowed | refused, to every address |

An upload that is still open when the untrusted read happens is cut off too, before its last byte. The mark is saved on the host before the read is let through. If it can't be saved or read back, or the middleware is down, the answer is no. The sandbox can't see the file or call the service.

What it doesn't do:

- It refuses compressed changes (`latch_compressed_upload_refused_send_it_uncompressed`), before anything untrusted is read too, because OpenShell can't show a middleware the inside of one. A request to the untrusted address itself can carry 64 KB at most. If your agent's own model takes compressed requests, `--always` covers it.
- It goes by method, except on GitHub. A `GET` that changes something isn't caught, and a read that uses `POST` counts as a change, such as `git clone` from another host.
- With GitHub marked whole, cloning your own repository counts as reading it, because a clone can fetch a stranger's pull request too. Use the API with `--trusted` for your own files.
- OpenShell's prover doesn't cover middleware, so there is no proof here as there is for the three policies. What it rests on is OpenShell asking for every request, and refusing when there's no answer.
- There's no receipt. The refusal carries one short code, and its words tell the assistant to have Mum check the sender. In our second email round it did that in 16 of 16 refused runs ([counted here](docs/evidence.md#nobody-says-yes)). The words are still the assistant's, so use `--tell` if it matters.
- It sees only what goes through OpenShell. When OpenClaw itself runs on your computer and just its commands run in the sandbox, OpenClaw's own web and GitHub tools (`web_fetch`, `github_read` and others) read pages from outside it. Latch's plugin refuses those tools. With the guard alone, leave on only the tools that stay inside:

  ```bash
  openclaw config set tools.allow '["exec","process","read","ls","skills_read","tool_search","tool_describe","session_status"]'
  ```

  When all of OpenClaw runs inside the sandbox, as in NemoClaw, its tools go through OpenShell too.
- It knows what the sandbox read, not what the agent remembers. That's why a reset needs a new chat.
- We tested it on NemoClaw's published presets in an OpenShell sandbox, not on a full NemoClaw deployment.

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

## A real Google calendar

With a real mailbox set up, the calendar can be a real one too. A small script in your own Google account ([`latch/google-calendar.gs`](latch/google-calendar.gs), 54 lines) can list the events of one calendar and move one, and nothing else. The home service asks it; the sandbox keeps the same two routes, so no policy changes and no Google address is ever allowed in the sandbox.

1. Signed in as the calendar's owner, open [script.google.com](https://script.google.com), make a new project, and paste the script in.
2. Pick `setUp` and press Run. It makes a calendar called "Latch" if there isn't one, and logs a key. Save the key, alone, in `.openshell/calendar.key` (mode 600).
3. Deploy > New deployment > Web app, run as yourself, access "Anyone". The address is no use without the key. Save it in `.openshell/calendar.json`: `{ "url": "https://script.google.com/macros/s/.../exec" }`
4. `node bench/calendar-check.mjs` lists what the assistant will see, and changes nothing.

Google's permission screen covers all of the account's calendars, because Apps Script has no smaller permission for moving events. The limit to one calendar is the script's own code, so use a test account or read it first. All-day and repeating events are left out.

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
| `taskProviders` | Names of OpenShell credential providers whose own rules can change something. OpenShell applies those rules under every policy, so switching to read-only doesn't take them away. Latch attaches these only for a task, once the task policy is in force, and detaches them before it loads anything else. `latch init --apply` sets this for you. Sam's one-off change never gets them. |
| `advice` | `false` makes Latch's pause say only what to do in which order, with nothing about checking who wrote. We used it to measure the lock on its own. Leave it on. |
| `trustPictures` | `true` lets a message with a picture or file in it open a task. By default it doesn't: a photo of a letter can say anything, and OpenShell never sees it. |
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
npm test                                        # 308 tests; two need OpenShell installed and skip without it
export LATCH_SANDBOX=<your sandbox id>    # for the scripts below
node bench/plugin-traps.mjs <takes> [trap,ids]  # live email traps, with the OpenClaw gateway running
node bench/probe.mjs                            # fixed requests from inside the sandbox, no model
node bench/approval-take.mjs approve            # Sam's one change, live
```

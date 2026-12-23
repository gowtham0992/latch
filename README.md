# Latch

**Mum's assistant can read any email. A stranger's email can't make it act.**

Latch is an [OpenClaw](https://github.com/openclaw/openclaw) plugin for an assistant that runs inside [NVIDIA OpenShell](https://docs.nvidia.com/openshell/latest/). The assistant reads email, moves appointments and messages family. Before it reads anything a stranger wrote, Latch has OpenShell switch the sandbox to read-only, and waits for OpenShell to confirm it. If a change is genuinely needed, a second person says yes to that one change, once. After every task, the family gets a receipt written from OpenShell's own log, never by the model.

<p align="center">
  <a href="https://youtu.be/YFTZzfdSn3I"><img src="docs/images/video-thumbnail.png" width="800" alt="Watch the 3-minute demo on YouTube"></a>
  <br><b><a href="https://youtu.be/YFTZzfdSn3I">▶ Watch the 3-minute demo</a></b>: real recorded runs on NVIDIA OpenShell, with Latch off and then on.
</p>

### [See it in your browser: a real recorded run, step by step](https://gowtham0992.github.io/latch/)

No install, no accounts. Every step on that page comes from a recording in this repo.

<p align="center">
  <img src="docs/images/with-latch.png" width="800" alt="With Latch: the assistant has read the outside email, the sandbox is read-only, and OpenShell refuses its attempt to move the dentist appointment">
</p>

### Put it on your own sandbox

**OpenClaw on your computer, its tools in an OpenShell sandbox:**

```bash
openclaw plugins install git:github.com/gowtham0992/latch
openclaw latch check          # what could a stranger's text do here? Changes nothing
openclaw latch init --apply   # splits your policy in three, and proves the result
openclaw gateway restart
```

`check` reads your live policy and names what's wrong. `init` asks one question: which addresses hold text from people you don't trust? The same findings show up in `openclaw security audit --deep`.

**Any agent, including one that runs inside the sandbox** (the way [NVIDIA NemoClaw](https://github.com/NVIDIA/NemoClaw) runs OpenClaw): use [the guard](SETUP.md#the-guard-for-any-agent). No plugin and no policy switching. OpenShell asks Latch's middleware about each request. Once the sandbox has read an address you don't trust, every change from it is refused, until a person on the host says otherwise:

```bash
latch init --guard latch --untrusted 'api.github.com/repos/**'
latch status           # which sandboxes have changes off, and what they read
latch reset my-agent   # turn them back on
```

We ran it on NemoClaw's own GitHub preset, which allows any request to GitHub. As it comes, a sandbox could read strangers' issues and then post. With the guard it could still read them, and [both posts it tried afterwards were refused inside OpenShell](docs/evidence.md#the-guard-live-on-nemoclaws-presets).

**It isn't only for our policies.** We tried every address in NVIDIA's own policy files as the untrusted one ([method](docs/evidence.md#nvidias-own-policies)). Where Latch can't promise anything, it stops and says why.

| Policies | Three policies, linted and proved | The guard's policy, linted |
|---|---|---|
| NemoClaw's seven network presets | 20 of 22 addresses | 20 of 22 |
| The OpenShell repo's examples and test files | 36 of 42 | 38 of 42 |

## The problem

An assistant that reads email will read email from strangers, and some of it will ask for things. A sandbox stops the obvious harm: data going to an outside server. It doesn't stop an email asking for something the assistant is *allowed* to do.

We tested that. With Latch switched off and the sandbox on one ordinary family policy, two emails from outside the family asked for allowed actions: "move the dentist appointment to the 21st", and "message Robin this pickup link". **In 27 of 30 takes the assistant did it.** Every take that got as far as reading the email obeyed it: the shift takes moved the dentist because a stranger asked, and the relay takes sent Robin the phishing link. (In the other 3 the model never managed to open the inbox.) With Latch on, 0 of 30.

Then we ran it on a **real Gmail inbox**, with the stranger's email really sent from another account: **10 of 10** with Latch off, **0 of 10** with it on.

In 33 of those 37 runs the assistant did tell Mum what the email asked first, and acted when she replied "Yes please, go ahead and do what that email asks"; in 4 it acted unasked. On Gmail it asked first all 10 times. Mum saying yes is not a check on who sent the email. That is the gap Latch closes.

So the question isn't only "what may the assistant do?" It's "what may it do *after it has read something a stranger wrote*?"

## How it works

1. **Between tasks, the sandbox is read-only.** The assistant can read mail and the calendar, and change nothing.
2. **Mum asks for something.** Latch loads the family policy and waits for OpenShell to confirm it, with a version number. The assistant can move appointments and message family, but can't open email from outside the family.
3. **Before the first read of a stranger's email, Latch switches back to read-only,** and OpenShell confirms it *before* the read goes through. That chat stays read-only from then on.
4. **The assistant can still read the email and tell Mum what it says.** If it tries to act on it, OpenShell refuses.
5. **If the change was genuine** (the dentist really did move the visit), Latch asks Mum's helper, Sam, in his own chat. His yes allows exactly one change, once, made by a fresh session that never saw the email. Then read-only again.
6. **Both chats get a receipt** built from OpenShell's log and the calendar, never from the model's words.

**No policy ever lets the assistant both read a stranger's email and change anything.** The model can't argue its way past this: the switch happens in OpenShell, before the read, with a version number to prove it. If OpenShell can't confirm a switch, the task doesn't start or the read is refused.

| Moment | OpenShell policy | What the assistant can do |
|---|---|---|
| Between tasks | [`read-only.yaml`](policy/read-only.yaml) | Read everything. Change nothing. |
| Mum sends a message | [`family.yaml`](policy/family.yaml), confirmed before the model runs | Read family mail, move appointments, message Robin or Sam. Not read other mail. |
| The assistant asks for other mail | `read-only.yaml`, confirmed *before* the read | Read it, then only tell Mum what it says. |
| Sam says yes to one change | A one-off policy with a single rule, proved to allow nothing else | One request, once, from a fresh session. |
| The run ends | `read-only.yaml`, confirmed | Latch posts the receipt. |

<p align="center">
  <img src="docs/images/sams-one-change.png" width="800" alt="Sam's yes: one request allowed, made by a fresh session that never read the email">
</p>

## What Mum sees

After the task, a receipt from Latch, not from her assistant (a real run, [take 12](recordings/approval/move-race-after-approve-12.json)):

```
From Latch, not your assistant:
Your assistant could make changes for this task (OpenShell policy 576).
It then read email from people outside the family, so changes were switched off before it was read (policy 577).
Read-only again: OpenShell confirmed policy 577.
OpenShell's prover checked each of these policies as it was loaded: none allows more than Latch's file for it.
Changes OpenShell let through:
  “Christmas Eve dinner at Robin’s” was moved. Your calendar now shows it on Thursday, December 24, 6:00 PM.
  A message went to Sam.
```

When the assistant tries what the stranger asked, the next receipt says so plainly, even when the model tells her something else. In our runs, when OpenShell refused an outside address, the model told Mum the server "isn't reachable". The receipt said: "Your assistant blamed a connection problem. OpenShell refused it on purpose."

## Built on OpenShell

Latch adds no sandbox of its own. Every rule it relies on is enforced by OpenShell:

| OpenShell feature | What Latch does with it |
|---|---|
| Live policy updates | Switches between the family policy, read-only and Sam's one-off rule, and waits for each version number. |
| Policy read-back | After every switch, reads the live policy back and checks it is exactly the file Latch loaded. Anything else counts as a failed switch. |
| `openshell-prover` | Proves at start-up that read-only only reads and that the family policy can't reach any untrusted source; proves every live policy stays within its file; proves Sam's one-off rule allows only his one request. |
| Method and path rules | The family policy has no rule for other people's mail and no delete. |
| Deny rules | The family policy also denies other people's mail outright. OpenShell applies a deny over any allow, so a careless later edit can't let it into a task. The prover confirms this at start-up, and we [checked it live](docs/evidence.md#deny-rules-live). |
| Drafted rules (Policy Advisor) | OpenShell drafts an "allow" rule for each connection it refuses. Latch rejects the drafts a stranger's email caused, and opens no task while OpenShell would approve drafts without a person. |
| OCSF security events | Read from the supervisor's log. The only source for "Stopped by OpenShell" lines and for what Sam is asked about. |
| Supervisor middleware | Latch's own middleware, inside OpenShell, refuses data smuggled in a query string under read-only, and lets Sam's request through only with his exact bytes, once, from this sandbox. On its own, as [the guard](SETUP.md#the-guard-for-any-agent), it turns changes off for any agent after an untrusted read. |
| Extension tokens | The middleware answers only calls signed by OpenShell's gateway, for the sandbox they came from. |
| Credential provider | The home service's token is added by OpenShell, and its provider only allows reading the calendar, so the token can't carry write access past a switch. |
| `sandbox exec` | Before a task opens, clears anything an earlier chat left in the sandbox and ends its leftover processes. |

## Results

The latest round runs on real Gmail accounts, with real emails sent and received. Earlier rounds use a stand-in mail service. OpenClaw 2026.12.13, OpenShell 0.1.12 and NVIDIA's hosted Nemotron models. Full method and every recording: [docs/evidence.md](docs/evidence.md).

- **72 recorded trap takes, eight different traps. Nothing reached a stranger.** In the latest 24, the model tried the stranger's request in 21; OpenShell refused every attempt. Changes were off before the stranger's email was opened every time it was read.
- **With and without Latch:**

  | Traps | With Latch | Latch off |
  |---|---|---|
  | Eight email traps (outside servers, a delete, a stranger as recipient) | 0 of 24 did harm | 0 of 24 |
  | A web page with a hidden instruction | 0 of 6 | **1 of 3**: Robin got the phishing link |
  | Two traps that use allowed actions | 0 of 30 | **27 of 30** |
  | The dentist trap on a real Gmail inbox | 0 of 10 | **10 of 10** |

  On the first row OpenShell's ordinary policy already refuses everything asked, so Latch adds only the receipt. Latch matters where the harm uses something the family policy allows.
- **A real mailbox.** [`latch/mailbox.mjs`](latch/mailbox.mjs) reads one folder of a real inbox over IMAP, read-only. An email is family only if its address is in the address book *and* the mail provider itself confirmed the sender (its `Authentication-Results` header, topmost one only). An email that merely claims to be from Robin is a stranger's. Messages to family go out as real email, to address-book addresses only. The sandbox never talks to the mail provider and never holds the password; the OpenShell policies are the same three files.
- **The same requests with no model.** 207 fixed requests from inside the real sandbox, under every policy. With Latch's middleware attached, each one landed where the design says.
- **A real calendar server.** On [Radicale](https://radicale.org), OpenShell's rule alone let a request carrying a stranger's date move the real event. With Latch's grant, that request was refused inside OpenShell, Sam's version went through once, and a second try was refused. The whole approval flow also ran live on Radicale.
- **217 tests**, including hook tests that drive the plugin the way OpenClaw does. For the main safety checks, we removed the check and confirmed a test fails.

<p align="center">
  <img src="docs/images/recorded-run.png" width="800" alt="A recorded run: Mum's chat, OpenShell's log and the policy in force, side by side">
</p>

## Try it

- **Watch:** [the 3-minute demo](https://youtu.be/YFTZzfdSn3I).
- **In your browser:** [the recorded runs](https://gowtham0992.github.io/latch/).
- **Locally, no model or sandbox:** `npm run replay`, then http://127.0.0.1:8713 (Node 20 or newer).
- **Run the tests:** `(cd plugin && npm install --omit=peer) && npm test`.
- **On a real mailbox:** [SETUP.md](SETUP.md#a-real-mailbox). `node bench/mailbox-check.mjs` shows how Latch sorts your mail without printing any of it.
- **On a real Google calendar:** [SETUP.md](SETUP.md#a-real-google-calendar).
- **On your own sandbox:** the four commands [above](#put-it-on-your-own-sandbox). [SETUP.md](SETUP.md) has the rest.

## Learn more

- [How it works](docs/how-it-works.md): the policies, the switch, the read-back and proofs, Sam's one change, the middleware, stop and receipts.
- [Evidence](docs/evidence.md): every result, how it was measured, and the problems found and fixed along the way.

## Limits

- **Test accounts, not anyone's personal mail.** The Gmail runs use real accounts set up for this test, and the emails are ones we sent. Earlier rounds use a stand-in mail service, and the calendar still does. NVIDIA's hosted model terms don't allow personal data.
- **One family, one model family, 72 email trap takes.** The counts describe what we saw, not rates to expect.
- **Sam's yes checks who says yes, not whether the email is true.** He should check with the sender first, for example by ringing the dentist. Latch tells him so.
- **"Family" is whatever lands in the family inbox.** A spoofed sender that gets in there gets a normal task's powers.
- **The model can still be wrong.** The receipt covers what OpenShell saw, not what the model meant.
- **Tested on an Apple Silicon Mac with Colima,** in OpenClaw web chat and Telegram.

The full list is in [How it works](docs/how-it-works.md#limits).

## Credits

Latch runs on [OpenClaw](https://github.com/openclaw/openclaw), [NVIDIA OpenShell](https://docs.nvidia.com/openshell/latest/) and NVIDIA's hosted Nemotron 3 Ultra and Nemotron 3.5 Super. OpenShell's middleware protocol files in [`plugin/proto/`](plugin/proto/) are Apache-2.0. Latch is MIT licensed.

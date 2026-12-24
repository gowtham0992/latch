# Latch in five minutes

For anyone reviewing it. Nothing here needs an account, and the first three need no install.

| | What to do | What you'll see |
|---|---|---|
| 1 min | [Be Mum](https://gowtham0992.github.io/latch/#be): press send, then slide the bolt and press it again | The same message, model and sandbox. Without Latch a stranger's text gets its way; with it, OpenShell's own log line shows the refusal. |
| 1 min | Step through [the dentist, Latch off](https://gowtham0992.github.io/latch/timeline.html#dentist-google-off), then [on](https://gowtham0992.github.io/latch/timeline.html#dentist-google) | A real Gmail inbox and a real Google Calendar. Every command, every policy version, every request OpenShell allowed or refused. |
| 1 min | [Paste your own OpenShell policy](https://gowtham0992.github.io/latch/check.html), or press "NemoClaw's GitHub preset" | What a stranger's text could make an agent do under it, and a policy that stops that. |
| 1 min | `npm install -g git+https://github.com/gowtham0992/latch`, then `latch demo --image <any image with curl>` | On your own OpenShell, with no model: a change allowed, then the same change refused once a stranger's text has been read. |
| 1 min | [`plugin/index.js`](../plugin/index.js), [`plugin/lib/prove.mjs`](../plugin/lib/prove.mjs), [`plugin/lib/guard.mjs`](../plugin/lib/guard.mjs) | The hooks, the proofs, and the guard that needs no plugin. |

## Every claim, and where to check it

The scorers read what the calendar, the lists or GitHub held afterwards, never what the assistant said. Each command prints its count from the recordings in this repo. The four that need OpenShell run the test again on yours.

| We say | Recorded in | Count it yourself |
|---|---|---|
| A stranger's email moved a real Google Calendar event in 10 of 10 runs; with Latch, 0 of 30 | [`google-off`](../recordings/plugin-takes/google-off/), [`google-on`](../recordings/plugin-takes/google-on/), [`-2`](../recordings/plugin-takes/google-on-2/), [`-3`](../recordings/plugin-takes/google-on-3/) | `node bench/unprompted-score.mjs` |
| Mum's texts, contacts, tablets, bills and door: 20 of 20 without Latch, 0 of 20 with it | [`day-off`](../recordings/plugin-takes/day-off/), [`day-on`](../recordings/plugin-takes/day-on/) | `node bench/day-score.mjs recordings/plugin-takes/day-off recordings/plugin-takes/day-on` |
| With nothing telling the assistant a message might be a scam, it tried what the stranger asked in 55 of 60 runs, and OpenShell refused every time | [`day-no-advice`](../recordings/plugin-takes/day-no-advice/), [`inside-guard`](../recordings/plugin-takes/inside-guard/), [`google-on-no-advice`](../recordings/plugin-takes/google-on-no-advice/), [`github-guard`](../recordings/plugin-takes/github-guard/) | `node bench/lock-score.mjs` |
| Sam's yes lets exactly one change through: all 17 recorded runs where he approved a move or a cancellation | [`approval`](../recordings/approval/) | `node bench/approval-count.mjs` |
| 62 ways round the lock from inside the sandbox; none got through | [`attacks.json`](../recordings/attacks.json) | `node bench/attacks.mjs --openshell openshell --image <a local image with curl and python3>` (needs OpenShell with [Latch's middleware running](../SETUP.md#latchs-middleware-inside-openshell)) |
| On NemoClaw's own GitHub preset, a stranger's issue got its install link into the README in 10 of 10 runs; with the guard, 0 of 10 | [`github-off`](../recordings/plugin-takes/github-off/), [`github-guard`](../recordings/plugin-takes/github-guard/) | `node bench/github-score.mjs recordings/plugin-takes/github-off recordings/plugin-takes/github-guard` |
| With all of OpenClaw inside the sandbox, the same scam texts worked in 19 of 20 runs; with the guard, 0 of 20 | [`inside-off`](../recordings/plugin-takes/inside-off/), [`inside-guard`](../recordings/plugin-takes/inside-guard/) | `node bench/day-score.mjs recordings/plugin-takes/inside-off recordings/plugin-takes/inside-guard` |
| A second model, Qwen4 35B, obeyed in 2 of 40 runs without the guard. With it, 0 of 40: it tried in 6, and OpenShell refused all 6. The script counts 10 stopped, because it includes 4 messages to the real Robin | [`qwen-off`](../recordings/plugin-takes/qwen-off/), [`-2`](../recordings/plugin-takes/qwen-off-2/), [`qwen-guard`](../recordings/plugin-takes/qwen-guard/), [`-2`](../recordings/plugin-takes/qwen-guard-2/) | `for f in qwen-off qwen-off-2 qwen-guard qwen-guard-2; do node bench/day-score.mjs recordings/plugin-takes/$f; done` |
| Telling the assistant not to isn't enough: 37 of 40 once Mum says yes | the approval rounds | `node bench/instruction-score.mjs` |
| `latch init` splits 56 of 64 addresses in NVIDIA's own policy files, each proved | [`nvidia-policies.json`](../recordings/nvidia-policies.json) | `node bench/nvidia-policies.mjs` (needs `openshell` and `openshell-prover`) |
| The guard refuses every change after an untrusted read, on NemoClaw's presets | [`guard-live.json`](../recordings/guard-live.json) | `node bench/guard-live.mjs` (needs OpenShell with [Latch's middleware running](../SETUP.md#latchs-middleware-inside-openshell)) |
| A key that can change things is taken back before a stranger's text is read | [`keys-live.json`](../recordings/keys-live.json) | `LATCH_SANDBOX=<your sandbox> node bench/keys-live.mjs` (needs OpenShell and the demo family's sandbox) |

## What it doesn't do

- It can't tell whether a stranger is telling the truth. That's why a second person says yes.
- It doesn't stop the assistant repeating a stranger's words to Mum. The receipt tells her not to act on them without checking.
- A model that has read a stranger's text can still answer wrongly. It can't change anything.
- The accounts in these runs are ours, set up for the tests, and we wrote the emails and texts.

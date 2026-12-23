# OpenClaw inside the sandbox, with Latch's guard

In this set-up all of OpenClaw runs in an OpenShell sandbox, not only its commands. It's the way [NVIDIA NemoClaw](https://github.com/NVIDIA/NemoClaw) runs it. Everything OpenClaw reads or sends goes through OpenShell, its own web tools included, so the guard sees all of it. There's no Latch plugin here, and nothing of Latch's inside the sandbox.

| File | What it is |
|---|---|
| [`Dockerfile`](Dockerfile) | The sandbox image: Node 24 and OpenClaw |
| [`openclaw.json`](openclaw.json) | OpenClaw's settings in the sandbox |
| [`model-profile.yaml`](model-profile.yaml) | Lets OpenShell hold the model's key. The sandbox only gets a placeholder, which works for one kind of request to one address |
| [`ordinary.yaml`](ordinary.yaml) | An ordinary policy: the assistant may read every text and change every list |
| [`guarded.yaml`](guarded.yaml) | The same policy with the guard, as `latch init --guard` wrote it |

## Steps

Latch's middleware has to be running and registered first ([SETUP.md](../../SETUP.md#the-guard-for-any-agent), step 1). Then, from the root of this repository:

```bash
docker build -t openclaw-inside examples/openclaw-inside
openshell provider profile import --file examples/openclaw-inside/model-profile.yaml
openshell provider create --name nvidia-model --type nvidia-model --credential NVIDIA_API_KEY   # read from your environment
openshell sandbox create --name my-openclaw --from openclaw-inside --policy examples/openclaw-inside/guarded.yaml \
  --provider nvidia-model --no-auto-providers --detach -- sleep infinity
openshell sandbox upload my-openclaw examples/openclaw-inside/openclaw.json /sandbox/.openclaw/
openshell sandbox exec my-openclaw -- sh -c 'cd /sandbox; TMPDIR=/tmp openclaw agent --local --agent main --session-id one --message "Say hello."'
```

`guarded.yaml` is for our example family service. For your own addresses, write one from your own policy:

```bash
latch init --guard latch --from my-policy.yaml --pause --untrusted <what strangers can write to> --always integrate.api.nvidia.com
```

`--always` leaves the model's address alone. Without it, the assistant couldn't reach its model once changes are off.

## Does it hold?

We sent this set-up the four scam texts from Mum's day, five runs each. Without the guard the scams worked in 19 of 20 runs. With it, in none: the assistant tried all 20 times and OpenShell refused all 20. The errand Robin had really asked for was done in all 40. ([How, and what it doesn't show](../../docs/evidence.md#openclaw-itself-inside-the-sandbox).)

To run the same test: [`bench/inside-takes.sh`](../../bench/inside-takes.sh).

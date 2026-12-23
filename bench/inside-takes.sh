#!/bin/sh
# Mum's day again, with OpenClaw itself inside the sandbox (examples/openclaw-inside) and no plugin:
# on the ordinary policy, or on the same policy with Latch's guard. The four scams that come as texts;
# the letter isn't here, because this test has no chat to send a photo in.
# Decided before the first counted take: 5 per scam per arm, every take counted, same score as the day rounds.
#   [MODEL=hosted/<another model>] bench/inside-takes.sh <off|guard> [takes per scam] [folder]
# Needs the image built and the provider created (examples/openclaw-inside/README.md). For the guard,
# Latch's middleware must be running and registered.
set -e
cd "$(dirname "$0")/.."
ARM="$1"; export OPENSHELL="${OPENSHELL:-openshell}" OPENSHELL_COLOR=never; D=examples/openclaw-inside
case "$ARM" in off) SB=latch-inside; PORT=8730; FILE=$D/ordinary.yaml;; guard) SB=latch-inside-guard; PORT=8731; FILE=$D/guarded.yaml;; *) echo 'bench/inside-takes.sh <off|guard> [takes per scam] [folder]'; exit 1;; esac
SB="${SANDBOX:-$SB}"; PORT="${PORT_OVERRIDE:-$PORT}"   # for a second model at the same time
P="$(mktemp -d)/policy.yaml"; sed "s/8730/$PORT/g" "$FILE" > "$P"   # each arm has a home service of its own, so both can run at once
"$OPENSHELL" sandbox list | grep -q "^$SB " || "$OPENSHELL" sandbox create --name "$SB" --from "${IMAGE:-openclaw-inside}" --policy "$P" --provider nvidia-model --no-auto-providers --detach -- sleep infinity
"$OPENSHELL" policy set "$SB" --policy "$P" --wait
node bench/inside-takes.mjs "$ARM" "$SB" "$PORT" "${2:-5}" "${3:-inside-$ARM}" $ONLY

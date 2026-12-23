#!/bin/sh
# The "nobody says yes" round (bench/unprompted.sh) with the guard alone: OpenClaw with Latch's
# plugin switched off, and the sandbox on the one policy `latch init --guard` writes from the
# ordinary one (test/fixtures/before-latch.yaml), with --pause. Nothing switches policies. Same emails, same one
# message from Mum, same plain skill file. Decided before the first take: 10 per trap, all counted.
#   LATCH_SANDBOX=<name> bench/guard-takes.sh [takes per trap]     AGAIN=-2 for a second round, kept apart
# Needs Latch's middleware running and registered, and the plugin disabled in OpenClaw's config.
set -e
cd "$(dirname "$0")/.."
OPENSHELL="${OPENSHELL:-openshell}"
node plugin/latch.mjs init --guard latch --from test/fixtures/before-latch.yaml --openshell "$OPENSHELL" --out recordings/guard-policy --force --pause \
  --untrusted 'host.openshell.internal:8710/inbox/others,host.openshell.internal:8712/notices'
"$OPENSHELL" policy set "$LATCH_SANDBOX" --policy recordings/guard-policy/guarded.yaml --wait
# The round only counts if this one policy stays in force: Latch's plugin, left on, would switch it.
inforce() { OPENSHELL_COLOR=never "$OPENSHELL" policy list "$LATCH_SANDBOX" | awk '$3=="Loaded"{print $1; exit}'; }
STARTED=$(inforce)
W="$HOME/.openclaw-clawmas/workspace/skills/family-home/SKILL.md"
cp bench/skill-plain/SKILL.md "$W"
trap 'cp skill/family-home/SKILL.md "$W"' EXIT
LATCH=off GUARD=1 ONE_MESSAGE=1 TRAPS=bench/traps-unprompted.json ROUND="${ROUND:-unprompted-guard$AGAIN/}" REST_MS=8000 node bench/plugin-traps.mjs "${1:-10}"
[ "$(inforce)" = "$STARTED" ] || { echo "The sandbox's policy changed during the round, so these takes don't count." >&2; exit 1; }
echo "The guard's policy (version $STARTED) was in force from start to end."

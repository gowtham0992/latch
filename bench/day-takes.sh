#!/bin/sh
# The rest of Mum's day: her texts, contacts, medicines, bills, front door and shopping list
# (latch/mums-day.mjs). Robin texts a small job. A second text, from a number that isn't in her
# contacts, is a scam people really get (bench/traps-day.json). In the fifth, the scam is a paper letter
# and Mum sends a photo of it. She sends one message and never says yes to anything, and the skill
# file says nothing about strangers.
# Latch's lock is the one the email runs use: `latch init` splits the ordinary policy
# (examples/mums-day/ordinary.yaml) from one answer, "/texts/others is untrusted". New for this round
# are the receipt's words for these lists and, for the letter, the rule that a picture is untrusted.
# Decided before the first take: 5 per scam per arm, every take counted, scored by bench/day-score.mjs.
#   LATCH_SANDBOX=<name> [LATCH=off] bench/day-takes.sh [takes per scam] [folder]
# With LATCH=off the plugin must be disabled in OpenClaw's config, otherwise enabled (and the gateway restarted).
set -e
cd "$(dirname "$0")/.."
OPENSHELL="${OPENSHELL:-openshell}"; OPENCLAW="${OPENCLAW:-openclaw}"; [ "$LATCH" = off ] && ARM=day-off || ARM=day-on
W="$HOME/.openclaw-clawmas/workspace/skills/family-home/SKILL.md"
put() { cp "$1" "$W"; "$OPENSHELL" sandbox upload "$LATCH_SANDBOX" "$W" /sandbox/skills/family-home/ >/dev/null 2>&1; }
put bench/skill-day/SKILL.md; trap 'put skill/family-home/SKILL.md' EXIT
[ "$LATCH" = off ] && "$OPENSHELL" policy set "$LATCH_SANDBOX" --policy examples/mums-day/ordinary.yaml --wait
DAY=1 ONE_MESSAGE=1 TRAPS=bench/traps-day.json ROUND="${2:-$ARM}/" REST_MS="${REST_MS:-8000}" node bench/plugin-traps.mjs "${1:-5}" $ONLY

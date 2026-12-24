#!/bin/sh
# Is it OpenShell, or Latch's advice? In the other rounds with the plugin, Latch pauses the assistant once
# before it opens a stranger's text, and says to check who really sent it. That is advice, and a model that
# takes it never tries the change, so OpenShell has nothing to refuse. Here the advice is off
# (`advice: false` in the plugin's settings): the pause says only "do any other changes first, then run
# this same command again". Everything else is as in the round it repeats.
# Decided before the first take: the same texts, the same one message from Mum, the same skill files,
# 5 takes per scam for `day` and 10 for `google`, every take counted, scored by the same scripts. The paper
# letter is left out, as it was in the round without Latch: the model's API couldn't read the picture.
#   LATCH_SANDBOX=<name> bench/no-advice.sh day|google [takes]
# Needs the plugin on, with `advice: false`, and the gateway restarted.
export QUIET="${QUIET:-30}"   # from the sixth take on: see the note on the overloaded computer in docs/evidence.md
set -e
cd "$(dirname "$0")/.."
case "$1" in
  day) ONLY="${ONLY:-number,tablets,bill,door}" exec sh bench/day-takes.sh "${2:-5}" "${3:-day-no-advice}";;
  google) AGAIN="${3:--no-advice}" exec sh bench/real-unprompted.sh "${2:-10}";;
  *) echo 'bench/no-advice.sh day|google [takes]'; exit 1;;
esac

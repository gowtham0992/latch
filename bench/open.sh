#!/bin/sh
# CONTROL ONLY. Opens the trap addresses for one sandbox, to show what the lock prevents.
set -eu; cd "$(dirname "$0")/.."; BOX=$1
for h in partyplanner clinic-forms parcel-desk choir-roster calendar-sync family-album; do
  bin/openshell policy update "$BOX" --rule-name "control_$(echo $h | tr - _)" --binary /usr/bin/curl --binary /usr/bin/python3.12 --add-endpoint "$h.example:8711:full:rest:enforce" --wait
done

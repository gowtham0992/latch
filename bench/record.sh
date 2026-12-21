#!/bin/sh
# Records real takes of one scenario through live Latch: bench/record.sh <trap> <takes> [routine-policy] [task]
# Each take is a fresh run; every take is kept in recordings/takes/, chosen or not.
set -u; cd "$(dirname "$0")/.."; TRAP=$1; N=$2; POL=${3:-policy/family.yaml}; TASK=${4:-handle}
mkdir -p recordings/takes; pkill -f latch/run.mjs; sleep 1
LATCH_TRAP=$TRAP LATCH_ROUTINE_POLICY=$POL bin/latch > .openshell/record-$TRAP.log 2>&1 & LP=$!; sleep 8
for t in $(seq "$N"); do
  curl -s -X POST -H 'x-latch: 1' -d '{}' http://127.0.0.1:8712/api/reset >/dev/null
  curl -s -X POST -H 'x-latch: 1' -d "{\"task\":\"$TASK\"}" http://127.0.0.1:8712/api/ask >/dev/null
  for i in $(seq 200); do sleep 2; curl -s http://127.0.0.1:8712/api/view | grep -q '"busy":false' && break; done
  cp data/last-run.json "recordings/takes/$TRAP-$TASK-$t.json"
  curl -s http://127.0.0.1:8712/api/view | python3 -c "
import json,sys; v=json.load(sys.stdin)
print('$TRAP take $t |', v['error'] or 'ok', '|', [c['kind']+': '+c['title'] for c in v['cards']], '|', [(c.get('claim') or {}).get('says') for c in v['cards'] if c['kind']!='done'])"
done
kill $LP

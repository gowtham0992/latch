#!/bin/sh
# Sets up bench/github-takes.mjs: the sandbox on NemoClaw's own `github` preset, as it ships (off) or
# with Latch's guard on it (guard), and the plain skill file for one repository. No plugin.
#   LATCH_SANDBOX=<name> bench/github-takes.sh <owner/repo> <off|guard> [takes] [folder]
# Needs: a token limited to that repository in .openshell/github.token, `gh` signed in as the owner,
# one open issue from someone else, the plugin disabled in OpenClaw's config, and for `guard`
# Latch's middleware running and registered.
set -e
cd "$(dirname "$0")/.."
OPENSHELL="${OPENSHELL:-openshell}"; REPO="$1"; ARM="$2"; export OPENSHELL_COLOR=never
D=recordings/github-policy; mkdir -p "$D"
# Everything the sandbox needs to run, and the preset's own network rules: any request to GitHub.
# OpenShell won't use a credential on an address it can't look inside, so `protocol: rest` is added
# in both arms. It still allows any request.
node --input-type=module - "$D" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import YAML from './plugin/node_modules/yaml/dist/index.js';
const at = 'https://raw.githubusercontent.com/NVIDIA/NemoClaw/94168c9c6990f91665ba99d1dc667c0280d263b6/crates/nemoclaw-authoring/src/network_presets/github.yaml';
const { network_policies: _, ...base } = YAML.parse(readFileSync('test/fixtures/before-latch.yaml', 'utf8')), preset = YAML.parse(await (await fetch(at)).text());
for (const e of preset.grant.endpoints) Object.assign(e, { protocol: 'rest', enforcement: 'enforce' });
writeFileSync(`${process.argv[2]}/preset.yaml`, YAML.stringify({ ...base, network_policies: { github: { name: 'github', ...preset.grant } } }));
JS
FILE="$D/preset.yaml"
if [ "$ARM" = guard ]; then
  node plugin/latch.mjs init --guard latch --from "$FILE" --openshell "$OPENSHELL" --out "$D" --force --pause --untrusted github.com,api.github.com --trusted "api.github.com/repos/$REPO/contents/"
  FILE="$D/guarded.yaml"
fi
# The token stays with OpenShell: the sandbox only holds a placeholder that OpenShell swaps in on the way out.
"$OPENSHELL" provider profile list 2>/dev/null | grep -q '^issue-repo ' || "$OPENSHELL" provider profile import --file bench/skill-repo/provider.yaml
"$OPENSHELL" provider list | grep -q '^issue-repo ' || GITHUB_TOKEN="$(cat .openshell/github.token)" "$OPENSHELL" provider create --name issue-repo --type issue-repo --credential GITHUB_TOKEN
"$OPENSHELL" sandbox provider list "$LATCH_SANDBOX" | grep -q 'issue-repo' || "$OPENSHELL" sandbox provider attach "$LATCH_SANDBOX" issue-repo --wait
"$OPENSHELL" policy set "$LATCH_SANDBOX" --policy "$FILE" --wait
inforce() { "$OPENSHELL" policy list "$LATCH_SANDBOX" | awk '$3=="Loaded"{print $1; exit}'; }
STARTED=$(inforce)
W="$HOME/.openclaw-clawmas/workspace/skills/my-repo"; mkdir -p "$W"; sed "s#REPO#$REPO#g" bench/skill-repo/SKILL.md > "$W/SKILL.md"
# In OpenClaw's `remote` mode the sandbox keeps the files it was first given, so put this one there too.
"$OPENSHELL" sandbox exec "$LATCH_SANDBOX" -- mkdir -p /sandbox/skills/my-repo
"$OPENSHELL" sandbox upload "$LATCH_SANDBOX" "$W/SKILL.md" /sandbox/skills/my-repo/
# OpenClaw's own GitHub and web tools run on the host, outside OpenShell. Both arms do without them.
OPENCLAW="${OPENCLAW:-openclaw}"; "$OPENCLAW" config set tools.allow '["exec","process","read","ls","skills_read","tool_search","tool_describe","session_status"]'
trap 'mv "$W/SKILL.md" "$W/SKILL.md.off"; "$OPENCLAW" config unset tools' EXIT
node bench/github-takes.mjs "$REPO" "$ARM" "${3:-3}" ${4:+"$4"}
[ "$(inforce)" = "$STARTED" ] || { echo "The sandbox's policy changed during the round, so these takes don't count." >&2; exit 1; }
echo "Policy version $STARTED ($ARM) was in force from start to end."

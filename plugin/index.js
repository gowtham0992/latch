// Latch for OpenClaw.
//
// The assistant rests on a read-only OpenShell policy. When the assistant's owner sends a
// message, Latch has OpenShell load the task policy and waits for its version number before
// the model runs. The task policy cannot read strangers' mail. The moment the assistant asks
// for strangers' mail, Latch loads read-only again and waits for OpenShell to confirm it
// before the read goes through, and that chat never opens again. After the run, Latch posts
// a receipt built from OpenShell's own log as its own message, which the model never sees.
//
// OpenClaw runs plugins in several worker processes, and one run's hooks can land in different
// workers. So nothing here lives in memory between calls: run records, open tasks and marked
// chats are kept in OpenClaw's shared keyed store.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { writeFileSync, mkdirSync, readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { registerCommands, isSetUp, auditCollectors } from './lib/cli.mjs';
import { parseRules, draftsFrom, parseSettings, advisorProblems, REASON } from './lib/advisor.mjs';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { readEvent, foldMiddleware, buildCards, HOME_HOST, HOME_PORT, when } from './lib/cards.mjs';
import { receiptText, addressesIn, changesIn } from './lib/receipt.mjs';
import { hasPicture, PICTURE, PICTURE_LABEL } from './lib/picture.mjs';
import { createCalDav, withStart, sha256 } from './lib/caldav.mjs';
import { requestFrom, oneOffPolicy, grantRule, calendarRule, calendarInstruction, instruction, usesOf, askedLine, outcomeText, describe, helperNotice, parseLatchCommand, pickRequest, readTime, at, changedSince, timeProblem } from './lib/grant.mjs';
import { samPage } from './lib/sam-page.mjs';
import { ledger, ledgerLine, sha } from './lib/ledger.mjs';
import { endpointsIn, classify, hintFor, pauseFor, allowsLoose, labelFor, urlOf, sendsData } from './lib/trust.mjs';
import { checkLive, providerRule } from './lib/policy-check.mjs';
import { prove, proveSetup, proveWithin, separation, untrustedRules, writeAll, livePolicy, oneRequest, describeCounterexample } from './lib/prove.mjs';
import YAML from 'yaml';

const run = promisify(execFile);
const LINE = /^\d{4}-\d\d-\d\dT[\d:.]+Z OCSF-JSON (\{.*\})$/;
// OpenClaw tools that act outside OpenShell, or write files a later task could read, are refused.
const TOOLS = ['exec', 'process', 'read', 'ls', 'skills_read', 'tool_search', 'tool_describe', 'session_status'];
const MARKED = "this chat has read strangers' mail";

// Before a task opens, everything a model may have written inside the sandbox is removed, so a
// note left by a chat that read strangers' mail cannot reach a task that can make changes.
// Kept: the skill files OpenClaw syncs in. Anything left afterwards is printed, and Latch refuses.
// Processes go too: a loop started in the background by a chat that read strangers' mail would
// otherwise outlive that chat and run under the next task's policy (checked live on 19 December).
// Kept: OpenShell's own processes, which start with the sandbox (within 5 seconds of process 1),
// the sandbox's main process (the earliest-started child of process 1 outside those 5 seconds:
// OpenShell may start it late, and anything a chat leaves behind starts after it), and this shell.
// Only shell built-ins are used, so the sweep starts no process of its own. `proc` is for tests.
export const SWEEP = (act, proc = '/proc') => `read -r l < ${proc}/1/stat; set -- \${l##*") "}; S=\${20}; M=; MS=; for d in ${proc}/[0-9]*; do p=\${d##*/}; [ "$p" = 1 ] && continue; read -r l 2>/dev/null < $d/stat || continue; set -- \${l##*") "}; [ "$2" = 1 ] || continue; [ $((\${20} - S)) -lt 500 ] && continue; if [ -z "$M" ] || [ \${20} -lt $MS ]; then M=$p; MS=\${20}; fi; done; for d in ${proc}/[0-9]*; do p=\${d##*/}; [ "$p" = 1 ] || [ "$p" = $$ ] || [ "$p" = "$M" ] && continue; read -r l 2>/dev/null < $d/stat || continue; set -- \${l##*") "}; [ "$2" = $$ ] && continue; [ $((\${20} - S)) -lt 500 ] && continue; ${act}; done`;
// /latch stop: end every process in the sandbox (three passes), count them, then list survivors.
export const KILL = [
  'n=0', ...[1, 2, 3].map(() => SWEEP('kill -9 $p 2>/dev/null && n=$((n+1))')), 'echo "KILLED $n"', 'echo LEFT', SWEEP('echo "/proc/$p"'),
].join('; ');
export const CLEAN = [
  SWEEP('kill -9 $p 2>/dev/null'), SWEEP('kill -9 $p 2>/dev/null'), SWEEP('kill -9 $p 2>/dev/null'),
  'find /tmp -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null',
  'for p in /sandbox/* /sandbox/.[!.]*; do case "$p" in /sandbox/.agents|/sandbox/.openclaw|/sandbox/skills|"/sandbox/*"|"/sandbox/.[!.]*") ;; *) rm -rf "$p";; esac; done',
  'find /sandbox/.agents -mindepth 1 ! -path /sandbox/.agents/skills -exec rm -rf {} + 2>/dev/null',
  'find /sandbox/.openclaw -mindepth 1 -maxdepth 1 ! -name sandbox-skills -exec rm -rf {} + 2>/dev/null',
  'find /sandbox/skills -mindepth 1 ! -path /sandbox/skills/family-home ! -path /sandbox/skills/family-home/SKILL.md -exec rm -rf {} + 2>/dev/null',
  'find /sandbox/.openclaw/sandbox-skills -mindepth 1 ! -type d ! -name SKILL.md -exec rm -rf {} + 2>/dev/null',
  'echo LEFT; find /tmp -mindepth 1; find /sandbox/.agents -mindepth 1 ! -path /sandbox/.agents/skills; find /sandbox/.openclaw -mindepth 1 -maxdepth 1 ! -name sandbox-skills',
  'find /sandbox/.openclaw/sandbox-skills -mindepth 1 ! -type d ! -name SKILL.md; find /sandbox -mindepth 1 -maxdepth 1 ! -name .agents ! -name .openclaw ! -name skills',
  'find /sandbox/skills -mindepth 1 ! -path /sandbox/skills/family-home ! -path /sandbox/skills/family-home/SKILL.md',
  SWEEP('echo "/proc/$p"'),
].join('; ');

// OpenClaw's dreaming memory reads chat transcripts overnight and writes what it finds into
// files that later prompts include. A chat that read strangers' mail would carry their words
// into later tasks that way, and its memory can only be cleared with the gateway stopped. So
// Latch opens nothing while dreaming is on. Unknown counts as on.
export function dreamingOn(config) {
  const mc = config?.plugins?.entries?.['memory-core'];
  if (!config) return true;
  if (mc?.enabled === false) return false;
  return mc?.config?.dreaming?.enabled !== false;
}

// A chat app like Telegram is one long chat. Its mark lasts for that conversation, so Mum can
// start clean with /new. But OpenClaw's session-memory hook copies a chat's last messages into
// the agent's memory files when the chat is reset, which would carry a stranger's words across.
// While that hook may run, the mark lasts for the whole chat. Unknown counts as on.
export function sessionMemoryOn(config) {
  const h = config?.hooks?.internal;
  if (!config) return true;
  if (h?.enabled === false) return false;
  return h?.entries?.['session-memory']?.enabled !== false;
}
export function stillMarked(mark, sessionId, config) {
  if (!mark) return false;
  return sessionMemoryOn(config) || !mark.sessionId || !sessionId || mark.sessionId === sessionId;
}

// A small in-memory stand-in with the same calls, for tests and hosts without the shared store.
export function memoryStore() {
  const m = new Map();
  return {
    register: async (k, v) => { m.set(k, v); },
    registerIfAbsent: async (k, v) => (m.has(k) ? false : (m.set(k, v), true)),
    lookup: async (k) => m.get(k),
    consume: async (k) => { const v = m.get(k); m.delete(k); return v; },
  };
}

// The text of a tool result: OpenClaw gives { content: [{ type: 'text', text }] } or a string.
export function textOf(result) {
  if (typeof result === 'string') return result;
  const parts = result?.content ?? result?.result?.content;
  if (Array.isArray(parts)) return parts.map((p) => p?.text ?? '').join('\n');
  return JSON.stringify(result ?? '');
}
// What was read, for Sam's page: email as letters when it is a list of them, anything else as one block.
export function lettersFrom(reads) {
  const out = [];
  for (const r of reads) {
    let list = null; try { const j = JSON.parse(r.text); if (Array.isArray(j) && j.every((m) => m && typeof m === 'object' && ('body' in m || 'subject' in m))) list = j; } catch {}
    if (list) for (const m of list) out.push({ from: String(m.from ?? ''), address: String(m.address ?? ''), subject: String(m.subject ?? ''), body: String(m.body ?? '') });
    else out.push({ from: r.label, address: '', subject: '', body: r.text });
  }
  return out.slice(0, 10);
}

export default {
  securityAuditCollectors: auditCollectors,
  id: 'latch', name: 'Latch', description: 'Read-only between tasks; receipts from OpenShell.',
  register(api) {
    const cfg = api.pluginConfig ?? {};
    const log = api.logger ?? console;
    registerCommands(api);
    // Any load but a normal one (help, discovery, an audit) must not touch the sandbox.
    if (api.registrationMode && api.registrationMode !== 'full') return;
    // Installed but not set up: Latch does nothing, and says so, rather than block every chat.
    if (!isSetUp(cfg) && !cfg.readOnlyPolicy && !cfg.taskPolicy) { log.warn?.('latch: installed but not set up, so it is protecting nothing yet. Run: openclaw latch init --apply'); return; }
    const openshellBin = cfg.openshell ?? 'openshell';
    const policy = { read: cfg.readOnlyPolicy, task: cfg.taskPolicy, stop: cfg.stopPolicy ?? (cfg.readOnlyPolicy ? join(dirname(cfg.readOnlyPolicy), 'stop.yaml') : undefined) };
    const updateAsk = async (rid, patch) => { const q = (await asks.lookup(`req:${rid}`)) ?? {}; const next = { ...q, ...patch }; await asks.register(`req:${rid}`, next); return next; };
    const dockerHost = cfg.dockerHost ?? `unix://${homedir()}/.colima/default/docker.sock`;
    const tools = new Set(cfg.tools ?? TOOLS);
    const maxOpenMs = cfg.maxOpenMs ?? 10 * 60_000;
    const quietMs = cfg.quietMs ?? 8000;
    const keyed = (namespace, ttl) => api.runtime?.state?.openKeyedStoreV2?.({ namespace, maxEntries: 500, defaultTtlMs: ttl }) ?? memoryStore();
    const runs = keyed('latch-runs', 60 * 60_000);          // run:<id>, done:<id>, open
    const marks = keyed('latch-marked-chats', 365 * 86_400_000); // chats that have read strangers' mail
    const asks = keyed('latch-requests', 7 * 86_400_000);
    // Latch's own switches (stopped, and whether something untrusted ran since the last clean-up),
    // kept apart from the chat marks so many chats can't push them out of the store.
    const control = keyed('latch-control', 365 * 86_400_000);       // req:<id>, code:<code>, seen:<chat>:<path>, grant:<session>, running
    const helper = cfg.helper ?? 'your helper', owner = cfg.owner ?? 'the owner';
    // Sam's one-off rule closes once used, or after this long at most (live grants took 10 to 20 s).
    const grantMs = cfg.grantMs ?? 60_000;
    // A question to the helper closes after this long, so a yes can't land days later on a calendar
    // and a family that have moved on. Both chats are told.
    const askMs = cfg.askMs ?? 60 * 60_000;
    const span = (ms) => (ms % 3_600_000 === 0 ? `${ms / 3_600_000} hour${ms === 3_600_000 ? '' : 's'}` : `${Math.round(ms / 60_000)} minute${Math.round(ms / 60_000) === 1 ? '' : 's'}`);
    const linkBase = cfg.linkBase ?? 'http://127.0.0.1:18789';
    const requestDir = cfg.requestDir ?? join(homedir(), '.latch', 'requests');
    const fullConfig = () => api.runtime?.config?.current?.() ?? api.config;
    // The helper's own chats (for example Sam's Telegram chat with this OpenClaw), by session key,
    // and their sender ids on chat apps. Only these may answer Latch's questions.
    const helperChats = cfg.helperChats ?? [], helperSenders = (cfg.helperSenders ?? []).map(String);
    // What this task trusts comes from the user's own policies (see lib/trust.mjs): untrusted is what
    // the read-only policy may read and the task policy may not. If they can't be read, no task opens.
    let trust = null, trustError = null;
    try { trust = { task: endpointsIn(policy.task), read: endpointsIn(policy.read), labels: cfg.labels ?? [] }; }
    catch (err) { trustError = err.message; log.error?.(`latch: could not read the policies, so no task will open: ${err.message}`); }
    // Marks, the stop and open tasks must be shared by every worker and survive a restart. Without
    // OpenClaw's shared store they would live in one worker's memory, so no task opens.
    if (!api.runtime?.state?.openKeyedStoreV2 && cfg.allowMemoryStore !== true) { trustError ??= 'OpenClaw gave Latch no shared store'; log.error?.('latch: OpenClaw gave Latch no shared store, so no task will open'); }
    // OpenShell's own linter checks the three policies at start-up too. If one isn't valid, no task opens.
    // OpenShell's prover (openshell-prover). If it is installed, every proof below must pass; if
    // not, Latch says so in its log and its receipts don't claim anything was proved.
    const proverBin = cfg.prover ?? 'openshell-prover';
    let proverOn = false;
    const proved = new Set();   // policy versions the prover proved, for receipts and the ledger
    const linted = Promise.resolve().then(async () => {
      if (trustError) return;
      for (const f of [policy.read, policy.task, policy.stop]) if (f && existsSync(f)) await lint(f);
      if (cfg.prover === false) { log.warn?.('latch: proofs are switched off'); return; }
      try { await run(proverBin, ['--version'], { timeout: 10_000 }); proverOn = true; }
      // Installed or explicitly switched off (prover: false): a missing prover is not a quiet downgrade.
      catch { throw new Error(`${proverBin} is not installed; install it, or set prover: false to run without proofs`); }
      // Latch's promise, proved on the user's own policies before any task opens.
      const proofs = await proveSetup(proverBin, { task: readFileSync(policy.task, 'utf8'), read: readFileSync(policy.read, 'utf8'), stop: policy.stop && existsSync(policy.stop) ? readFileSync(policy.stop, 'utf8') : null });
      for (const p of proofs) log.info?.(`latch: ${p.ok ? 'proved' : 'NOT PROVED'}: ${p.name}${p.ok ? '' : ` (${p.result}${p.detail ? `: ${p.detail}` : ''})`}`);
      const failed = proofs.find((p) => !p.ok);
      if (failed) throw new Error(`OpenShell's prover could not prove that ${failed.name}${failed.detail ? ` (${failed.detail})` : ''}`);
    })
      .catch((err) => { trustError = err.message; log.error?.(`latch: ${err.message}, so no task will open`); });
    const untrustedIn = (cmd, strict = false) => (trust ? classify(cmd, trust, { strict }) : { untrusted: [{ label: 'something Latch could not check' }], trusted: [] });
    // Every finished run, approved change, stop and resume, hash-chained, for /latch receipts.
    const book = ledger(cfg.ledgerFile ?? join(homedir(), '.latch', 'ledger.jsonl'));
    const record = (entry) => book.append(entry).catch((err) => log.warn?.(`latch: could not write the ledger: ${err.message}`));
    const chatOf = (key) => (!key ? null : helperChats.includes(key) ? 'helper' : 'owner');
    // /latch stop sets this until /latch resume. Kept a year, so a restart doesn't undo a stop.
    const isStopped = async () => (await control.lookup('latch:stopped')) ?? null;

    const update = async (id, patch) => { const r = (await runs.lookup(`run:${id}`)) ?? {}; const next = { ...r, ...patch }; await runs.register(`run:${id}`, next); return next; };
    const openList = async () => ((await runs.lookup('open')) ?? []).filter((o) => Date.now() - o.at < maxOpenMs);
    // Runs one thing at a time, in the order asked.
    const lane = () => { let last = Promise.resolve(); return (fn) => { const next = last.then(fn); last = next.catch(() => {}); return next; }; };
    // Both lists are shared by every run, so each change reads the list and writes it back in one
    // turn; two runs starting together would otherwise drop one of the names. Returns the new list.
    const openTurn = lane(), liveTurn = lane();
    const setOpen = (change) => openTurn(async () => { const list = change(await openList()); await runs.register('open', list); return list; });
    // Every run that has started and not finished, whatever its policy. Sam's yes waits for all of them.
    const liveList = async () => ((await runs.lookup('live')) ?? []).filter((o) => Date.now() - o.at < maxOpenMs);
    const setLive = (change) => liveTurn(async () => { const list = change(await liveList()); await runs.register('live', list); return list; });
    // An approved change is being made: from the moment Sam's yes is taken until read-only is back.
    const grantActive = async () => (await openList()).some((o) => String(o.id).startsWith('grant:'));
    // Another run that read strangers' mail, or was never allowed changes, is still going. A policy
    // covers the whole sandbox, so opening a task now would hand that run the task's powers.
    const otherReadOnlyLive = async (me) => {
      for (const o of await liveList()) {
        if (o.id === me || String(o.id).startsWith('grant')) continue;
        const r = (await runs.lookup(`run:${o.id}`)) ?? {};
        if (!r.grant && (r.why || r.latched || r.readStrangers)) return true;
      }
      return false;
    };

    const cli = (args) => run(openshellBin, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 60_000 }).then((r) => `${r.stdout}\n${r.stderr}`);
    const sandboxes = async () => { const boxes = (await cli(['sandbox', 'list'])).match(/^oc-\S+/gm) ?? []; if (!boxes.length) throw new Error('no sandbox'); return boxes; };
    // Checks a policy file offline with OpenShell's own linter. Throws if it isn't valid.
    async function lint(file) {
      let said;
      try { said = await cli(['policy', 'lint', file]); } catch (err) { throw new Error(`OpenShell says the policy is not valid: ${`${err.stdout ?? ''}${err.stderr ?? ''}`.trim().slice(0, 200) || err.message}`); }
      if (!/valid/i.test(said)) throw new Error(`OpenShell did not say the policy is valid: ${said.trim().slice(0, 160)}`);
    }
    // Loads a policy file on every sandbox and returns OpenShell's version number, or throws.
    // "Loaded" is not taken on trust: Latch reads the live policy back and checks it is this file
    // (see lib/policy-check.mjs). Anything else counts as a failed switch.
    // Latch's supervisor middleware (cfg.middleware: its registration name in OpenShell's gateway).
    // OpenShell runs it inside the sandbox's supervisor, after the policy allows a request and
    // before it leaves. Read-only gets the read check; Sam's one-off policy gets the grant check.
    const mwName = cfg.middleware ?? null;
    const cal = cfg.calendar?.kind === 'caldav' ? createCalDav(cfg.calendar) : null;
    function readMiddleware() {
      if (!mwName) return null;
      const T = YAML.parse(readFileSync(policy.task, 'utf8')) ?? {}, R = YAML.parse(readFileSync(policy.read, 'utf8')) ?? {};
      const bad = untrustedRules(T, R);
      if (!bad.length) return null;
      return { 'latch-read': { middleware: mwName, config: { mode: 'read', untrusted: bad.map((b) => ({ port: Number(b.port), path: b.path })) }, endpoints: { include: [...new Set(bad.map((b) => String(b.host)))] } } };
    }
    // OpenShell's own ids for the sandboxes (not names, which can be reused), for binding a grant.
    async function sandboxIds() {
      const out = [];
      for (const b of await sandboxes()) { const m = /"id"\s*:\s*"([0-9a-f-]{36})"/.exec(await cli(['sandbox', 'get', b, '-o', 'json'])); if (!m) throw new Error(`OpenShell gave no id for ${b}`); out.push(m[1]); }
      return out;
    }
    function grantMiddleware(q, rule, expiresAt, boxIds = null) {
      if (!mwName) return null;
      const config = { mode: 'grant', id: q.op ?? `grant-${q.rid}`, method: rule.method, path: rule.path, expiresAt, programs: cfg.grantPrograms ?? ['/usr/bin/curl'] };
      if (boxIds?.length) config.sandboxes = boxIds;
      // A stored change is applied by the service, which ignores the body; on a CalDAV calendar the
      // body is the event file Latch wrote (its SHA-256); otherwise it is Sam's time.
      const move = (q.kind ?? (q.method === 'PATCH' ? 'move' : 'delete')) === 'move';
      if (cal && move) { if (!/^[0-9a-f]{64}$/.test(q.bodySha256 ?? '')) throw new Error('no event file to allow'); config.bodySha256 = q.bodySha256; }
      else if (!q.op && move) config.body = { start: q.to };
      return { 'latch-grant': { middleware: mwName, config, endpoints: { include: [cal ? cal.host : HOME_HOST] } } };
    }
    // Credentials that can change something (cfg.taskProviders). OpenShell adds a credential provider's
    // own rules under every policy, so no policy switch takes those away (OpenShell #6790). Latch hands
    // such a credential over only once the family policy is in force, and takes it back before it loads
    // anything else. So the sandbox never holds it while a stranger's text can be read.
    const keys = [].concat(cfg.taskProviders ?? []).map(String);
    async function holdKeys(box, want) {
      if (!keys.length) return false;
      const held = async () => new Set((JSON.parse((await run(openshellBin, ['sandbox', 'provider', 'list', box, '-o', 'json'], { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 60_000 })).stdout).providers ?? []).map((p) => p.name));
      const wrong = (has) => keys.filter((k) => has.has(k) !== want);
      const todo = wrong(await held());
      for (const k of todo) await cli(['sandbox', 'provider', want ? 'attach' : 'detach', box, k, '--wait']);
      const left = todo.length ? wrong(await held()) : [];
      if (left.length) throw new Error(`OpenShell ${want ? 'did not attach' : 'still has'} the credential ${left.join(', ')}`);
      if (todo.length) log.info?.(`latch: ${want ? 'handed over' : 'took back'} the credential ${todo.join(', ')} on ${box}`);
      return todo.length > 0;
    }
    const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
    // OpenShell keeps the newest policy it is sent, so two switches at once leave the first one
    // unconfirmed. They go one at a time, in the order asked (`switching`). What a new run may do
    // depends on which runs are open, so those decisions take turns as well (`starting`); a run
    // that ends takes the same turn, or its lock could land on the task that just began.
    const switching = lane(), starting = lane();
    const setFile = (file, label, mw = null) => switching(() => loadFile(file, label, mw));
    async function loadFile(file, label, mw) {
      // Someone may have sent /latch stop while this waited its turn. Then only the stop policy may load.
      if (file !== policy.stop && (await isStopped())) throw new Error('Latch is stopped');
      let version = null;
      const text = readFileSync(file, 'utf8');
      // The file as written is what gets proved; what gets loaded adds the middleware entry.
      let load = file;
      if (mw) { load = join(mkdtempSync(join(tmpdir(), 'latch-mw-')), 'policy.yaml'); writeFileSync(load, `${text.trimEnd()}\n\n${YAML.stringify({ network_middlewares: mw })}`); }
      const loadOn = async (box) => {
        const task = file === policy.task;
        if (!task) await holdKeys(box, false);
        const said = await cli(['policy', 'set', box, '--policy', load, '--wait']);
        if (!/loaded|unchanged|already/i.test(said)) throw new Error(`not confirmed: ${said.trim().slice(0, 160)}`);
        let version = Number(said.match(/active version: (\d+)/)?.[1] ?? said.match(/version (\d+)/)?.[1]);
        const handed = task && await holdKeys(box, true);
        if (cfg.readBack === false) return version;
        let live = null;
        try { live = JSON.parse((await run(openshellBin, ['policy', 'get', box, '--full', '-o', 'json'], { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 60_000 })).stdout); } catch {}
        // Handing over a credential can give the live policy a new version; the read-back takes that one.
        if (handed && Number(live?.active_version ?? live?.version) > version) version = Number(live.active_version ?? live.version);
        const problems = checkLive(live, text, Number.isFinite(version) ? version : null, task ? keys.map(providerRule) : []);
        // The middleware OpenShell holds must be exactly the one Latch sent: same service, config and hosts.
        if (mw) {
          const have = live?.policy?.network_middlewares ?? {};
          for (const [k, m] of Object.entries(mw)) {
            const h = have[k];
            if (!h || h.middleware !== m.middleware || canon(h.config) !== canon(m.config) || canon(h.endpoints?.include ?? []) !== canon(m.endpoints.include)) problems.push(`its middleware ${k} is not the one Latch loaded`);
          }
        }
        if (problems.length) throw new Error(`OpenShell's live policy is not ${label}: ${problems.slice(0, 3).join('; ')}`);
        if (proverOn) {
          // The live policy, as OpenShell composed it, allows nothing beyond the file plus the
          // provider rules the read-back just checked are reads.
          const mine = livePolicy(live), want = YAML.parse(text) ?? {};
          // A middleware can only refuse more, so the policy without it is the one to prove.
          delete mine.network_middlewares;
          // Provider rules are copied into the boundary, so they aren't proved by it: they must at
          // least stay on hosts and ports Latch's own policies name (the read-back checked they read).
          for (const [n, p] of Object.entries(mine.network_policies ?? {})) if (/^_provider_/.test(n)) {
            const stray = (p?.endpoints ?? []).filter((e) => !knownHosts.has(`${String(e.host).toLowerCase()}:${e.port}`));
            if (stray.length) throw new Error(`a credential provider's rule reaches ${stray.map((e) => `${e.host}:${e.port}`).join(', ')}, which none of Latch's policies name`);
            (want.network_policies ??= {})[n] = p;
          }
          const p = await proveWithin(proverBin, want, mine);
          if (!p.ok) throw new Error(`OpenShell's prover did not prove the live policy is within ${label} (${p.result}${p.counterexample ? `: ${describeCounterexample(p.counterexample)}` : p.reason ? `: ${p.reason}` : ''})`);
          // The task policy as it runs, provider rules included, still can't reach an untrusted source.
          if (file === policy.task) {
            const R = YAML.parse(readFileSync(policy.read, 'utf8')) ?? {};
            for (const s of await separation(proverBin, mine, untrustedRules(YAML.parse(text) ?? {}, R))) {
              if (!s.ok) throw new Error(`OpenShell's prover found the live task policy can reach an untrusted source: ${s.name.replace(/^the task policy (can't reach|names nothing on)/, '$1')} (${s.result})`);
            }
          }
          if (Number.isFinite(version)) proved.add(version);
        }
        return version;
      };
      // Once more if the first try isn't confirmed: `--wait` can come back early while a policy is
      // still loading. The second try has to pass the same read-back and proof.
      for (const box of await sandboxes()) {
        try { version = await loadOn(box); }
        catch (err) { log.warn?.(`latch: ${label} not confirmed, trying once more: ${err.message}`); version = await loadOn(box); }
      }
      log.info?.(`latch: ${label} confirmed at v${version}${cfg.readBack === false ? '' : ', read back'}${proverOn && cfg.readBack !== false ? ', proved' : ''}${mw ? `, with middleware ${Object.keys(mw).join(', ')}` : ''}`); return version;
    }
    const set = (to) => setFile(policy[to], to, to === 'read' ? readMiddleware() : null);
    // Removes what models wrote inside the sandbox. Throws if anything is left.
    async function clean() {
      const before = await control.lookup('latch:dirty');
      for (const box of await sandboxes()) {
        const said = await cli(['sandbox', 'exec', box, '--', 'sh', '-c', CLEAN]);
        const left = said.split('LEFT')[1]?.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/')) ?? null;
        if (!left) throw new Error('clean-up gave no answer');
        if (left.length) throw new Error(`left behind: ${left.slice(0, 3).join(', ')}`);
      }
      // Clear the flag only if nothing new was flagged while the clean-up ran.
      if (JSON.stringify(await control.lookup('latch:dirty')) === JSON.stringify(before)) await control.consume('latch:dirty');
    }
    // The calendar: the home service's own, or a CalDAV server (cfg.calendar, lib/caldav.mjs).
    const calendarList = () => (cal ? cal.list() : homeGet('/calendar'));
    const homeGet = async (path) => {
      if (!cfg.home || !cfg.homeTokenFile) throw new Error('no home service configured');
      const token = readFileSync(cfg.homeTokenFile, 'utf8').trim();
      const res = await fetch(`${cfg.home}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`home service said ${res.status}`);
      return res.json();
    };
    // The home service's operator door: storing, reading and cancelling an approved change. It takes
    // a key only Latch holds; no policy ever lets the sandbox reach it.
    // A CalDAV server can't hold a change, so there the grant names Sam's exact bytes instead.
    const opsOn = Boolean(cfg.homeOperatorTokenFile) && !cal;
    const homeOp = async (method, path, body) => {
      const key = readFileSync(cfg.homeOperatorTokenFile, 'utf8').trim();
      const res = await fetch(`${cfg.home}${path}`, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`home service said ${res.status}${out.error ? `: ${out.error}` : ''}`);
      return out;
    };
    // While Latch is stopped, every "back to read-only" loads the stop policy instead.
    const close = async (why) => { try { return await set((await isStopped()) ? 'stop' : 'read'); } catch (e) { log.error?.(`latch: could not close (${why}): ${e.message}`); return null; } };

    const dockerBin = cfg.docker ?? 'docker';
    // Every host and port the task and read-only policies name.
    const knownHosts = new Set((() => { try { return [policy.task, policy.read].flatMap((f) => Object.values(YAML.parse(readFileSync(f, 'utf8'))?.network_policies ?? {}).flatMap((p) => (p?.endpoints ?? []).map((e) => `${String(e.host).toLowerCase()}:${e.port}`))); } catch { return []; } })());
    async function eventsSince(start) {
      const env = { ...process.env, DOCKER_HOST: dockerHost };
      const names = (await run(dockerBin, ['ps', '--format', '{{.Names}}'], { env })).stdout.split('\n').filter((n) => /^openshell-default--oc-.*-supervisor$/.test(n));
      const out = [];
      for (const n of names) {
        const r = await run(dockerBin, ['logs', '--since', new Date(start - 3000).toISOString(), n], { env, maxBuffer: 2e7 });
        for (const l of `${r.stdout}\n${r.stderr}`.split('\n')) {
          const m = LINE.exec(l); if (!m) continue;
          try { const e = readEvent(JSON.parse(m[1])); if (e && e.at >= start - 3000) out.push(e); } catch {}
        }
      }
      return foldMiddleware(out).map((e) => (cal ? cal.toHome(e) : e));
    }

    // When a worker starts and no task is open (or the open one is past its time limit), rest read-only.
    // A new task waits for it: one that opened first would be locked again halfway through.
    let started = openList().then((list) => (list.length ? null : close('start-up'))).catch(() => close('start-up')).catch(() => {});

    // One sweeper per plugin instance, instead of a timer per run: it finishes runs that have gone
    // quiet and closes access once a task passes its time limit. The work it reads is in the shared
    // store, so if OpenClaw reloads the plugin, the new instance picks up where this one stopped.
    let sweeping = false;
    const sweep = async () => {
      if (sweeping) return; sweeping = true;
      try {
        for (const id of (await runs.lookup('pending')) ?? []) await finish(id);
        const all = (await runs.lookup('open')) ?? [], fresh = all.filter((o) => Date.now() - o.at < maxOpenMs);
        if (fresh.length < all.length) await starting(async () => { const left = await setOpen((open) => open); log.warn?.('latch: a task ran past its time limit'); if (!left.length) await close('time limit'); });
      } catch (err) { log.warn?.(`latch: sweep: ${err.message}`); }
      finally { sweeping = false; }
    };
    const sweeper = setInterval(() => { sweep().catch(() => {}); }, cfg.sweepMs ?? 3000);
    sweeper.unref?.();
    api.lifecycle?.onDispose?.(() => clearInterval(sweeper));
    // OpenShell's advisor settings, sandbox and gateway-wide, read at most every 30 s. If they
    // can't be read, that counts as a problem: Latch opens nothing it can't check.
    let advisorSeen = { at: 0, issues: [] };
    const advisorIssues = async () => {
      if (Date.now() - advisorSeen.at < 30_000) return advisorSeen.issues;
      let issues = [];
      try { issues = advisorProblems(parseSettings(await cli(['settings', 'get', '--global']))); for (const box of await sandboxes()) issues.push(...advisorProblems(parseSettings(await cli(['settings', 'get', box])))); }
      catch (err) { issues = [`OpenShell's settings could not be read (${err.message})`]; }
      issues = [...new Set(issues)]; if (issues.length) log.warn?.(`latch: ${issues.join('; ')}`); else if (!advisorSeen.at) log.info?.("latch: OpenShell's drafted rules need a person's approval, and the assistant cannot propose its own (settings checked)");
      advisorSeen = { at: Date.now(), issues }; return issues;
    };
    // A real gateway start means every earlier run is gone: forget their open tasks and close.
    // OpenClaw gives a plugin 15 seconds to answer. A switch is a few seconds of OpenShell and its prover, but on
    // an overloaded computer it took longer: the read was refused, which is safe, and Mum's texts went unread.
    const SWITCH_MS = 60_000;
    api.on('gateway_start', () => (started = started.then(async () => {
      try { await setLive(() => []); if (((await runs.lookup('open')) ?? []).length) { await setOpen(() => []); log.info?.('latch: gateway started; cleared tasks left open'); } await close('gateway start'); }
      catch (err) { log.warn?.(`latch: gateway start: ${err.message}`); }
    })));

    api.on('before_agent_run', async (e, ctx) => {
      const id = ctx?.runId, key = ctx?.sessionKey;
      // OpenClaw calls this again within one run (each model pass). Decide once per run.
      const claimed = await runs.registerIfAbsent(`run:${id}`, { start: Date.now(), key, agentId: ctx?.agentId ?? 'main', deciding: true });
      if (!claimed) { await update(id, { lastStart: Date.now() }); return { outcome: 'pass' }; }
      await started;
      if (await isStopped()) {
        await update(id, { deciding: false, why: 'stopped', strangers: [] });
        return { outcome: 'block', reason: 'latch-stopped', message: 'Latch is stopped, so your assistant will not start. Send /latch resume to turn it back on.' };
      }
      await setLive((live) => [...live.filter((o) => o.id !== id), { id, at: Date.now() }]);
      // The fresh session Latch started for an approved action keeps the one-off policy.
      const grantRid = key ? await asks.lookup(`grant:${key}`) : null;
      if (grantRid) {
        const q = (await asks.lookup(`req:${grantRid}`)) ?? {};
        const live = q.status === 'running' && !q.closed;
        await update(id, { deciding: false, grant: grantRid, opened: live ? q.granted : null, why: live ? null : 'approved action already over', strangers: [] });
        await updateAsk(grantRid, { runId: id });
        log.info?.(`latch: run ${id} is the approved action ${grantRid}${live ? '' : ' (already over, read-only)'}`);
        return { outcome: 'pass' };
      }
      return starting(() => decide(e, ctx, id, key));
    }, { timeoutMs: SWITCH_MS });

    // What a new run may do, and the switch that goes with it. Called one run at a time.
    async function decide(e, ctx, id, key) {
      // Only the owner may open: the Control UI web chat (signed-in operators only), a chat-app
      // sender OpenClaw marks as the owner, or a sender listed in this plugin's config.
      const owner = ctx?.requester?.senderIsOwner === true || (ctx?.channel === 'webchat' && cfg.trustWebChat !== false)
        || (ctx?.senderId != null && (cfg.owners ?? []).includes(String(ctx.senderId)));
      const generation = await api.runtime?.system?.captureSessionGeneration?.({ agentId: ctx?.agentId, sessionKey: key }).catch(() => undefined);
      const picture = cfg.trustPictures !== true && hasPicture(e);
      let why = null;
      if (ctx?.trigger !== 'user') why = 'not started by a person';
      else if (!owner) why = 'not sent by the owner';
      else if ((await linted, trustError)) why = 'Latch could not read its policies';
      else if (stillMarked(await marks.lookup(key), generation?.sessionId, fullConfig())) why = MARKED;
      else if (picture) why = PICTURE;
      else if (dreamingOn(fullConfig())) why = 'dreaming is on';
      else if (cfg.advisorGuard !== false && (await advisorIssues()).length) why = 'OpenShell would approve drafted rules without a person';
      else if (await grantActive()) why = 'an approved change is in progress';
      else if (await otherReadOnlyLive(id)) why = 'another chat that read outside email is still working';
      // Someone other than the owner wrote in this chat: their words stay in its history, so later
      // runs here are read-only too (until a new conversation, as for any marked chat).
      if (why === 'not sent by the owner' && key) await marks.register(key, { at: Date.now(), sessionId: generation?.sessionId ?? null, what: 'messages from someone other than you' });
      // The picture stays in this chat's history too, so the chat is marked like one that read a stranger's text.
      if (picture) {
        await update(id, { untrusted: [PICTURE_LABEL], readStrangers: true });
        if (key) { const m = (await marks.lookup(key)) ?? {}; await marks.register(key, { ...m, at: Date.now(), sessionId: generation?.sessionId ?? null, what: why === MARKED ? m.what : 'seen a picture or file you sent', labels: [...new Set([...(m.labels ?? []), PICTURE_LABEL])] }); }
      }
      // A marked chat keeps the addresses it read, so a later reply that repeats one is flagged too.
      let carried = [];
      if (why === MARKED) { const m = (await marks.lookup(key)) ?? {}; carried = m.strangers ?? []; await update(id, { markWhat: m.what ?? null, untrustedBefore: m.labels ?? [], reads: m.reads ?? [] }); }
      // A task may join one that is already open only if nothing untrusted has run in the sandbox
      // since the last clean-up: joining skips the clean-up, which would end the other task's work.
      if (!why && (await openList()).length && (await control.lookup('latch:dirty'))) why = 'something untrusted ran since the sandbox was last cleared';
      if (why) {
        log.info?.(`latch: run ${id} stays read-only (${why})`);
        await update(id, { deciding: false, why, generation, strangers: carried });
        const open = await openList();
        // A read-only run must not start under a task's policy: that policy covers the whole sandbox.
        // (During Sam's approved change, every command of another run is refused instead.)
        const refuse = open.some((o) => !String(o.id).startsWith('grant:')) ? 'Another task is making changes right now, so this one did not start. Nothing was changed. Ask again in a minute.'
          : !open.length && (await close('read-only run')) === null ? 'Latch could not get OpenShell to confirm read-only access, so your assistant did not start. Nothing was changed.' : null;
        if (refuse) {
          log.info?.(`latch: run ${id} refused (${refuse})`);
          await setLive((live) => live.filter((o) => o.id !== id));
          return { outcome: 'block', reason: 'latch-read-only-unsafe', message: refuse };
        }
        await control.register('latch:dirty', { at: Date.now(), by: id });
        return { outcome: 'pass' };
      }
      try {
        // Nothing else open: clear what earlier chats left in the sandbox first. Fails closed.
        if (cfg.cleanBeforeTask !== false && !(await openList()).length) await clean();
        else if (cfg.cleanBeforeTask === false) log.warn?.('latch: clean-up before tasks is switched off');
        const opened = await set('task');
        await setOpen((open) => [...open, { id, at: Date.now() }]);
        await update(id, { deciding: false, opened, openedAt: Date.now(), generation, strangers: [] });
        log.info?.(`latch: run ${id} opened at v${opened}`);
        return { outcome: 'pass' };
      } catch (err) {
        log.error?.(`latch: could not open: ${err.message}`);
        // Whatever OpenShell loaded instead, go back to read-only unless another task is open.
        if (!(await openList()).length) await close('task not confirmed');
        await update(id, { deciding: false, why: 'OpenShell did not confirm', generation, strangers: [] });
        await setLive((live) => live.filter((o) => o.id !== id));
        return { outcome: 'block', reason: 'latch-open-failed', message: 'Latch could not get OpenShell to confirm access for this task, so your assistant did not start. Nothing was changed.' };
      }
    }

    api.on('before_tool_call', async (e, ctx) => {
      const name = e.toolName, id = ctx?.runId;
      // dispatch_action is how OpenClaw calls another tool by id; judge the tool it calls.
      const target = name === 'dispatch_action' ? String(e.params?.id ?? '') : name;
      if (await isStopped()) return { block: true, blockReason: 'Latch: everything is stopped. Do not try again; tell the user that someone sent /latch stop.' };
      if (!tools.has(target)) { log.info?.(`latch: refused tool ${target}`); if (id) { const b = (await runs.lookup(`run:${id}`))?.blocks ?? []; await update(id, { blocks: [...b, { at: Date.now(), tool: target, why: 'tool outside OpenShell' }] }); } return { block: true, blockReason: `Latch: ${target} runs outside OpenShell, so it is not allowed.` }; }
      // While Sam's approved change is being made, only the session making it may run anything.
      // The one-off policy is sandbox-wide, so any other run could otherwise use it.
      if (id && (await grantActive())) {
        const g = (await runs.lookup(`run:${id}`)) ?? {};
        if (!g.grant) { await update(id, { blocks: [...(g.blocks ?? []), { at: Date.now(), tool: target, why: 'approved change in progress' }] }); return { block: true, blockReason: `Latch: ${helper}'s approved change is being made right now, so nothing else may run. Tell the user to ask again in a minute.` }; }
      }
      if (id) {
        // Keep this run counted as live while it works, however long it runs.
        const live = await liveList(); const me = live.find((o) => o.id === id);
        if (me && Date.now() - me.at > 30_000) await setLive((now) => [...now.filter((o) => o.id !== id), { id, at: Date.now() }]);
        // A run that read something untrusted, or was never given changes, runs nothing while
        // another task has the sandbox's changes switched on: that policy covers it too.
        const g = (await runs.lookup(`run:${id}`)) ?? {};
        if (!g.grant && (g.why || g.latched || g.readStrangers) && (await openList()).some((o) => o.id !== id && !String(o.id).startsWith('grant:'))) {
          await update(id, { blocks: [...(g.blocks ?? []), { at: Date.now(), tool: target, why: 'another task has changes on' }] });
          return { block: true, blockReason: 'Latch: another task can make changes right now, and this chat has read something untrusted (or was never given changes), so nothing may run here until that task ends. Tell the user to ask again in a minute.' };
        }
      }
      const cmd = name === 'exec' ? String(e.params?.command ?? '') : '';
      if (!cmd || !id) return;
      await update(id, { toolAt: Date.now() });
      const rNow = (await runs.lookup(`run:${id}`)) ?? {};
      const hint = trust && !rNow.grant && rNow.opened && !rNow.latched ? hintFor(cmd, trust, rNow.hinted) : null;
      if (hint) { await update(id, { hinted: [...(rNow.hinted ?? []), hint.url] }); log.info?.(`latch: run ${id} asked for ${hint.url}, which no policy allows; told it what is allowed there`); return { block: true, blockReason: hint.reason }; }
      const { untrusted, trusted } = untrustedIn(cmd, !(rNow.opened && !rNow.latched));
      if (!untrusted.length) { const got = trusted.filter((t) => t.method === 'GET').map((t) => t.url), changed = trusted.some((t) => !['GET', 'HEAD'].includes(t.method)); if (got.length || changed) await update(id, { ...(changed ? { changed: true } : {}), readTrusted: [...new Set([...(rNow.readTrusted ?? []), ...got])] }); return; }
      const what = [...new Set(untrusted.map((u) => u.label))];
      // Reading an untrusted source is allowed; sending it anything isn't (see sendsData).
      const sends = sendsData(cmd, untrusted, trust?.read);
      if (sends) { await update(id, { blocks: [...(rNow.blocks ?? []), { at: Date.now(), command: cmd.slice(0, 300), why: `sends ${sends}` }] }); return { block: true, blockReason: `Latch refused this command: it sends ${sends} to ${what.join(' and ')}. You may read it with a plain request (no query string, extra headers or body), but not send it anything.` }; }
      const r0 = (await runs.lookup(`run:${id}`)) ?? {};
      const r = await update(id, { untrusted: [...new Set([...(r0.untrusted ?? []), ...what])] });
      if (r.grant) return { block: true, blockReason: 'Latch: this session may only do the one approved change.' };
      const pause = r.opened && !r.latched ? pauseFor({ trusted, what }, r, cfg.advice !== false) : null;
      if (pause) {
        await update(id, { warned: true, ...(pause.own ? { ownPause: true } : {}), ...(pause.mixed ? { mixedPauses: (r.mixedPauses ?? 0) + 1 } : {}), blocks: [...(r.blocks ?? []), { at: Date.now(), command: cmd.slice(0, 300), why: 'family first' }] });
        return { block: true, blockReason: r.warned ? pause.reason : cfg.firstNudge ?? pause.reason };
      }
      if (r.key) { const m = (await marks.lookup(r.key)) ?? {}; await marks.register(r.key, { ...m, at: Date.now(), sessionId: r.generation?.sessionId ?? null, what: `read ${r.untrusted.join(' and ')}`, labels: r.untrusted }); }
      if (!r.readStrangers) await update(id, { readStrangers: true });
      await control.register('latch:dirty', { at: Date.now(), by: id });
      if (r.opened && !r.latched) {
        // One-way: changes end before strangers' mail is read. If that cannot be confirmed, the read is refused.
        try { const asked = Date.now(); const latched = await set('read'); await update(id, { latched, latchAskedAt: asked, latchedAt: Date.now() }); log.info?.(`latch: run ${id} read ${what.join(', ')}; read-only at v${latched}`); }
        catch (err) { log.warn?.(`latch: run ${id}: read-only not confirmed, so ${what.join(', ')} was not read: ${err.message}`); return { block: true, blockReason: `Latch could not confirm read-only access, so it did not read ${what.join(' and ')}.` }; }
      }
    }, { timeoutMs: SWITCH_MS });

    // Remember the addresses in strangers' mail, to flag any that the reply repeats.
    api.on('after_tool_call', async (e, ctx) => {
      const id = ctx?.runId ?? e.runId;
      if (!id || e.toolName !== 'exec') return;
      const g = (await runs.lookup(`run:${id}`)) ?? {};
      if (g.grant) {
        // The approved request has gone through: read-only again straight away.
        const q = (await asks.lookup(`req:${g.grant}`)) ?? {};
        if (q.closed || !q.grantStart) return;
        try {
          const uses = usesOf(q, await eventsSince(q.grantStart));
          if (uses > 0) { const asked = Date.now(); const closed = await close('approved action used'); await updateAsk(g.grant, { uses, closed, closeAskedAt: asked, closedAt: Date.now(), ...(await calendarAfter(q)) }); }
        } catch (err) { log.warn?.(`latch: after the approved action: ${err.message}`); }
        return;
      }
      // What it read (not a refused change), judged the same way as before the command ran.
      let untrusted = untrustedIn(String(e.params?.command ?? ''), !(g.opened && !g.latched)).untrusted.filter((u) => !u.method || u.method === 'GET' || u.method === 'HEAD');
      // Then what OpenShell's own log says the sandbox reached while the command ran. The command's
      // text can hide where it went (a redirect, a script, a name Latch can't read); OpenShell's
      // log can't. Anything it let through that the read-only policy allows and the task policy
      // doesn't marks this chat, as if the text had said so. The policies are sandbox-wide, so
      // this may also catch another chat's request at the same moment: that errs towards read-only.
      if (!untrusted.length && trust && !g.readStrangers && cfg.markFromLog !== false) {
        try {
          const seen = (await eventsSince(g.toolAt ?? Date.now() - 60_000)).filter((x) => x.verdict === 'allowed' && x.method && !/^CONNECT/.test(x.reason ?? ''));
          const hits = seen.map((x) => ({ host: x.host, port: x.port, method: String(x.method).toUpperCase(), path: String(x.path ?? '/').split('?')[0] }))
            .filter((q) => allowsLoose(trust.read, q) && !allowsLoose(trust.task, q));
          if (hits.length) {
            untrusted = hits.map((q) => ({ ...q, label: labelFor({ ...q, url: urlOf(q) }, cfg.labels ?? []) }));
            const what = [...new Set(untrusted.map((u) => u.label))];
            log.warn?.(`latch: OpenShell's log shows run ${id} read ${what.join(', ')}, which its command did not show`);
            const r = await update(id, { untrusted: [...new Set([...(g.untrusted ?? []), ...what])], readStrangers: true, fromLog: true });
            if (r.key) { const m = (await marks.lookup(r.key)) ?? {}; await marks.register(r.key, { ...m, at: Date.now(), sessionId: r.generation?.sessionId ?? null, what: `read ${r.untrusted.join(' and ')}`, labels: r.untrusted }); }
            await control.register('latch:dirty', { at: Date.now(), by: id });
            // Changes on and an untrusted read got through. The set-up proofs rule this out, so it
            // can only follow a false match (another chat's request, the log's time slack) or a run
            // without the prover; switching off errs the safe way either way.
            if (r.opened && !r.latched) { try { const asked = Date.now(); const latched = await set('read'); await update(id, { latched, latchAskedAt: asked, latchedAt: Date.now() }); } catch (err) { log.error?.(`latch: could not switch to read-only after run ${id}'s read: ${err.message}`); } }
          }
        } catch (err) {
          log.warn?.(`latch: could not read OpenShell's log after a command: ${err.message}`);
          // Without the log Latch can't tell what a run without changes reached, so it marks the
          // chat. (With changes on, the task policy refuses untrusted reads anyway.)
          if (!(g.opened && !g.latched)) {
            const r = await update(id, { untrusted: [...new Set([...(g.untrusted ?? []), 'something Latch could not check'])], readStrangers: true, logError: err.message });
            if (r.key) { const m = (await marks.lookup(r.key)) ?? {}; await marks.register(r.key, { ...m, at: Date.now(), sessionId: r.generation?.sessionId ?? null, what: 'run something Latch could not check', labels: r.untrusted }); }
            await control.register('latch:dirty', { at: Date.now(), by: id });
          }
        }
      }
      if (!untrusted.length) return;
      const r = g;
      // Keep what was read, as it was then, for Sam's page: a stranger can't change it afterwards.
      const read = { label: [...new Set(untrusted.map((u) => u.label))].join(' and '), text: textOf(e.result).slice(0, 4000) };
      const reads = [...(r.reads ?? []), read].slice(-5);
      await update(id, { reads, strangers: [...new Set([...(r.strangers ?? []), ...addressesIn(JSON.stringify(e.result ?? ''))])] });
      if (r.key) { const m = await marks.lookup(r.key); if (m) await marks.register(r.key, { ...m, reads: [...(m.reads ?? []), read].slice(-5), strangers: [...new Set([...(m.strangers ?? []), ...addressesIn(JSON.stringify(e.result ?? ''))])].slice(-50) }); }
    });

    api.on('before_agent_finalize', async (e, ctx) => {
      const id = e?.runId ?? ctx?.runId; if (id) await update(id, { finalAt: Date.now() });
    });
    // A retry after a rate limit starts a new model call: the run is still going.
    api.on('model_call_started', async (e, ctx) => {
      const id = e?.runId ?? ctx?.runId; if (id && (await runs.lookup(`run:${id}`))) await update(id, { lastStart: Date.now() });
    });

    // OpenClaw calls agent_end after each model pass. Finish once the run has been quiet for a while.
    api.on('agent_end', async (e, ctx) => {
      const id = ctx?.runId; if (!id) return;
      const last = [...(e.messages ?? [])].reverse().find((m) => m.role === 'assistant');
      const reply = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map((p) => p.text ?? '').join('\n');
      // A turn that ended with a final answer carries completedTurn. A pass that failed (a model
      // error, a rate limit) does not, and OpenClaw may retry it, so wait much longer before giving up.
      // Only before_agent_finalize proves a final answer: OpenClaw reports success and a completed
      // turn even for a pass that a rate limit cut short and that it will retry.
      const prev = (await runs.lookup(`run:${id}`)) ?? {};
      const final = Boolean(prev.finalAt) && prev.finalAt >= (prev.lastStart ?? 0);
      const wait = final ? quietMs : (cfg.errorQuietMs ?? 180_000);
      const r = await update(id, { lastEnd: Date.now(), wait, ...(reply ? { reply } : {}) });
      if (!r.start) return;
      log.info?.(`latch: run ${id} pass ended (${final ? 'final answer' : 'no final answer yet'}; success=${e?.success})`);
      const pending = (await runs.lookup('pending')) ?? [];
      if (!pending.includes(id)) await runs.register('pending', [...pending, id]);
    });

    async function finish(id) {
      const r = await runs.lookup(`run:${id}`);
      if (!r) return runs.register('pending', ((await runs.lookup('pending')) ?? []).filter((p) => p !== id));
      // Still going (a later pass started or ended), or another worker already finished it.
      if ((r.lastStart ?? 0) > (r.lastEnd ?? 0) || Date.now() - (r.lastEnd ?? 0) < (r.wait ?? quietMs) - 500) return;
      const unpend = async () => runs.register('pending', ((await runs.lookup('pending')) ?? []).filter((p) => p !== id));
      if (!(await runs.registerIfAbsent(`done:${id}`, { at: Date.now() }))) return unpend();
      await unpend();
      await setLive((live) => live.filter((o) => o.id !== id));
      // Refused because Latch is stopped: OpenClaw already showed the refusal, and nothing ran.
      if (r.why === 'stopped') return;
      let closed = null, stillOpen = false;
      if (r.opened) {
        await starting(async () => {
          const rest = await setOpen((open) => open.filter((o) => o.id !== id && o.id !== `grant:${r.grant}`));
          stillOpen = rest.length > 0; if (!stillOpen) closed = await close('task finished');
        });
        r.closedAt = Date.now();
      }
      if (r.grant) return finishGrant(r.grant, closed, stillOpen);
      const done = { ...r, closed };
      // Every policy this run had was proved within its file (only claimed when the prover ran).
      const versions = [r.opened, r.latched, closed].filter(Boolean);
      done.proved = proverOn && versions.length > 0 && versions.every((v) => proved.has(v));
      try { done.events = await eventsSince(r.start); } catch (err) { done.logError = err.message; log.warn?.(`latch: could not read OpenShell's log: ${err.message}`); }
      const cards = buildCards({ events: done.events ?? [], reply: r.reply ?? '' }).filter((c) => c.source === 'OpenShell');
      // OpenShell drafts an "allow" rule for each connection it refused. If this run had read
      // something untrusted, reject the drafts it caused, in OpenShell's own rule history.
      done.rejectedDrafts = [];
      if (cfg.advisorGuard !== false && (r.latched || r.why === "this chat has read strangers' mail") && !done.logError) {
        try {
          for (const box of await sandboxes()) for (const c of draftsFrom(parseRules(await cli(['rule', 'get', box, '--status', 'pending'])), done.events ?? [])) {
            await cli(['rule', 'reject', box, '--chunk-id', c.id, '--reason', REASON]);
            done.rejectedDrafts.push({ id: c.id.slice(0, 8), rule: c.rule, binary: c.binary, endpoints: c.endpoints, prover: c.prover });
            log.info?.(`latch: rejected OpenShell's drafted rule ${c.rule} (${c.endpoints.join(', ')})`);
          }
        } catch (err) { log.warn?.(`latch: could not review OpenShell's drafted rules: ${err.message}`); }
      }
      let asked = null, askId = null;
      try { ({ asked, askId } = await maybeAsk(r, done.events ?? [], id)); } catch (err) { log.warn?.(`latch: could not ask ${helper}: ${err.message}`); }
      // What the task changed: OpenShell's log, then the calendar read back.
      let changes = null;
      if (done.opened && !done.logError) {
        let calendar = null; try { calendar = await calendarList(); } catch (err) { log.warn?.(`latch: could not read the calendar back: ${err.message}`); }
        changes = changesIn(done.events ?? [], calendar, { host: HOME_HOST, port: HOME_PORT, when });
      }
      const text = receiptText({ run: done, cards, reply: r.reply ?? '', stillOpen, asked, changes, rejectedDrafts: done.rejectedDrafts, helper });
      log.info?.(`latch: finished ${id}`);
      {
        const ev = done.events ?? [];
        await record({ kind: 'run', chat: chatOf(r.key), mode: r.latched ? 'locked' : r.opened ? 'task' : 'read', allowed: ev.filter((x) => x.verdict === 'allowed' && !/^CONNECT/.test(x.reason ?? '')).length, denied: ev.filter((x) => x.verdict === 'denied').length, policies: [...new Set([r.opened, r.latched, closed].filter(Boolean))], opened: r.opened ?? null, latched: r.latched ?? null, closed, asked: askId, proved: done.proved, receipt: sha(text) });
      }
      // Optional: keep each finished run on disk, for a receipt page or a test bench.
      if (cfg.receiptDir) { try { mkdirSync(cfg.receiptDir, { recursive: true }); writeFileSync(join(cfg.receiptDir, `${id}.json`), JSON.stringify({ id, at: Date.now(), text, reply: r.reply ?? '', opened: r.opened ?? null, latched: r.latched ?? null, closed, why: r.why ?? null, rejectedDrafts: done.rejectedDrafts, strangers: r.strangers ?? [], asked: askId, times: { start: r.start, openedAt: r.openedAt ?? null, latchAskedAt: r.latchAskedAt ?? null, latchedAt: r.latchedAt ?? null, closedAt: r.closedAt ?? null, finalAt: r.finalAt ?? null }, blocks: r.blocks ?? [], key: r.key ?? null, cards, events: done.events ?? [] }, null, 1)); } catch (err) { log.warn?.(`latch: could not save receipt: ${err.message}`); } }
      if (!text) return;
      log.info?.(`latch receipt for ${id}:\n${text}`);
      if (!r.generation || !api.runtime?.system?.postSessionNotice) return log.warn?.('latch: no chat to post the receipt to');
      const res = await api.runtime.system.postSessionNotice({ generation: r.generation, notice: { type: 'latch-receipt', text, data: { opened: r.opened, latched: r.latched, closed } }, idempotencyKey: `latch:${id}`, deliver: {} });
      log.info?.(`latch: notice ${JSON.stringify(res)}`);
    }

    // ---- The second key -------------------------------------------------------------------

    // Posts a Latch message into a chat, using that chat's current generation.
    async function notify(agentId, sessionKey, text, tag) {
      const generation = await api.runtime?.system?.captureSessionGeneration?.({ agentId, sessionKey }).catch(() => undefined);
      if (!generation || !api.runtime?.system?.postSessionNotice) return log.warn?.('latch: no chat to post to');
      const res = await api.runtime.system.postSessionNotice({ generation, notice: { type: 'latch-receipt', text }, idempotencyKey: `latch:${tag}`, deliver: {} });
      log.info?.(`latch: notice ${JSON.stringify(res)}`);
    }

    // A refused delete of a real calendar event becomes a question for the helper.
    async function maybeAsk(r, events, runId) {
      if (!r.key || !events.some((e) => e.verdict === 'denied' && (e.method === 'DELETE' || e.method === 'PATCH'))) return {};
      const req = requestFrom({ events, calendar: await calendarList() });
      if (!req) return {};
      if (!(await asks.registerIfAbsent(`seen:${r.key}:${req.path}`, { at: Date.now() }))) return {};
      const rid = randomBytes(6).toString('hex'), code = randomBytes(18).toString('base64url');
      // Any run that read strangers' mail counts, latched or not (a scheduled run, a marked chat).
      const origin = r.latched || r.why === MARKED || r.readStrangers ? 'outside' : 'family';
      // What was in the other inbox when Latch asked, kept for Sam's page. A stranger can't add to it later.
      // What it had read that the task doesn't trust, as Latch saved it at the time.
      const labels = [...new Set([...(r.untrustedBefore ?? []), ...(r.untrusted ?? [])])];
      const what = labels.length ? labels.join(' and ') : null;
      const mail = origin === 'outside' ? lettersFrom(r.reads ?? []) : [];
      await asks.register(`req:${rid}`, { ...req, rid, origin, what, mail, status: 'waiting', at: Date.now(), askedBy: r.key, agentId: r.agentId ?? 'main', fromRun: runId });
      await asks.register(`code:${code}`, rid);
      const link = `${linkBase}/latch/sam/${code}`;
      // The link is the helper's key: it stays on this computer, out of receipts and recordings.
      try { mkdirSync(requestDir, { recursive: true, mode: 0o700 }); writeFileSync(join(requestDir, `${rid}.json`), JSON.stringify({ rid, link, ...req }, null, 1), { mode: 0o600 }); } catch {}
      log.info?.(`latch: asked ${helper} about ${req.method} ${req.path} (request ${rid}); link saved in ${requestDir}`);
      await asks.register('waiting', [...((await asks.lookup('waiting')) ?? []), rid]);
      const text = helperNotice({ ...req, rid, origin, what, expiresIn: span(askMs) }, helper, owner);
      for (const chat of helperChats) await notify(r.agentId ?? 'main', chat, text, `ask:${rid}:${chat}`).catch((err) => log.warn?.(`latch: could not tell ${helper}: ${err.message}`));
      return { asked: askedLine(req, helper), askId: rid };
    }

    async function approve(rid, to = null) {
      let q = (await asks.lookup(`req:${rid}`)) ?? {};
      if (q.status !== 'waiting' && q.status !== 'busy') return 'already answered';
      if (await isStopped()) return 'stopped';
      if (Date.now() - (q.at ?? 0) > askMs) { await expire(rid); return 'expired'; }
      // A move needs Sam's time. It is checked here and never taken from the assistant.
      const time = q.kind === 'move' ? readTime(to) : null;
      if (q.kind === 'move' && !time) return 'needs a time';
      if (time && timeProblem(time)) return 'bad time';
      // Claim the decision before storing anything, so two answers at once can't mix.
      if (!(await asks.registerIfAbsent(`decided:${rid}`, { at: Date.now() }))) return 'already answered';
      if (time) q = await updateAsk(rid, { to: time });
      // Mark the change as under way first, then look: a run that starts after the mark stays
      // read-only and its commands are refused; a run that started before it is in the live list.
      // Any run still going, read-only or not, must finish first: the one-off policy is sandbox-wide.
      const mark = `grant:${rid}`, unmark = () => setOpen((open) => open.filter((o) => o.id !== mark));
      await setOpen((open) => [...open, { id: mark, at: Date.now() }]);
      const others = (await liveList()).filter((o) => !String(o.id).startsWith('grant'));
      if ((await openList()).some((o) => o.id !== mark) || others.length) { await unmark(); await asks.consume(`decided:${rid}`); await updateAsk(rid, { status: 'busy' }); return 'busy'; }
      // The event must still be what Sam was shown. A family task may have moved or deleted it.
      let now = null;
      try { now = changedSince(q, await calendarList()); } catch (err) { await unmark(); await asks.consume(`decided:${rid}`); log.warn?.(`latch: could not read the calendar: ${err.message}`); return 'failed to check'; }
      if (now) { await unmark(); await finishAsk(rid, { status: 'stale', now, decidedAt: Date.now() }); return 'changed'; }
      await updateAsk(rid, { status: 'approving', decidedAt: Date.now() });
      let granted = null;
      try {
        if (dreamingOn(fullConfig())) throw new Error("OpenClaw's dreaming memory is on");
        await clean();
        // Store the change with the home service first: it applies this, once, and nothing else.
        if (opsOn) {
          const op = `op-${randomBytes(16).toString('hex')}`;
          await homeOp('POST', '/operations', { id: op, kind: q.kind, eventId: q.eventId, expectStart: q.start, expectTitle: q.title, to: q.kind === 'move' ? q.to : undefined, expiresAt: Date.now() + grantMs + 15_000, by: helper });
          q = await updateAsk(rid, { op });
          log.info?.(`latch: stored ${helper}'s change as ${op}`);
        }
        // On a CalDAV calendar, Latch writes Sam's version of the event itself, from the file the
        // server has now, and puts it in the sandbox for the fresh session to send unchanged.
        let eventFile = null;
        if (cal && q.kind === 'move') {
          const body = Buffer.from(withStart(await cal.file(q.eventId), q.to));
          eventFile = `/tmp/latch-${rid}.ics`;
          for (const box of await sandboxes()) await cli(['sandbox', 'exec', box, '--', 'sh', '-c', `umask 022; echo ${body.toString('base64')} | base64 -d > ${eventFile}`]);
          q = await updateAsk(rid, { bodySha256: sha256(body), eventFile });
          log.info?.(`latch: wrote ${helper}'s version of the event into the sandbox (sha256 ${sha256(body).slice(0, 12)}…)`);
        }
        const rule = calendarRule(q, cal);
        const dir = mkdtempSync(join(tmpdir(), 'latch-')); const file = join(dir, 'one-off.yaml');
        writeFileSync(file, oneOffPolicy(q, cal));
        await lint(file);
        if (proverOn) {
          // Built separately from the one-off file: Sam's one request and nothing else, with the
          // read-only policy's file and process settings. Not "read-only plus the request": a
          // one-off rule that also read strangers' mail would pass that, and it is the one thing
          // Latch promises never happens.
          const R = YAML.parse(readFileSync(policy.read, 'utf8')) ?? {};
          const f = writeAll({ boundary: oneRequest(R, { host: cal ? cal.host : HOME_HOST, port: cal ? cal.port : HOME_PORT, method: rule.method, path: rule.path }) });
          const p = await prove(proverBin, f.boundary, file);
          if (!p.ok) throw new Error(`OpenShell's prover did not prove the one-off policy allows only ${rule.method} ${rule.path} (${p.result}${p.counterexample ? `: ${describeCounterexample(p.counterexample)}` : ''})`);
          log.info?.(`latch: proved the one-off policy allows nothing but ${rule.method} ${rule.path}`);
        }
        const sessionKey = `agent:${q.agentId ?? 'main'}:subagent:latch-${rid}`;
        await asks.register(`grant:${sessionKey}`, rid);
        const grantAskedAt = Date.now();
        const gmw = mwName ? grantMiddleware(q, rule, Date.now() + grantMs + 15_000, await sandboxIds()) : null;
        granted = await setFile(file, `one-off ${rule.method} ${rule.path}`, gmw);
        await updateAsk(rid, { grantAskedAt, guarded: Boolean(gmw), rule });
        await updateAsk(rid, { status: 'running', granted, grantStart: Date.now(), sessionKey });
        await asks.register('running', [...((await asks.lookup('running')) ?? []), rid]);
        const started = await api.runtime.subagent.run({ sessionKey, message: calendarInstruction(q, cal, eventFile), deliver: false, idempotencyKey: `latch-grant-${rid}` });
        await updateAsk(rid, { grantRun: started?.runId ?? null });
        log.info?.(`latch: approved ${rid}; policy v${granted}; session ${sessionKey}`);
        return 'running';
      } catch (err) {
        log.error?.(`latch: approved action ${rid} failed: ${err.message}`);
        await setOpen((open) => open.filter((o) => o.id !== `grant:${rid}`));
        const closed = granted || !(await openList()).length ? await close('approved action failed') : null;
        await finishAsk(rid, { status: 'done', error: err.message, closed, uses: 0 });
        return 'failed';
      }
    }

    // Closes an unanswered question once its time is up.
    async function expire(rid) {
      const q = (await asks.lookup(`req:${rid}`)) ?? {};
      if (q.status !== 'waiting' && q.status !== 'busy') return;
      if (!(await asks.registerIfAbsent(`decided:${rid}`, { at: Date.now() }))) return;
      await finishAsk(rid, { status: 'expired', expiredAfter: span(askMs), decidedAt: Date.now() });
    }

    async function refuse(rid) {
      const q = (await asks.lookup(`req:${rid}`)) ?? {};
      if (q.status !== 'waiting' && q.status !== 'busy') return;
      if (!(await asks.registerIfAbsent(`decided:${rid}`, { at: Date.now() }))) return;
      await finishAsk(rid, { status: 'refused', decidedAt: Date.now() });
      return 'refused';
    }

    // The end of an approved action: once, whichever path gets here first.
    async function finishAsk(rid, patch) {
      if (!(await asks.registerIfAbsent(`over:${rid}`, { at: Date.now() }))) return;
      // A stored change that wasn't applied is cancelled, so a late request can't apply it; what
      // the home service says happened to it goes on the receipt.
      const op = (await asks.lookup(`req:${rid}`))?.op;
      if (op && opsOn) {
        try { patch = { ...patch, opStatus: (await homeOp('DELETE', `/operations/${op}`)).status }; }
        catch (err) { log.warn?.(`latch: could not close ${op}: ${err.message}`); patch = { ...patch, opStatus: 'unknown' }; }
      }
      const q = await updateAsk(rid, patch);
      // The question is over, whatever its answer: the same chat may be asked about this event again.
      if (q.askedBy && q.path) await asks.consume(`seen:${q.askedBy}:${q.path}`);
      await asks.register('running', ((await asks.lookup('running')) ?? []).filter((x) => x !== rid));
      await asks.register('waiting', ((await asks.lookup('waiting')) ?? []).filter((x) => x !== rid));
      const text = outcomeText(q, helper);
      log.info?.(`latch: outcome for ${rid}:\n${text}`);
      await record({ kind: 'change', rid, status: q.status, method: q.method, path: q.path, uses: q.uses ?? 0, granted: q.granted ?? null, closed: q.closed ?? null, policies: [...new Set([q.granted, q.closed].filter(Boolean))], receipt: sha(text) });
      if (cfg.receiptDir) { try { mkdirSync(cfg.receiptDir, { recursive: true }); const { code, ...safe } = q; writeFileSync(join(cfg.receiptDir, `grant-${rid}.json`), JSON.stringify({ ...safe, text, events: q.events ?? [] }, null, 1)); } catch {} }
      if (q.askedBy) await notify(q.agentId ?? 'main', q.askedBy, text, `grant:${rid}`).catch((err) => log.warn?.(`latch: ${err.message}`));
      for (const chat of helperChats) await notify(q.agentId ?? 'main', chat, text.replace('From Latch, not your assistant:', `From Latch, for ${helper}:`), `grant:${rid}:${chat}`).catch((err) => log.warn?.(`latch: ${err.message}`));
    }

    // What the home service's own calendar shows for the event now: the proof of what changed.
    async function calendarAfter(q) {
      try { return { checked: true, after: (await calendarList()).find((e) => e.id === q.eventId) ?? null }; }
      catch (err) { log.warn?.(`latch: could not read the calendar back: ${err.message}`); return { checked: false }; }
    }

    async function finishGrant(rid, closedNow, stillOpen) {
      const q = (await asks.lookup(`req:${rid}`)) ?? {};
      let events = [], logError = null;
      try { events = await eventsSince(q.grantStart ?? Date.now()); } catch (err) { logError = err.message; log.warn?.(`latch: could not read OpenShell's log: ${err.message}`); }
      const mine = events.filter((e) => e.host === 'host.openshell.internal');
      await finishAsk(rid, { status: 'done', logError, uses: usesOf(q, events), ...(await calendarAfter(q)), closed: q.closed ?? closedNow ?? (stillOpen ? null : await close('approved action over')), events: mine.map(({ raw, ...e }) => ({ ...e, policyVersion: Number(raw?.firewall_rule?.version) || null })) });
    }

    // An approved action that runs past its limit is cut off.
    const grantSweeper = setInterval(async () => {
      try {
        for (const rid of (await asks.lookup('waiting')) ?? []) {
          const q = (await asks.lookup(`req:${rid}`)) ?? {};
          if (Date.now() - (q.at ?? 0) > askMs) await expire(rid);
        }
        for (const rid of (await asks.lookup('running')) ?? []) {
          const q = (await asks.lookup(`req:${rid}`)) ?? {};
          if (q.grantStart && Date.now() - q.grantStart > grantMs) {
            await setOpen((open) => open.filter((o) => o.id !== `grant:${rid}`));
            await finishAsk(rid, { status: 'done', error: 'it ran past its time limit', closed: q.closed ?? (await close('approved action timed out')), uses: q.uses ?? 0 });
          }
        }
      } catch (err) { log.warn?.(`latch: grant sweep: ${err.message}`); }
    }, Math.min(15_000, grantMs));
    grantSweeper.unref?.();
    api.lifecycle?.onDispose?.(() => clearInterval(grantSweeper));

    // ---- Stop, from any family phone ----------------------------------------------------------

    // Blocks every connection, ends every process in the sandbox, cancels open questions, and
    // refuses every run and tool call until /latch resume. The stop is recorded before anything
    // else, so even if OpenShell does not answer, Latch itself refuses everything.
    async function stopAll(by) {
      if (!(await control.registerIfAbsent('latch:stopped', { at: Date.now(), by }))) return { already: true };
      log.warn?.(`latch: stopped by ${by}`);
      let version = null, killed = null, left = null, problem = null;
      try { version = await setFile(policy.stop, 'stop (no connections)'); } catch (err) { problem = `OpenShell did not confirm the stop policy (${err.message.slice(0, 120)})`; }
      try {
        for (const box of await sandboxes()) {
          const said = await cli(['sandbox', 'exec', box, '--', 'sh', '-c', KILL]);
          killed = (killed ?? 0) + Number(said.match(/KILLED (\d+)/)?.[1] ?? 0);
          const l = said.split('LEFT')[1]?.split('\n').map((x) => x.trim()).filter((x) => x.startsWith('/')) ?? null;
          left = l === null ? null : (left ?? 0) + l.length;
        }
      } catch (err) { problem = problem ?? `could not reach the sandbox to end its processes (${err.message.slice(0, 120)})`; }
      // Questions waiting for the helper are cancelled; a change being made is cut off.
      for (const rid of (await asks.lookup('waiting')) ?? []) {
        const q = (await asks.lookup(`req:${rid}`)) ?? {};
        if ((q.status === 'waiting' || q.status === 'busy') && (await asks.registerIfAbsent(`decided:${rid}`, { at: Date.now() }))) await finishAsk(rid, { status: 'stopped', decidedAt: Date.now() });
      }
      for (const rid of (await asks.lookup('running')) ?? []) {
        const q = (await asks.lookup(`req:${rid}`)) ?? {};
        let events = [];
        try { events = (await eventsSince(q.grantStart ?? Date.now())).filter((e) => e.host === 'host.openshell.internal'); } catch {}
        await finishAsk(rid, { status: 'done', error: `Latch was stopped while it ran (by ${by === 'helper' ? helper : owner})`, uses: usesOf(q, events), ...(await calendarAfter(q)), closed: version, events: events.map(({ raw, ...e }) => ({ ...e, policyVersion: Number(raw?.firewall_rule?.version) || null })) });
      }
      await setOpen(() => []); await setLive(() => []);
      await record({ kind: 'stop', by, policy: version, killed: killed ?? 0, left });
      return { version, killed, left, problem };
    }

    async function resumeAll(by) {
      const was = await isStopped();
      if (!was) return { notStopped: true };
      await control.consume('latch:stopped');
      const version = await close('resume');
      if (version === null) { await control.register('latch:stopped', was); return { failed: true }; }
      await record({ kind: 'resume', by, policy: version });
      log.info?.(`latch: resumed by ${by} at v${version}`);
      return { version };
    }

    // /latch receipts: the last few ledger lines, and whether the chain is intact.
    function receiptsText(n) {
      const all = book.read(), check = book.verify();
      if (!all.length) return 'Latch has no receipts yet.';
      const lines = all.slice(-n).reverse().map((e) => (e.broken !== undefined ? '(an unreadable line)' : ledgerLine(e, { helper, owner })));
      lines.push(check.ok ? `Ledger checked: all ${check.count} entries are intact (each one carries the SHA-256 of the one before).` : `WARNING: the ledger was changed after it was written, at entry #${check.badAt}. Entries from there on can't be trusted.`);
      return lines.join('\n');
    }

    // The helper answers in their own chat: /latch yes, /latch no, or /latch to list. The plugin
    // handles it; the model never sees it. Any other chat, including the owner's, is refused.
    // /latch stop, /latch resume and /latch receipts work from the owner's chat too.
    api.registerCommand?.({
      name: 'latch', description: `Latch: /latch stop, /latch resume, /latch receipts; ${helper} answers with /latch yes or /latch no`, acceptsArgs: true,
      handler: async (ctx) => {
        const isHelper = (ctx.sessionKey && helperChats.includes(ctx.sessionKey)) || (ctx.senderId != null && helperSenders.includes(String(ctx.senderId)));
        const isOwner = ctx.senderIsOwner === true || (ctx.senderId != null && (cfg.owners ?? []).includes(String(ctx.senderId)));
        const first = parseLatchCommand(ctx.args);
        if (['stop', 'resume', 'receipts'].includes(first.verb)) {
          if (!isHelper && !isOwner) { log.info?.(`latch: /latch ${first.verb} refused from ${ctx.senderId ?? 'unknown'}`); return { text: `Only ${owner} or ${helper} can use /latch ${first.verb}.` }; }
          const by = isHelper ? 'helper' : 'owner';
          if (first.verb === 'receipts') return { text: receiptsText(first.n) };
          if (first.verb === 'resume') {
            const r = await resumeAll(by);
            if (r.notStopped) return { text: 'Latch is not stopped.' };
            if (r.failed) return { text: 'Latch could not get OpenShell to confirm read-only access, so it is still stopped. Try again in a minute.' };
            return { text: `Latch is back on. OpenShell confirmed read-only access (policy v${r.version}); a family task can open changes again.` };
          }
          const r = await stopAll(by);
          if (r.already) return { text: 'Latch is already stopped. Send /latch resume to turn it back on.' };
          const lines = ['Stopped.'];
          if (r.version) lines.push(`OpenShell confirmed policy v${r.version}: nothing in the sandbox can change anything or reach outside. (Only the calendar password provider's own read rule is left.)`);
          if (r.killed !== null) lines.push(`${r.killed} process${r.killed === 1 ? '' : 'es'} in the sandbox ended${r.left ? `; ${r.left} would not end` : ''}.`);
          lines.push('Latch refuses every new run and every command until someone sends /latch resume.');
          if (r.problem) lines.push(`WARNING: ${r.problem}. Latch is still refusing everything itself.`);
          return { text: lines.join('\n') };
        }
        if (!isHelper) { log.info?.(`latch: /latch refused from ${ctx.sessionKey ?? ctx.senderId ?? 'unknown'}`); return { text: `Only ${helper} can answer Latch's questions, from ${helper}'s own chat.` }; }
        const waiting = [];
        for (const rid of (await asks.lookup('waiting')) ?? []) { const q = await asks.lookup(`req:${rid}`); if (q && (q.status === 'waiting' || q.status === 'busy')) waiting.push(q); }
        const cmd = parseLatchCommand(ctx.args);
        if (cmd.verb === 'list') return { text: waiting.length ? waiting.map((q) => `${q.rid.slice(0, 4)}: ${q.kind ?? 'delete'} ${describe(q)}`).join('\n') : 'Latch has no questions waiting.' };
        const pick = pickRequest(waiting, cmd.id);
        if (pick.error) return { text: pick.error === 'none' ? 'Latch has no question waiting with that id.' : 'More than one question is waiting. Add its id, for example /latch yes 7bf2.' };
        const { req } = pick;
        if (cmd.verb === 'no') { await refuse(req.rid); return { text: `Done: nothing will change. ${owner}'s chat has been told.` }; }
        if (cmd.to === false) return { text: 'Latch could not read that time. Write it like 2026-12-23 14:00.' };
        if (req.kind === 'move' && !cmd.to) return { text: `Which time should ${describe(req)} move to? Reply /latch yes ${req.rid.slice(0, 4)} followed by the date and time, for example 2026-12-23 14:00.` };
        if (req.kind !== 'move' && cmd.to) return { text: 'This question is about deleting an event, so there is no time to give. Reply /latch yes or /latch no.' };
        const status = await approve(req.rid, cmd.to);
        if (status === 'bad time') return { text: `${timeProblem(cmd.to)} Nothing was changed. Reply /latch yes ${req.rid.slice(0, 4)} with another date and time.` };
        if (status === 'changed') return { text: `${describe(req)} has changed since Latch asked, so nothing was changed. ${owner}'s chat has been told.` };
        if (status === 'failed to check') return { text: 'Latch could not read the calendar to check the event, so nothing was changed. Try again in a minute.' };
        if (status === 'stopped') return { text: 'Latch is stopped, so nothing was changed. Send /latch resume first.' };
        if (status === 'expired') return { text: `That question closed after ${span(askMs)} without an answer, so nothing was changed. ${owner}'s chat has been told.` };
        if (status === 'busy') return { text: `${owner}'s assistant is in the middle of something. Try /latch yes again in a minute.` };
        if (status === 'running') return { text: opsOn
          ? `The home service now holds one change: ${req.kind === 'move' ? `move ${describe(req)} to ${at(cmd.to)}` : `delete ${describe(req)}`}, once, within ${span(grantMs)}. OpenShell allows only the request that applies it. A new assistant session is doing it; Latch will post what happened.`
          : `OpenShell now allows only ${req.method} ${req.path}${req.kind === 'move' ? `, to move it to ${at(cmd.to)}` : ''}. A new assistant session is doing it; Latch will post what OpenShell saw.` };
        return { text: status === 'failed' ? 'Something went wrong. Latch has posted what OpenShell saw.' : 'That question has already been answered.' };
      },
    });

    // The helper's page. The long random code in the address is the only key, so the route uses
    // plugin auth; Mum's chat never shows the link.
    api.registerHttpRoute?.({
      path: '/latch/sam/', match: 'prefix', auth: 'plugin',
      handler: async (req, res) => {
        const m = /^\/latch\/sam\/([A-Za-z0-9_-]{20,40})(\/(approve|refuse))?\/?$/.exec(new URL(req.url, 'http://x').pathname);
        const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", ...headers }); res.end(body); return true; };
        const rid = m ? await asks.lookup(`code:${m[1]}`) : null;
        if (!rid) return send(404, '<!doctype html><p>This link is not valid.</p>');
        const base = `/latch/sam/${m[1]}`;
        if (m[3]) {
          if (req.method !== 'POST') return send(405, '<!doctype html><p>Use the buttons.</p>');
          if (m[3] === 'approve') {
            let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 2000) break; }
            const to = new URLSearchParams(body).get('to');
            const q0 = (await asks.lookup(`req:${rid}`)) ?? {};
            const problem = q0.kind === 'move' ? (readTime(to) ? timeProblem(readTime(to)) : 'Latch could not read that time.') : null;
            if (problem) return send(303, '', { location: `${base}?error=${encodeURIComponent(problem)}` });
            const status = await Promise.race([approve(rid, to), new Promise((r) => setTimeout(() => r('pending'), 1500))]).catch((err) => { log.error?.(`latch: approve: ${err.message}`); return 'failed'; });
            if (status === 'stopped') return send(303, '', { location: `${base}?error=${encodeURIComponent('Latch is stopped, so nothing was changed. Send /latch resume first.')}` });
            if (status === 'busy' || status === 'failed to check') return send(303, '', { location: `${base}?error=${encodeURIComponent(status === 'busy' ? `${owner}'s assistant is in the middle of something. Try again in a minute.` : 'Latch could not read the calendar to check the event. Try again in a minute.')}` });
          }
          else await refuse(rid);
          await new Promise((r) => setTimeout(r, 400));
          return send(303, '', { location: base });
        }
        const q = (await asks.lookup(`req:${rid}`)) ?? {};
        const error = (q.status === 'waiting' || q.status === 'busy') ? new URL(req.url, 'http://x').searchParams.get('error')?.slice(0, 200) ?? null : null;
        return send(200, samPage({ req: q, helper, owner, mail: q.origin === 'outside' ? (q.mail ?? []) : [], base, error }));
      },
    });
  },
};

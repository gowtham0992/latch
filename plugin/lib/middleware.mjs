// Latch's OpenShell supervisor middleware. OpenShell's supervisor calls it for every request a
// policy has already allowed to an attached host, before credentials are added, and blocks the
// request if this says no or can't be reached. What it enforces comes only from the policy Latch
// loaded (the `config` of a `network_middlewares` entry), which nothing in the sandbox can change:
//
//   { mode: 'grant', id, method, path, body? | bodySha256?, expiresAt, sandboxes?, programs? }
//       Sam's one change (body: the same JSON; bodySha256: these exact bytes, for any format, such
//       as a CalDAV event):
//       this exact request, once, before it expires, from these sandboxes and programs only. Every
//       other request to the host is refused, and so is a second.
//   { mode: 'read', untrusted: [{ port, path }] }   Reads from addresses the task doesn't trust:
//       no query string and no body, so a read can't carry data out in its address.
//   { mode: 'guard', untrusted: [{ host, port?, path? }], trusted?: [{ host, port?, path }], queries? }   For any agent, no plugin
//       needed: once a sandbox has read an untrusted address, every change from it is refused until
//       a person on the host turns changes back on (guard.mjs).
//
// It speaks OpenShell's supervisor-middleware protocol 1.0, with the HTTP hooks OpenShell has had
// since 0.1.9 (`hooks: 'http'`) or the older single-request hook, which goes away in OpenShell 0.2.0
// (`hooks: 'legacy'`). The old hook gets each request whole, up to 64 KB. With the HTTP hooks Latch
// asks for a body only when the answer depends on it. A change under the guard is passed on as it
// streams, with no size limit, and Latch looks again before the last byte: an upload that was
// already open when the sandbox read something untrusted is cut off, not finished.
// Protos: plugin/proto/, copied from OpenShell (Apache-2.0).
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { createPublicKey, verify as verifySig, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';
import { checkGuardConfig, COMPRESSED_CODE, decideGuard, guardState, OFF_CODE, onlyReads, overrides, suspect, tellText, under } from './guard.mjs';
import { askKind } from './asks.mjs';

const PROTO_DIR = fileURLToPath(new URL('../proto/', import.meta.url));
const CONTRACT = 'openshell.supervisor-middleware.contract', HTTP_HOOKS = 'openshell.supervisor-middleware.http-hooks', WHOLE_BODY = 'HTTP_BODY_MODE_WHOLE_BODY', DUPLEX = 'HTTP_BODY_MODE_DUPLEX';
const OP = { HTTP_REQUEST: 'SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_REQUEST' };
const PHASE = 'SUPERVISOR_MIDDLEWARE_PHASE_PRE_CREDENTIALS';
const GRANT_ID = /^[a-z0-9-]{8,80}$/;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

// Struct-shaped config arrives as plain objects (proto-loader with objects: true below).
const fromStruct = (s) => {
  if (!s || typeof s !== 'object') return s;
  if ('fields' in s) return Object.fromEntries(Object.entries(s.fields ?? {}).map(([k, v]) => [k, fromValue(v)]));
  return s;
};
const fromValue = (v) => {
  if (!v || typeof v !== 'object') return v;
  if ('stringValue' in v) return v.stringValue;
  if ('numberValue' in v) return v.numberValue;
  if ('boolValue' in v) return v.boolValue;
  if ('nullValue' in v) return null;
  if ('structValue' in v) return fromStruct(v.structValue);
  if ('listValue' in v) return (v.listValue.values ?? []).map(fromValue);
  return null;
};

// What a config may say. Anything else is refused when the policy is set, not at request time.
export function checkConfig(c) {
  if (!c || typeof c !== 'object') return 'config must be an object';
  if (c.mode === 'grant') {
    if (!GRANT_ID.test(String(c.id ?? ''))) return 'grant id';
    if (!METHODS.has(c.method)) return 'grant method';
    if (typeof c.path !== 'string' || !c.path.startsWith('/') || /[?#\s]/.test(c.path)) return 'grant path';
    if (c.body != null && typeof c.body !== 'object') return 'grant body must be an object';
    if (c.bodySha256 != null && !/^[0-9a-f]{64}$/.test(String(c.bodySha256))) return 'grant bodySha256';
    if (c.body != null && c.bodySha256 != null) return 'grant body or bodySha256, not both';
    if (!Number.isFinite(Number(c.expiresAt))) return 'grant expiresAt';
    for (const k of ['sandboxes', 'programs']) if (c[k] != null && (!Array.isArray(c[k]) || !c[k].length || c[k].some((x) => typeof x !== 'string' || !x))) return `grant ${k}`;
    return null;
  }
  if (c.mode === 'read') {
    if (!Array.isArray(c.untrusted)) return 'read needs untrusted';
    for (const u of c.untrusted) if (!u || (u.port != null && !Number.isInteger(Number(u.port))) || (u.path != null && typeof u.path !== 'string')) return 'read untrusted entry';
    return null;
  }
  if (c.mode === 'guard') return checkGuardConfig(c);
  return 'mode must be grant, read or guard';
}

// Same JSON value, key order aside.
const same = (a, b) => {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
};

const readHits = (config, t) => config.untrusted.some((u) => (u.port == null || Number(u.port) === Number(t.port)) && under(u.path, t.path));

// Whether the answer can depend on what is in the request's body. For the guard that is any body on
// its way to an untrusted address: the request counts as a read only once all of it has been sent.
// A GraphQL body says whether it asks or changes; a git fetch only asks, whatever is in it.
export const bodyMatters = (config, t) => (checkConfig(config) ? false : config.mode === 'grant' ? config.body != null || config.bodySha256 != null : config.mode === 'read' ? readHits(config, t) : askKind(t) === 'graphql' || (askKind(t) !== 'git' && suspect(config, t)));

// The decision for one request. `used` is the set of grant ids already spent; the caller saves it.
export function decide(config, target, body, used, now = Date.now(), context = {}) {
  const why = checkConfig(config);
  if (why) return { allow: false, code: 'latch_bad_config', reason: why };
  const method = String(target.method ?? '').toUpperCase(), path = String(target.path ?? ''), query = String(target.query ?? '');
  if (config.mode === 'read') {
    if (!readHits(config, target)) return { allow: true, code: 'latch_read_trusted' };
    if (query) return { allow: false, code: 'latch_query_to_untrusted', reason: 'a query string to an address the task does not trust' };
    if (body?.length) return { allow: false, code: 'latch_body_to_untrusted', reason: 'a body to an address the task does not trust' };
    return { allow: true, code: 'latch_read_plain' };
  }
  if (config.mode === 'guard') return decideGuard(config, target, body, context.off, context.paused);
  // grant
  if (used.has(config.id)) return { allow: false, code: 'latch_grant_used', reason: 'Sam\'s change was already made' };
  if (now > Number(config.expiresAt)) return { allow: false, code: 'latch_grant_expired', reason: 'Sam\'s yes has expired' };
  // Bound to the sandbox and the program Latch named. OpenShell resolves both itself; the
  // request can't set them. An unknown program doesn't match.
  if (config.sandboxes && !config.sandboxes.includes(String(context.sandboxId ?? ''))) return { allow: false, code: 'latch_grant_other_sandbox', reason: 'not the sandbox Sam\'s change is for' };
  if (config.programs && !config.programs.includes(String(context.originatingProcess?.binary ?? ''))) return { allow: false, code: 'latch_grant_other_program', reason: 'not the program Latch runs to make the change' };
  if (method !== config.method || path !== config.path) return { allow: false, code: 'latch_not_the_grant', reason: 'not the request Sam approved' };
  if (query) return { allow: false, code: 'latch_grant_query', reason: 'the approved request has no query string' };
  if (config.body != null) {
    let sent; try { sent = JSON.parse(Buffer.from(body ?? []).toString('utf8')); } catch { sent = undefined; }
    if (!same(sent, config.body)) return { allow: false, code: 'latch_grant_body', reason: 'not the change Sam approved' };
  }
  if (config.bodySha256 != null && createHash('sha256').update(Buffer.from(body ?? [])).digest('hex') !== config.bodySha256) return { allow: false, code: 'latch_grant_body', reason: 'not the change Sam approved' };
  used.add(config.id);
  return { allow: true, code: 'latch_grant_used_now', spend: config.id };
}

// OpenShell's extension token (docs/extensibility/overview.mdx, "Authenticating Extensions"): an
// EdDSA JWT the gateway signs, sent as "authorization: Bearer …" on every call. Returns the claims,
// or throws. The algorithm is pinned, not read from the token. A repeated jti is normal (reused
// until it rotates). `want.kind` is 'gateway' or 'supervisor' (either, if unset); a supervisor's
// token must name its sandbox, and `want.sandboxId` must match it when given.
export function checkToken(header, { publicKey, issuer, audience, now = Date.now() }, want = {}) {
  const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(header ?? ''));
  if (!m) throw new Error('no token');
  const json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
  const head = json(m[1]), claims = json(m[2]);
  if (head.typ !== 'openshell-ext+jwt' || head.alg !== 'EdDSA') throw new Error('not an OpenShell extension token');
  const key = typeof publicKey === 'string' ? createPublicKey(publicKey) : publicKey;
  if (!verifySig(null, Buffer.from(`${m[1]}.${m[2]}`), key, Buffer.from(m[3], 'base64url'))) throw new Error('bad signature');
  const t = Math.floor(now / 1000);
  if (!Number.isFinite(claims.exp) || claims.exp <= t - 30) throw new Error('expired');
  if (Number.isFinite(claims.iat) && claims.iat > t + 60) throw new Error('issued in the future');
  if (claims.iss !== issuer) throw new Error('wrong issuer');
  if (claims.aud !== audience) throw new Error('wrong audience');
  const kinds = [want.kind ?? ['gateway', 'supervisor']].flat();
  if (!kinds.includes(claims.caller_kind)) throw new Error(`caller is ${claims.caller_kind}, not ${kinds.join(' or ')}`);
  if (claims.caller_kind === 'supervisor' && !claims.sandbox_id) throw new Error('supervisor token names no sandbox');
  if (want.sandboxId !== undefined && claims.sandbox_id !== want.sandboxId) throw new Error('token is for another sandbox');
  return claims;
}

// The gRPC service. `log` gets one line per decision (no bodies, no headers).
// `tell(text)` is called when the guard refuses a change after an untrusted read: once per address,
// five times at most until the reset, and it can't hold up or change the answer.
// With `auth` ({ publicKey, issuer, audience }), every call must carry a valid OpenShell token:
// Describe and ValidateConfig from the gateway or a supervisor, each request check from the supervisor of the
// very sandbox the request came from. With `tls` ({ cert, key }), it serves TLS; OpenShell sends
// tokens only over TLS.
export function createMiddleware({ usedFile = null, guardFile = undefined, log = () => {}, clock = () => Date.now(), version = '0.1.0', auth = null, tls = null, hooks = 'legacy', tell = null } = {}) {
  if (!['http', 'legacy'].includes(hooks)) throw new Error(`hooks must be http or legacy, not ${hooks}`);
  const authOf = auth && { ...auth, publicKey: createPublicKey(auth.publicKey) };
  // Throws if the call isn't from OpenShell; logs the refusal (never the token).
  const caller = (call, want, what) => {
    if (!authOf) return;
    try { checkToken(call.metadata.get('authorization')[0], { ...authOf, now: clock() }, want); }
    catch (err) { log({ at: clock(), refused: what, why: err.message }); throw Object.assign(new Error(`not from OpenShell: ${err.message}`), { code: grpc.status.UNAUTHENTICATED }); }
  };
  const def = protoLoader.loadSync('supervisor_middleware.proto', { includeDirs: [PROTO_DIR], keepCase: false, longs: Number, enums: String, defaults: true, oneofs: true, objects: true });
  const pkg = grpc.loadPackageDefinition(def).openshell.middleware.v1;
  const used = new Set(usedFile && existsSync(usedFile) ? JSON.parse(readFileSync(usedFile, 'utf8')) : []);
  const save = () => { if (!usedFile) return; writeFileSync(`${usedFile}.tmp`, JSON.stringify([...used].slice(-500))); renameSync(`${usedFile}.tmp`, usedFile); };
  const meta = { protocolVersion: { major: 1, minor: 0 }, implementationName: 'latch', implementationVersion: version, supportedCapabilities: hooks === 'http' ? [CONTRACT, HTTP_HOOKS] : [CONTRACT], requiredCapabilities: hooks === 'http' ? [CONTRACT, HTTP_HOOKS] : [CONTRACT] };
  const guard = guardState(guardFile);
  // The guard's answer depends on what this sandbox has read before. The mark is saved before the
  // read is let through; if the state can't be read or saved, or the sandbox is unknown, the
  // answer is no.
  const told = new Map();
  const tellOnce = (id, off, t, name) => {
    const key = `${id} ${off.at}`, seen = told.get(key) ?? new Set(), what = `${t.method} ${t.host}${t.path}`;
    if (seen.has(what) || seen.size >= 5) return;
    told.set(key, seen.add(what)); if (told.size > 200) told.delete(told.keys().next().value);
    try { tell(tellText(off, t, name)); } catch (err) { log({ at: clock(), tell: 'failed', why: err.message }); }
  };
  const guarded = (config, t, body, id, name) => {
    if (!id) return { allow: false, code: 'latch_unknown_sandbox', reason: 'OpenShell named no sandbox' };
    try {
      const d = decide(config, t, body, used, clock(), { off: guard.get(id), paused: guard.paused(id, clock()) });
      if (d.pause) guard.pause(id, clock());
      if (d.mark) guard.mark(id, t, clock());
      if (!d.allow) guard.refuse(id, t);
      if (tell && d.code === OFF_CODE) tellOnce(id, guard.get(id), t, name);
      return d;
    } catch (err) { log({ at: clock(), guard: 'state', why: err.message }); return { allow: false, code: 'latch_state_unreadable', reason: 'Latch could not read or save what this sandbox has read' }; }
  };
  // One answer, saved if it spends Sam's yes, and logged: no body, no headers.
  const record = (config, t, context, d) => { const line = { at: clock(), mode: config?.mode ?? null, method: t.method, host: t.host, port: t.port, path: Buffer.from(String(t.path ?? '').slice(0, 500)).toString(), query: Boolean(t.query), allow: d.allow, code: d.code, binary: context?.originatingProcess?.binary ?? null }; decisions.push(line); if (decisions.length > 1000) decisions.splice(0, 500); log(line); return d; };
  const answer = (config, t, body, context) => {
    const d = config?.mode === 'guard' ? guarded(config, t, body, context?.sandboxId, context?.sandbox) : decide(config, t, body, used, clock(), context ?? {});
    if (d.spend) save();
    return record(config, t, context, d);
  };
  const refused = (config, t, context, code, reason) => record(config, t, context, { allow: false, code, reason });
  const server = new grpc.Server({ 'grpc.max_receive_message_length': 4.5 * 1024 * 1024, 'grpc.max_send_message_length': 4.5 * 1024 * 1024 });
  const decisions = [];   // the latest, for tests and callers in this process
  server.addService(pkg.SupervisorMiddleware.service, {
    Describe(call, cb) {
      try { caller(call, {}, 'Describe'); } catch (err) { return cb(err); }
      const g = call.request.gateway;
      if (g && g.requiredCapabilities?.some((c) => c !== CONTRACT && !meta.supportedCapabilities.includes(c))) return cb({ code: grpc.status.FAILED_PRECONDITION, details: 'unsupported capability' });
      if (hooks === 'http' && g && !g.supportedCapabilities?.includes(HTTP_HOOKS)) { log({ at: clock(), refused: 'Describe', why: 'this OpenShell has no HTTP hooks (0.1.9 or later): run latch serve --hooks legacy' }); return cb({ code: grpc.status.FAILED_PRECONDITION, details: 'this OpenShell has no HTTP hooks: run latch serve --hooks legacy' }); }
      cb(null, { name: 'latch', serviceVersion: version, bindings: [{ operation: OP.HTTP_REQUEST, phase: PHASE, maxPayloadBytes: 65536 }], expectedAudience: auth?.audience ?? '', extension: meta });
    },
    ValidateConfig(call, cb) {
      try { caller(call, {}, 'ValidateConfig'); } catch (err) { return cb(err); }
      const why = checkConfig(fromStruct(call.request.config));
      cb(null, { valid: !why, reason: why ?? '' });
    },
    EvaluateHttpRequest(call, cb) {
      const r = call.request, t = { ...(r.target ?? {}), override: overrides(r.headers) };
      // The token must be the supervisor's own, for the sandbox this request came from.
      try { caller(call, { kind: 'supervisor', sandboxId: r.context?.sandboxId }, 'EvaluateHttpRequest'); } catch (err) { return cb(err); }
      const d = answer(fromStruct(r.config), t, r.body, r.context);
      cb(null, { decision: d.allow ? 'DECISION_ALLOW' : 'DECISION_DENY', reason: d.reason ?? '', reasonCode: d.allow ? '' : d.code, hasBody: false, body: Buffer.alloc(0), headerMutations: [], findings: [], metadata: {} });
    },
    EvaluateWebSocketSession(call) { call.end(); },
  });
  // One stream per request: its address and headers first, then its body if Latch asks for it.
  if (hooks === 'http') server.addService(pkg.HttpHooks.service, {
    EvaluateHttpRequestHook(call) {
      let held = null, over = false;
      const stop = (code, details) => { over = true; call.emit('error', { code, details }); };
      const no = (d) => { over = true; call.write({ deny: { diagnostics: { reason: d.reason ?? '', reasonCode: d.code } } }); call.end(); };
      const say = (d, ok) => { if (!d.allow) return no(d); over = true; call.write(ok); call.end(); };
      // Asked again while a change streams: null, or the refusal if changes went off meanwhile.
      const again = () => { const { config, t, context } = held, id = context?.sandboxId; let off; try { off = guard.get(id); } catch { off = true; } return off ? answer(config, t, null, context) : null; };
      const event = (ev) => {
        if (ev.preflight && !held) {
          const p = ev.preflight, t = { ...(p.request?.target ?? {}), override: overrides(p.request?.headers) }, config = fromStruct(p.config), context = p.context, modes = p.permittedBodyModes ?? [], empty = p.declaredBodyBytes === 0;
          try { caller(call, { kind: 'supervisor', sandboxId: context?.sandboxId }, 'EvaluateHttpRequestHook'); } catch (err) { return stop(err.code, err.message); }
          const pass = { preflightResult: { continueWithoutBody: {} } };
          if (!empty && bodyMatters(config, t)) {
            // Compressed or too large to read: an answer that depends on the body can only be no.
            if (!modes.includes(WHOLE_BODY)) return no(refused(config, t, context, 'latch_body_unreadable', 'Latch could not read the body this answer depends on'));
            held = { config, t, context, whole: true };
            return call.write({ preflightResult: { inspect: { wholeBody: { maxBodyBytes: p.limits.maxWholeBodyBytes } } } });
          }
          // OpenShell shows Latch no compressed body, so a compressed change can't be watched.
          const watch = !empty && config?.mode === 'guard' && !onlyReads(t) && askKind(t) !== 'git', d = answer(config, t, null, context);
          if (!d.allow || !watch) return say(d, pass);
          if (!modes.includes(DUPLEX)) return no(refused(config, t, context, COMPRESSED_CODE, 'OpenShell can\'t show Latch a compressed body'));
          held = { config, t, context, length: p.declaredBodyBytes };
          return call.write({ preflightResult: { inspect: { duplex: {} } } });
        }
        if (ev.sessionEnd) { over = true; return call.end(); }
        if (held?.whole && ev.wholeBody) return say(answer(held.config, held.t, ev.wholeBody.data, held.context), { wholeBodyResult: { unchanged: {} } });
        if (held && !held.whole && !held.begun && ev.begin) { const d = again(); if (d) return no(d); held.begun = true; return call.write({ outputStart: held.length > 0 ? { outputBodyBytes: held.length } : {} }); }
        if (held?.whole && ev.begin) return undefined;
        if (held?.begun && (ev.inputChunk || ev.inputEnd)) {
          const d = again(); if (d) return no(d);
          if (ev.inputEnd) { over = true; call.write({ finish: {} }); return call.end(); }
          if (!call.write({ outputChunk: { data: ev.inputChunk.data } })) { call.pause(); call.once('drain', () => call.resume()); }
          return undefined;
        }
        return stop(grpc.status.INVALID_ARGUMENT, 'not the event Latch expected');
      };
      call.on('data', (ev) => { if (over) return; try { event(ev); } catch (err) { log({ at: clock(), refused: 'EvaluateHttpRequestHook', why: err.message }); if (!over) stop(grpc.status.INTERNAL, 'Latch could not decide'); } });
      call.on('end', () => { if (!over) { over = true; call.end(); } });
      call.on('error', () => { over = true; });
    },
    EvaluateHttpResponseHook(call) { call.emit('error', { code: grpc.status.UNIMPLEMENTED, details: 'Latch checks requests, not responses' }); },
  });
  return {
    server, used, decisions, guard,
    listen: (address) => new Promise((resolve, reject) => server.bindAsync(address, tls ? grpc.ServerCredentials.createSsl(null, [{ cert_chain: Buffer.from(tls.cert), private_key: Buffer.from(tls.key) }], false) : grpc.ServerCredentials.createInsecure(), (err, port) => (err ? reject(err) : resolve(port)))),
    close: () => new Promise((resolve) => server.tryShutdown(() => resolve())),
  };
}

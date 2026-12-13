'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { analyse, checkItem, checkTenant } = require('../src/checks');
const { parseSpec, checkRequire, refresh, load, setList } = require('../src/canirequire');
const { run } = require('../src/index');
const { loadLive } = require('../src/live');
const { checkDep } = require('../src/npm');
const report = require('../src/report');

const FIX = path.join(__dirname, 'fixtures');
const rules = (fs) => fs.map((f) => f.rule);
const action = (code) => analyse(code, { kind: 'action' });

test('parseSpec handles scoped, versioned and sub-path requires', () => {
  assert.deepStrictEqual(parseSpec('auth0@2.42.0'), { name: 'auth0', version: '2.42.0', sub: '' });
  assert.deepStrictEqual(parseSpec('@octokit/rest@20.0.1'), { name: '@octokit/rest', version: '20.0.1', sub: '' });
  assert.deepStrictEqual(parseSpec('lodash/fp'), { name: 'lodash', version: null, sub: '/fp' });
  assert.deepStrictEqual(parseSpec('lodash@4.17.21/fp'), { name: 'lodash', version: '4.17.21', sub: '/fp' });
  assert.deepStrictEqual(parseSpec('@scope/pkg/sub'), { name: '@scope/pkg', version: null, sub: '/sub' });
});

test('checkRequire: natives, listed, unlisted, wrong version', () => {
  assert.strictEqual(checkRequire('crypto').ok, true);
  assert.strictEqual(checkRequire('node:crypto').ok, true);
  assert.strictEqual(checkRequire('./local'), null);
  assert.strictEqual(checkRequire('lodash@4.17.21').ok, true);
  const v = checkRequire('auth0@2.42.0');
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.suggestion, 'auth0@2.43.0');
  const gone = checkRequire('@microsoft/microsoft-graph-client');
  assert.strictEqual(gone.ok, false);
  assert.match(gone.message, /was on Node 18/);
  assert.strictEqual(checkRequire('definitely-not-a-real-module-xyz').ok, false);
});

test('bundled module lists look sane', () => {
  const n22 = load('22'); const n18 = load('18');
  assert.match(n22.node_version, /^v22\./);
  assert.match(n18.node_version, /^v18\./);
  assert.ok(Object.keys(n22.modules).length > 200);
  assert.ok(Object.keys(n18.modules).length > Object.keys(n22.modules).length);
});

test('fs writes are found in every style, reads are not', () => {
  const f = action(`
    const fs = require('fs'); const fsp = require('fs/promises'); const { promises: p2 } = require('fs');
    const { appendFile: af } = require('node:fs'); const fse = require('fs-extra');
    exports.onExecutePostLogin = async (event, api) => {
      fs.readFileSync('/a'); fs.existsSync('/b'); await fsp.readFile('/c');
      await fsp.writeFile('/d', 'x'); await p2.mkdir('/e'); af('/f', 'x', () => {}); fse.outputFileSync('/g', 'x');
      require('fs').unlinkSync('/h'); fs.openSync('/i', 'w'); fs.openSync('/j', 'r');
      fs.createWriteStream('/k');
    };`);
  const lines = f.filter((x) => x.rule === 'fs-write');
  assert.strictEqual(lines.length, 7, JSON.stringify(f, null, 1));
});

test('removed and deprecated Node APIs', () => {
  const f = action(`
    const crypto = require('crypto'); const { createDecipher } = require('node:crypto'); const util = require('util');
    const p = require('punycode');
    exports.onExecutePostLogin = async (event) => {
      crypto.createCipher('a', 'b'); createDecipher('a', 'b'); crypto.createCipheriv('aes-128-cbc', k, iv);
      util.isString('x'); util._extend({}, {}); util.log('x'); util.format('%s', 'ok');
      new Buffer(1); Buffer('x'); Buffer.from('ok');
    };`);
  assert.strictEqual(f.filter((x) => x.rule === 'removed-api').length, 2);
  assert.strictEqual(f.filter((x) => x.rule === 'deprecated-api').length, 6);
});

test('module-level state: per-request writes warn, caches and locals do not', () => {
  const bad = action(`let u; let n = 0; exports.onExecutePostLogin = async (event, api) => { u = event.user; n++; };`);
  assert.deepStrictEqual(rules(bad), ['module-state', 'module-state']);
  const ok = action(`
    let client; const cache = new Map();
    function get() { if (!client) client = makeClient(); return client; }
    exports.onExecutePostLogin = async (event, api) => { let u = event.user; u = 1; cache.set('a', 1); get(); };`);
  assert.deepStrictEqual(rules(ok), []);
  // Rules are not Actions: no module-state rule
  assert.deepStrictEqual(rules(analyse('let a; function f(event){ a = event; }', { kind: 'rule' })), []);
});

test('rule-style bare functions and placeholders parse', () => {
  const f = analyse("function (user, context, callback) { const k = @@KEY@@; const s = '##S##'; callback(null, user, context); }", { kind: 'rule' });
  assert.deepStrictEqual(rules(f), []);
  const bad = analyse('function (user, context, callback) { this is not js }', { kind: 'rule' });
  assert.deepStrictEqual(rules(bad), ['parse-error']);
});

test('"use npm" directive', () => {
  assert.deepStrictEqual(rules(action("'use npm';\nexports.onExecutePostLogin = async () => {};")), ['use-npm']);
  assert.deepStrictEqual(rules(action('/* use npm */\nmodule.exports = 1;')), ['use-npm']);
  assert.deepStrictEqual(rules(action('// we use npmjs packages\nmodule.exports = 1;')), []);
});

test('items: runtimes, hooks, rules', () => {
  assert.ok(rules(checkItem({ kind: 'action', runtime: 'node18-actions', code: '' })).includes('action-runtime'));
  assert.ok(rules(checkItem({ kind: 'action', runtime: 'node16', code: '' })).includes('action-runtime'));
  assert.ok(!rules(checkItem({ kind: 'action', runtime: 'node22', code: '' })).includes('action-runtime'));
  const h = checkItem({ kind: 'hook', trigger: 'post-change-password', code: 'module.exports = function(u, c, cb){ cb(); };' });
  assert.match(h[0].message, /onExecutePostChangePassword/);
  assert.strictEqual(checkItem({ kind: 'rule', code: 'function (u, c, cb) { cb(null, u, c); }' })[0].rule, 'rule-eol');
});

test('tenant runtime', () => {
  assert.strictEqual(checkTenant({ sandbox_version: '18' })[0].severity, 'error');
  assert.deepStrictEqual(checkTenant({ sandbox_version: '22' }), []);
  assert.strictEqual(checkTenant({})[0].severity, 'info');
  assert.strictEqual(checkTenant({ sandbox_version: '22', legacy_sandbox_version: '12' })[0].severity, 'warn');
});

test('directory export fixture: full run', async () => {
  const rep = await run({ path: path.join(FIX, 'dir') });
  assert.strictEqual(rep.summary.scripts, 7);
  assert.deepStrictEqual(rep.summary.kinds, { action: 2, rule: 1, hook: 1, 'db-script': 2, 'social-script': 1 });
  assert.strictEqual(rep.summary.errors, 15);
  assert.strictEqual(rep.summary.warnings, 5);
  const clean = rep.results.find((r) => r.name === 'clean');
  assert.deepStrictEqual(clean.findings, []);
  const getUser = rep.results.find((r) => r.name === 'legacy-db / get_user');
  assert.deepStrictEqual(getUser.findings, []);
});

test('yaml export fixture: inline scripts, placeholders, missing files', async () => {
  const rep = await run({ path: path.join(FIX, 'yaml', 'tenant.yaml') });
  const by = Object.fromEntries(rep.results.map((r) => [r.name, rules(r.findings)]));
  assert.deepStrictEqual(by['add-claims'], ['rule-eol']);
  assert.deepStrictEqual(by.cce, ['hook-eol']);
  assert.deepStrictEqual(by['missing-file'], ['missing-code']);
  assert.deepStrictEqual(by['users / login'], ['require-node22']);
  assert.deepStrictEqual(rep.tenant, []);
});

test('CLI: exit codes and formats', () => {
  const bin = path.join(__dirname, '..', 'bin', 'auth0-node22-check.js');
  const r = spawnSync(process.execPath, [bin, path.join(FIX, 'dir')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /15 errors, 5 warnings/);
  const j = spawnSync(process.execPath, [bin, path.join(FIX, 'dir'), '--format', 'json', '--no-fail'], { encoding: 'utf8' });
  assert.strictEqual(j.status, 0);
  assert.strictEqual(JSON.parse(j.stdout).summary.errors, 15);
  const m = spawnSync(process.execPath, [bin, path.join(FIX, 'dir'), '--format', 'md'], { encoding: 'utf8' });
  assert.match(m.stdout, /^# Auth0 Node 18 → Node 22 readiness/);
  assert.match(m.stdout, /- \[ \] \*\*error\*\*/);
  const none = spawnSync(process.execPath, [bin], { encoding: 'utf8' });
  assert.strictEqual(none.status, 2);
});

function fakeFetch(routes) {
  return async (url) => {
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}) };
    const body = typeof routes[key] === 'function' ? routes[key](url) : routes[key];
    return { ok: true, status: 200, json: async () => body };
  };
}

test('live mode reads the tenant through the Management API (mocked)', async () => {
  const fetch = fakeFetch({
    '/tenants/settings': { sandbox_version: '18' },
    '/actions/actions': { actions: [{ name: 'a1', runtime: 'node18', code: "const fs=require('fs'); exports.onExecutePostLogin = async (event) => { fs.writeFileSync('/x','y'); };", supported_triggers: [{ id: 'post-login' }] }] },
    '/rules': [{ name: 'r1', script: "function (u, c, cb) { require('knex@2.5.1'); cb(null, u, c); }", enabled: true }],
    '/hooks': [{ name: 'h1', triggerId: 'credentials-exchange', script: 'module.exports = function(a,b,c,d,cb){cb(null,{});};', enabled: true }],
    'strategy=auth0': [{ name: 'db', strategy: 'auth0', options: { enabledDatabaseCustomization: true, customScripts: { login: "function login(e, p, cb) { require('bcrypt@3.0.6'); cb(); }" } } }],
    'strategy=oauth2': [],
  });
  const rep = await run({ live: true, domain: 'example.eu.auth0.com', token: 't', fetch });
  assert.strictEqual(rep.summary.scripts, 4);
  assert.deepStrictEqual(rules(rep.tenant), ['tenant-runtime']);
  const by = Object.fromEntries(rep.results.map((r) => [r.name, rules(r.findings)]));
  assert.deepStrictEqual(by.a1, ['action-runtime', 'fs-write']);
  assert.deepStrictEqual(by.r1, ['require-node22', 'rule-eol']);
  assert.deepStrictEqual(by.h1, ['hook-eol']);
  assert.deepStrictEqual(by['db / login'], ['require-node22']);
  await assert.rejects(loadLive({ domain: '', token: '' }), /AUTH0_DOMAIN/);
});

test('npm dependency check (mocked registry)', async () => {
  const fetch = fakeFetch({
    '/old-pkg/1.0.0': { version: '1.0.0', engines: { node: '>=10 <19' } },
    '/dep-pkg/2.0.0': { version: '2.0.0', deprecated: 'use new-pkg' },
    '/fine/3.0.0': { version: '3.0.0', engines: { node: '>=18' } },
  });
  assert.match((await checkDep({ name: 'old-pkg', version: '1.0.0' }, fetch))[0].message, /excludes Node 22/);
  assert.match((await checkDep({ name: 'dep-pkg', version: '2.0.0' }, fetch))[0].message, /deprecated/);
  assert.deepStrictEqual(await checkDep({ name: 'fine', version: '3.0.0' }, fetch), []);
  assert.match((await checkDep({ name: 'missing', version: '1.0.0' }, fetch))[0].message, /not found/);
});

test('refresh module list (mocked endpoint) then restore', async () => {
  const saved = load('22');
  const data = await refresh('22', async (url, o) => {
    assert.strictEqual(o.headers['x-wt-runtime'], 'node22');
    return { ok: true, json: async () => ({ node_version: 'v22.99.0', modules: [{ name: 'only-this', version: '1.0.0' }, { name: 'crypto', version: 'native' }] }) };
  });
  assert.strictEqual(data.node_version, 'v22.99.0');
  assert.strictEqual(checkRequire('lodash').ok, false);
  assert.strictEqual(checkRequire('only-this@1.0.0').ok, true);
  setList('22', saved);
  assert.strictEqual(checkRequire('lodash').ok, true);
});

test('markdown report lists every script', async () => {
  const rep = await run({ path: path.join(FIX, 'dir') });
  const md = report.markdown(rep);
  for (const r of rep.results) assert.ok(md.includes(r.name), r.name);
});

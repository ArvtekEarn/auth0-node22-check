'use strict';
// Loads an auth0-deploy-cli export (directory or YAML format) into a flat list of "items":
// { kind, name, file, code, runtime, deps, trigger, enabled }
// kind: action | action-module | rule | hook | db-script | social-script
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

// auth0-deploy-cli keyword placeholders: @@KEY@@ is replaced by a JSON value at deploy time (often unquoted),
// ##KEY## by a string. Neutralise both so the file parses.
function readJSON(file) {
  const text = fs.readFileSync(file, 'utf8')
    .replace(/([:\[,]\s*)@@([A-Za-z0-9_]+)@@/g, '$1"__$2__"')
    .replace(/@@([A-Za-z0-9_]+)@@/g, '__$1__')
    .replace(/##([A-Za-z0-9_]+)##/g, '__$1__');
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
}

function exists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

// auth0-deploy-cli writes code paths in several styles: "./actions/x/code.js" (relative to the export root),
// "directory/actions/x/code.js" (relative to the root's parent), "./x.js" (relative to the JSON file's folder).
function resolveCode(ref, { root, near }) {
  if (typeof ref !== 'string' || !ref) return null;
  // Inline code (YAML exports sometimes inline scripts; the Management API always does)
  if (/[\n;{}()]/.test(ref) && !/\.js$/.test(ref.trim())) return { code: ref, file: null };
  ref = ref.replace(/\\/g, '/'); // exports made on Windows use backslashes
  const candidates = [];
  if (near) candidates.push(path.resolve(near, ref));
  candidates.push(path.resolve(root, ref));
  candidates.push(path.resolve(path.dirname(root), ref));
  const parts = ref.replace(/^\.\//, '').split(/[\\/]/);
  for (let i = 1; i < parts.length; i++) candidates.push(path.resolve(root, ...parts.slice(i)));
  for (const c of candidates) if (exists(c)) return { code: fs.readFileSync(c, 'utf8'), file: c };
  // Exports made on Windows or macOS may differ in letter case from the path they record.
  for (const c of candidates) {
    const hit = findNoCase(c);
    if (hit) return { code: fs.readFileSync(hit, 'utf8'), file: hit };
  }
  return { code: null, file: ref, missing: true };
}

function findNoCase(abs) {
  const parts = abs.split('/').filter(Boolean);
  let cur = '/';
  for (const part of parts) {
    let entries;
    try { entries = fs.readdirSync(cur); } catch { return null; }
    const hit = entries.find((e) => e === part) || entries.find((e) => e.toLowerCase() === part.toLowerCase());
    if (!hit) return null;
    cur = path.join(cur, hit);
  }
  return exists(cur) ? cur : null;
}

function depsList(deps) {
  if (!deps) return [];
  if (Array.isArray(deps)) return deps.map((d) => ({ name: d.name, version: String(d.version ?? '') }));
  return Object.entries(deps).map(([name, version]) => ({ name, version: String(version) }));
}

function listJSON(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f));
  } catch { return []; }
}

function pushItem(items, base, codeRef, ctx) {
  const r = resolveCode(codeRef, ctx);
  items.push({ ...base, code: r ? r.code : null, file: r ? r.file : null, missing: r ? !!r.missing : true });
}

function fromConnections(items, conns, root, nearFn) {
  for (const c of conns || []) {
    const near = nearFn ? nearFn(c) : root;
    const opts = c.options || {};
    if (c.strategy === 'auth0' && opts.customScripts && opts.enabledDatabaseCustomization !== false) {
      for (const [script, ref] of Object.entries(opts.customScripts)) {
        pushItem(items, { kind: 'db-script', name: `${c.name} / ${script}` }, ref, { root, near });
      }
    }
    if ((c.strategy === 'oauth2' || c.strategy === 'oauth1') && opts.scripts) {
      for (const [script, ref] of Object.entries(opts.scripts)) {
        pushItem(items, { kind: 'social-script', name: `${c.name} / ${script}` }, ref, { root, near });
      }
    }
  }
}

function loadDirectory(root) {
  const items = [];
  let tenant = {};
  if (exists(path.join(root, 'tenant.json'))) tenant = readJSON(path.join(root, 'tenant.json'));

  for (const f of listJSON(path.join(root, 'actions'))) {
    const a = readJSON(f);
    pushItem(items, {
      kind: 'action', name: a.name, runtime: a.runtime, deps: depsList(a.dependencies),
      trigger: (a.supported_triggers || []).map((t) => t.id).join(', '), deployed: a.deployed,
    }, a.code, { root, near: path.dirname(f) });
  }
  for (const f of listJSON(path.join(root, 'action-modules'))) {
    const a = readJSON(f);
    pushItem(items, { kind: 'action-module', name: a.name, runtime: a.runtime, deps: depsList(a.dependencies) },
      a.code, { root, near: path.dirname(f) });
  }
  for (const f of listJSON(path.join(root, 'rules'))) {
    const r = readJSON(f);
    pushItem(items, { kind: 'rule', name: r.name, enabled: r.enabled, order: r.order },
      r.script, { root, near: path.dirname(f) });
  }
  for (const f of listJSON(path.join(root, 'hooks'))) {
    const h = readJSON(f);
    pushItem(items, { kind: 'hook', name: h.name, trigger: h.triggerId, enabled: h.enabled, deps: depsList(h.dependencies) },
      h.script, { root, near: path.dirname(f) });
  }
  // database-connections/<name>/database.json
  const dbDir = path.join(root, 'database-connections');
  let dbs = [];
  try { dbs = fs.readdirSync(dbDir); } catch { /* none */ }
  const dbConns = [];
  for (const d of dbs) {
    const f = path.join(dbDir, d, 'database.json');
    if (exists(f)) dbConns.push({ ...readJSON(f), __near: path.join(dbDir, d), strategy: 'auth0' });
  }
  fromConnections(items, dbConns, root, (c) => c.__near);
  const conns = listJSON(path.join(root, 'connections')).map((f) => ({ ...readJSON(f), __near: path.dirname(f) }));
  fromConnections(items, conns, root, (c) => c.__near);
  return { format: 'directory', root, tenant, items };
}

function loadYaml(file) {
  const root = path.dirname(path.resolve(file));
  // Keyword placeholders (@@X@@, ##X##) are not valid YAML scalars everywhere; neutralise them.
  const text = fs.readFileSync(file, 'utf8').replace(/##([A-Za-z0-9_]+)##/g, '__$1__').replace(/@@([A-Za-z0-9_]+)@@/g, '__$1__');
  const doc = yaml.load(text) || {};
  const items = [];
  for (const a of doc.actions || []) {
    pushItem(items, {
      kind: 'action', name: a.name, runtime: a.runtime, deps: depsList(a.dependencies),
      trigger: (a.supported_triggers || []).map((t) => t.id).join(', '), deployed: a.deployed,
    }, a.code, { root });
  }
  for (const a of doc.actionModules || []) {
    pushItem(items, { kind: 'action-module', name: a.name, runtime: a.runtime, deps: depsList(a.dependencies) }, a.code, { root });
  }
  for (const r of doc.rules || []) pushItem(items, { kind: 'rule', name: r.name, enabled: r.enabled, order: r.order }, r.script, { root });
  for (const h of doc.hooks || []) {
    pushItem(items, { kind: 'hook', name: h.name, trigger: h.triggerId, enabled: h.enabled, deps: depsList(h.dependencies) }, h.script, { root });
  }
  fromConnections(items, (doc.databases || []).map((d) => ({ ...d, strategy: 'auth0' })), root);
  fromConnections(items, doc.connections || [], root);
  return { format: 'yaml', root, tenant: doc.tenant || {}, items };
}

function loadExport(p) {
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    const y = ['tenant.yaml', 'tenant.yml'].map((n) => path.join(p, n)).find(exists);
    const hasDir = ['actions', 'rules', 'hooks', 'database-connections', 'tenant.json'].some((n) => fs.existsSync(path.join(p, n)));
    if (!hasDir && y) return loadYaml(y);
    return loadDirectory(path.resolve(p));
  }
  if (/\.ya?ml$/i.test(p)) return loadYaml(p);
  throw new Error(`Not an auth0-deploy-cli export: ${p} (give the export folder or tenant.yaml)`);
}

module.exports = { loadExport, loadDirectory, loadYaml, depsList, fromConnections };

'use strict';
// Auth0's fixed module list ("Can I require") per runtime. Rules, custom DB scripts and custom social connection
// scripts can only require() these; Actions and Hooks install from npm instead.
const fs = require('fs');
const path = require('path');
const semver = require('semver');

const ENDPOINT = 'https://auth0-internal.us.webtask.io/canirequire';
const cache = {};

function dataFile(runtime) {
  return path.join(__dirname, '..', 'data', `canirequire-node${runtime}.json`);
}

function load(runtime) {
  if (!cache[runtime]) cache[runtime] = JSON.parse(fs.readFileSync(dataFile(runtime), 'utf8'));
  return cache[runtime];
}

function setList(runtime, data) {
  cache[runtime] = data;
}

// Fetch a fresh list (the endpoint behind https://auth0-extensions.github.io/canirequire/).
async function refresh(runtime, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(ENDPOINT, { headers: { 'x-wt-runtime': `node${runtime}` } });
  if (!res.ok) throw new Error(`canirequire: HTTP ${res.status}`);
  const raw = await res.json();
  const modules = {};
  for (const m of raw.modules || []) (modules[m.name] = modules[m.name] || []).push(m.version);
  const data = { source: ENDPOINT, fetched: new Date().toISOString().slice(0, 10), node_version: raw.node_version, modules };
  setList(runtime, data);
  return data;
}

function parseSpec(spec) {
  let s = spec.replace(/^node:/, '');
  let scope = '';
  if (s.startsWith('@')) {
    const i = s.indexOf('/');
    if (i < 0) return { name: s, version: null, sub: '' };
    scope = s.slice(0, i + 1);
    s = s.slice(i + 1);
  }
  let version = null;
  const at = s.indexOf('@');
  if (at > 0) {
    version = s.slice(at + 1);
    s = s.slice(0, at);
  }
  // "name/sub/path" or "name@1.2.3/sub"
  let sub = '';
  const slash = s.indexOf('/');
  if (slash > 0) { sub = s.slice(slash); s = s.slice(0, slash); }
  if (version && version.includes('/')) { sub = version.slice(version.indexOf('/')); version = version.slice(0, version.indexOf('/')); }
  return { name: scope + s, version, sub };
}

function key(v) {
  return semver.valid(v) || semver.coerce(v)?.version || null;
}

function sortVersions(vs) {
  return [...vs].sort((a, b) => {
    const ka = key(a); const kb = key(b);
    if (ka && kb) return semver.rcompare(ka, kb);
    return String(b).localeCompare(String(a));
  });
}

function nearest(version, available) {
  const sorted = sortVersions(available.filter((v) => v !== 'native'));
  const major = semver.coerce(version)?.major;
  const same = sorted.filter((v) => semver.coerce(v)?.major === major);
  return (same[0] || sorted[0]) || null;
}

// Returns null (not checkable: relative path), or { ok, message, suggestion }.
function checkRequire(spec, runtime = '22') {
  if (!spec || spec.startsWith('.') || spec.startsWith('/')) return null;
  const list = load(runtime).modules;
  const { name, version } = parseSpec(spec);
  if (spec.startsWith('node:')) return { ok: true };
  const avail = list[name];
  if (!avail) {
    const old = load('18').modules[name];
    return {
      ok: false,
      message: `require('${spec}'): "${name}" is not in Auth0's Node ${runtime} module list${old ? ` (it was on Node 18: ${sortVersions(old).slice(0, 3).join(', ')})` : ''}. ` +
        'This script will fail after the switch. Use a listed alternative, ask Auth0 support to add it, or move the logic to an Action (Actions install any npm package).',
      suggestion: null,
    };
  }
  if (avail.includes('native')) return { ok: true };
  if (version && !avail.includes(version)) {
    const sug = nearest(version, avail);
    return {
      ok: false,
      message: `require('${spec}'): version ${version} of "${name}" is not in Auth0's Node ${runtime} module list.` +
        (sug ? ` Nearest listed: ${name}@${sug}${semver.coerce(sug)?.major !== semver.coerce(version)?.major ? ' (different major version: check its changelog)' : ''}.` : ''),
      suggestion: sug ? `${name}@${sug}` : null,
    };
  }
  return { ok: true };
}

module.exports = { checkRequire, parseSpec, refresh, load, setList, ENDPOINT };

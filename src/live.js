'use strict';
// Read-only pull of the parts of a tenant that run code, through the Management API.
// Needs a Management API token with read:actions read:rules read:hooks read:connections read:tenant_settings.
const { depsList, fromConnections } = require('./load');

async function getAll(base, token, pathQ, key, fetchImpl) {
  const out = [];
  for (let page = 0; page < 100; page++) {
    const sep = pathQ.includes('?') ? '&' : '?';
    const res = await fetchImpl(`${base}${pathQ}${sep}per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (res.status === 403 || res.status === 404) return { items: out, error: `${pathQ}: HTTP ${res.status}` };
    if (!res.ok) throw new Error(`${pathQ}: HTTP ${res.status}`);
    const body = await res.json();
    const batch = key ? body[key] || [] : body;
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return { items: out };
}

async function loadLive({ domain, token, fetchImpl = globalThis.fetch }) {
  if (!domain || !token) throw new Error('--live needs AUTH0_DOMAIN and AUTH0_TOKEN (a Management API token, read scopes only)');
  const base = `https://${domain.replace(/^https?:\/\//, '').replace(/\/$/, '')}/api/v2`;
  const notes = [];
  const items = [];
  const tRes = await fetchImpl(`${base}/tenants/settings`, { headers: { Authorization: `Bearer ${token}` } });
  const tenant = tRes.ok ? await tRes.json() : {};
  if (!tRes.ok) notes.push(`tenant settings: HTTP ${tRes.status}`);

  const actions = await getAll(base, token, '/actions/actions', 'actions', fetchImpl);
  if (actions.error) notes.push(actions.error);
  for (const a of actions.items) {
    items.push({ kind: 'action', name: a.name, runtime: a.runtime, deps: depsList(a.dependencies), code: a.code || '',
      trigger: (a.supported_triggers || []).map((t) => t.id).join(', '), deployed: a.all_changes_deployed });
  }
  const rules = await getAll(base, token, '/rules', null, fetchImpl);
  if (rules.error) notes.push(rules.error);
  for (const r of rules.items) items.push({ kind: 'rule', name: r.name, enabled: r.enabled, order: r.order, code: r.script || '' });
  const hooks = await getAll(base, token, '/hooks', null, fetchImpl);
  if (hooks.error) notes.push(hooks.error);
  for (const h of hooks.items) {
    items.push({ kind: 'hook', name: h.name, trigger: h.triggerId, enabled: h.enabled, deps: depsList(h.dependencies), code: h.script || '' });
  }
  const db = await getAll(base, token, '/connections?strategy=auth0', null, fetchImpl);
  if (db.error) notes.push(db.error);
  const social = await getAll(base, token, '/connections?strategy=oauth2&strategy=oauth1', null, fetchImpl);
  if (social.error) notes.push(social.error);
  fromConnections(items, [...db.items, ...social.items], process.cwd());
  return { format: 'live', root: domain, tenant, items, notes };
}

module.exports = { loadLive };

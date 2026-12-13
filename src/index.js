'use strict';
const { loadExport } = require('./load');
const { loadLive } = require('./live');
const { checkItem, checkTenant } = require('./checks');
const { checkDep } = require('./npm');
const canirequire = require('./canirequire');

const SEV = { error: 0, warn: 1, info: 2 };

async function run(opts) {
  if (opts.refreshModules) {
    await canirequire.refresh('22', opts.fetch);
    await canirequire.refresh('18', opts.fetch);
  }
  const src = opts.live ? await loadLive({ domain: opts.domain, token: opts.token, fetchImpl: opts.fetch }) : loadExport(opts.path);
  const results = [];
  for (const item of src.items) {
    const findings = checkItem(item);
    if (opts.npm && (item.kind === 'action' || item.kind === 'hook' || item.kind === 'action-module')) {
      for (const d of item.deps || []) {
        try { findings.push(...(await checkDep(d, opts.fetch))); } catch { /* offline: skip */ }
      }
    }
    findings.sort((a, b) => SEV[a.severity] - SEV[b.severity] || (a.line || 0) - (b.line || 0));
    const { code, ...meta } = item;
    results.push({ ...meta, findings });
  }
  const tenant = checkTenant(src.tenant);
  const all = [...tenant, ...results.flatMap((r) => r.findings)];
  const count = (s) => all.filter((f) => f.severity === s).length;
  const kinds = {};
  for (const i of src.items) kinds[i.kind] = (kinds[i.kind] || 0) + 1;
  return {
    tool: 'auth0-node22-check',
    source: { format: src.format, root: src.root, notes: src.notes || [] },
    moduleList: { node22: canirequire.load('22').fetched },
    deadlines: { hooksRemoved: '2027-04-30', node18GraceEnds: '2027-05-10', rulesEndOfLife: '2028-01-31' },
    summary: { scripts: src.items.length, kinds, errors: count('error'), warnings: count('warn'), info: count('info') },
    tenant,
    results,
  };
}

module.exports = { run };

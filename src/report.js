'use strict';
const path = require('path');
const { DOCS } = require('./checks');

const ICON = { error: 'ERROR', warn: 'WARN ', info: 'info ' };
const KIND = { action: 'Action', 'action-module': 'Action module', rule: 'Rule', hook: 'Hook', 'db-script': 'Custom DB script', 'social-script': 'Social connection script' };

function where(r, root) {
  if (!r.file) return '';
  const rel = root && r.file.startsWith('/') ? path.relative(root, r.file) : r.file;
  return rel;
}

function text(rep, { verbose = false } = {}) {
  const out = [];
  const s = rep.summary;
  out.push(`auth0-node22-check: ${s.scripts} scripts read (${Object.entries(s.kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'})`);
  out.push(`Node 18 grace period ends 10 May 2027; Hooks are removed 30 Apr 2027.`);
  out.push('');
  for (const f of rep.tenant) if (verbose || f.severity !== 'info') out.push(`${ICON[f.severity]} Tenant: ${f.message}`);
  for (const r of rep.results) {
    const fs = r.findings.filter((f) => verbose || f.severity !== 'info');
    if (!fs.length) continue;
    out.push('');
    out.push(`${KIND[r.kind] || r.kind} "${r.name}"${r.trigger ? ` [${r.trigger}]` : ''}${r.file ? `  (${where(r, rep.source.root)})` : ''}`);
    for (const f of fs) out.push(`  ${ICON[f.severity]} ${f.line ? `line ${f.line}: ` : ''}${f.message}`);
  }
  const clean = rep.results.filter((r) => !r.findings.some((f) => f.severity !== 'info')).length;
  out.push('');
  out.push(`${s.errors} errors, ${s.warnings} warnings. ${clean} of ${s.scripts} scripts have nothing to fix.`);
  if (rep.source.notes.length) out.push(`Notes: ${rep.source.notes.join('; ')}`);
  out.push(`Module list for Node 22 as of ${rep.moduleList.node22} (refresh with --refresh-modules). Guide: ${DOCS.migrate}`);
  return out.join('\n');
}

function markdown(rep) {
  const s = rep.summary;
  const out = [];
  out.push('# Auth0 Node 18 → Node 22 readiness');
  out.push('');
  out.push(`- Scripts read: **${s.scripts}** (${Object.entries(s.kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'})`);
  out.push(`- **${s.errors} errors**, ${s.warnings} warnings`);
  out.push('- Deadlines: Hooks removed **30 Apr 2027**; Node 18 grace period ends **10 May 2027**; Rules end of life 31 Jan 2028.');
  out.push('');
  if (rep.tenant.length) {
    out.push('## Tenant');
    for (const f of rep.tenant) out.push(`- **${f.severity}**: ${f.message}`);
    out.push('');
  }
  out.push('## Scripts');
  out.push('');
  out.push('| Type | Name | Errors | Warnings |');
  out.push('|---|---|---|---|');
  for (const r of rep.results) {
    const e = r.findings.filter((f) => f.severity === 'error').length;
    const w = r.findings.filter((f) => f.severity === 'warn').length;
    out.push(`| ${KIND[r.kind] || r.kind} | ${r.name}${r.trigger ? ` (${r.trigger})` : ''} | ${e} | ${w} |`);
  }
  out.push('');
  for (const r of rep.results) {
    const fs = r.findings.filter((f) => f.severity !== 'info');
    if (!fs.length) continue;
    out.push(`### ${KIND[r.kind] || r.kind}: ${r.name}`);
    if (r.file) out.push(`\`${where(r, rep.source.root)}\``);
    out.push('');
    for (const f of fs) out.push(`- [ ] **${f.severity}** ${f.line ? `(line ${f.line}) ` : ''}${f.message}`);
    out.push('');
  }
  out.push(`Module list for Node 22 as of ${rep.moduleList.node22}. Auth0 guide: ${DOCS.migrate}`);
  return out.join('\n');
}

module.exports = { text, markdown };

'use strict';
// Optional (--npm): look up each Action/Hook dependency on the npm registry and flag versions that
// declare they don't support Node 22, or that their maintainers deprecated.
const semver = require('semver');

async function checkDep(dep, fetchImpl = globalThis.fetch) {
  const ver = dep.version && dep.version !== 'latest' ? dep.version : 'latest';
  const url = `https://registry.npmjs.org/${dep.name.replace('/', '%2f')}/${encodeURIComponent(ver)}`;
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return [{ rule: 'npm-dependency', severity: 'warn', message: `${dep.name}@${ver} not found on npm.` }];
  if (!res.ok) return [];
  const m = await res.json();
  const out = [];
  const range = m.engines && m.engines.node;
  if (range && semver.validRange(range) && !semver.satisfies('22.12.0', range)) {
    out.push({ rule: 'npm-dependency', severity: 'warn', message: `${dep.name}@${m.version} declares engines.node "${range}", which excludes Node 22: test it or upgrade.` });
  }
  if (m.deprecated) {
    out.push({ rule: 'npm-dependency', severity: 'warn', message: `${dep.name}@${m.version} is deprecated on npm: "${String(m.deprecated).slice(0, 160)}"` });
  }
  return out;
}

module.exports = { checkDep };

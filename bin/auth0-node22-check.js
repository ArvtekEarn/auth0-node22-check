#!/usr/bin/env node
'use strict';
const fs = require('fs');
const { run } = require('../src/index');
const report = require('../src/report');

const HELP = `auth0-node22-check: what breaks when your Auth0 tenant moves from Node 18 to Node 22

Usage:
  auth0-node22-check <export-dir | tenant.yaml> [options]   read an auth0-deploy-cli export (a0deploy export)
  auth0-node22-check --live [options]                       read the tenant (read-only); needs AUTH0_DOMAIN
                                                            and AUTH0_TOKEN (Management API token, read scopes)
Options:
  --format text|json|md   output format (default text)
  --out <file>            write the report to a file
  --npm                   also check Action/Hook dependencies on the npm registry (engines, deprecated)
  --refresh-modules       fetch Auth0's current Node 22 module list instead of the bundled copy
  --verbose               show info lines too
  --no-fail               exit 0 even when errors are found (default: exit 1 on errors, for CI)
`;

async function main(argv) {
  const opts = { format: 'text' };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { process.stdout.write(HELP); return 0; }
    else if (a === '--live') opts.live = true;
    else if (a === '--npm') opts.npm = true;
    else if (a === '--refresh-modules') opts.refreshModules = true;
    else if (a === '--verbose') opts.verbose = true;
    else if (a === '--no-fail') opts.noFail = true;
    else if (a === '--format') opts.format = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a.startsWith('--')) { process.stderr.write(`Unknown option ${a}\n${HELP}`); return 2; }
    else pos.push(a);
  }
  if (!opts.live && !pos[0]) { process.stderr.write(HELP); return 2; }
  opts.path = pos[0];
  opts.domain = process.env.AUTH0_DOMAIN;
  opts.token = process.env.AUTH0_TOKEN;
  const rep = await run(opts);
  const out = opts.format === 'json' ? JSON.stringify(rep, null, 2)
    : opts.format === 'md' ? report.markdown(rep) : report.text(rep, opts);
  if (opts.out) fs.writeFileSync(opts.out, out + '\n');
  else process.stdout.write(out + '\n');
  return rep.summary.errors && !opts.noFail ? 1 : 0;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`auth0-node22-check: ${e.message}\n`);
  process.exitCode = 2;
});

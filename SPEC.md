# auth0-node22-check: SPEC

**What.** A CLI that reads an Auth0 tenant (an `auth0-deploy-cli` export, or the live tenant read-only through the
Management API) and lists what breaks when the tenant moves from the Node 18 runtime to Node 22, plus every Hook that
stops on 30 Apr 2027. Output: text, Markdown checklist (for a ticket) or JSON; exit 1 on errors (for CI).

**Why now (sunset gap).** Auth0 deprecated the Node 18 extensibility runtime on 10 Nov 2026; the grace period ends
**10 May 2027** and covers Actions, Rules, Hooks, custom DB scripts and custom social connection scripts
([Auth0 deprecations](https://auth0.com/docs/troubleshoot/product-lifecycle/deprecations-and-migrations)). Hooks stop
running and are removed on **30 Apr 2027**. Auth0's guide is a manual checklist and says nothing detects filesystem
writes or deprecated APIs ("review those manually"); module checks are one-by-one on the Can I require web page.
Measured 13 Dec 2026: Auth0's Node 22 module list has **300 module names / 467 versions vs 1,118 / 1,940 on Node 18**,
so 824 module names that Rules/DB scripts could `require` on Node 18 are gone. No tool on npm or GitHub (searched
"auth0 node22", "auth0 node 22 migration", "auth0 extensibility node 22": 0 repos). `auth0-deploy-cli` has 520,289
npm downloads a month (13 Nov – 12 Dec 2026), so the export format is what Auth0 shops already have in CI.

**For whom.** Developers and platform teams running an Auth0 tenant with code in it (Actions, Rules, Hooks, custom DB).

**v1 (built, 13 Dec 2026).**
1. Reads directory and YAML exports (paths in every style auth0-deploy-cli writes, Windows backslashes, case
   mismatches, `@@KEY@@`/`##KEY##` placeholders, inline scripts), or `--live` with a read-only Management API token.
2. Errors: tenant runtime < 22; Actions on node12–18; Hooks (with the target Action trigger and handler name);
   filesystem writes (fs, fs/promises, fs-extra, destructured, `require('fs').x`, open with w/a flags, tmp libraries);
   `use npm` directive; `crypto.createCipher/createDecipher` (removed in Node 22); `require('x@v')` in Rules / DB /
   social scripts that is not in Auth0's Node 22 list, with the nearest listed version.
3. Warnings: module-level state written by a handler (Node 22 reuses module scope across executions); util.is*,
   util._extend, util.log, punycode, new Buffer, SlowBuffer, fs.rmdir recursive; legacy runtime override.
4. Optional `--npm`: Action/Hook dependencies whose engines exclude Node 22, or that npm marks deprecated.
5. Bundled module lists from the endpoint behind auth0-extensions.github.io/canirequire (13 Dec 2026), `--refresh-modules`.

**Out of v1.** Rewriting code (Hook → Action converter: `saltukalakus/convert2actions`, 4★, exists for Rules/Hooks);
Action modules over the live API; Extensions; a web UI; a GitHub Action (next, if anyone uses it).

**Tests.** 17 `node:test` tests (fixtures for directory + YAML exports, every rule, false-positive guards, CLI exit
codes and formats, live mode and npm check against mocked fetch). Run on real public exports: nice-digital, narratorai,
XGSPORT, willianantunes, Maptio, auth0-deploy-cli examples; on Auth0's own 88 rule templates (`auth0/rules`).

**Money path (honest).** The CLI is free (MIT). Paid only as (a) a "migration report" service for teams that want it
done, or (b) a $29 Gumroad "CI pack" (GitHub Action + Markdown/HTML report per tenant, multi-tenant). Odds: ~10 % that
it earns ≥ €100 by 31 May 2027. It is a cheap reputation bet with a hard deadline, next to the Firebase kits.

**His time.** 0 now. To go public: his Go on Lab, then earn makes the repo public and (with his npm account, card 22
path) publishes `auth0-node22-check`; ~10 min of his time.

**Kill rule.** If, after publishing, it has < 100 npm downloads/month by 15 Mar 2027 *and* no issue or star from a
stranger, stop work on it (leave it published, no more features). If Auth0 ships its own checker before then, kill
and say so. Stop all work after 10 May 2027 regardless.

**Not near his job.** Identity SaaS tooling; nothing about functional safety, Kollmorgen, its customers or competitors.

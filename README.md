# auth0-node22-check

Find what breaks when your Auth0 tenant moves from **Node 18 to Node 22** (grace period ends **10 May 2027**), and
which **Hooks stop running on 30 Apr 2027**, before your users find out.

```
npx auth0-node22-check ./tenant-export          # folder from `a0deploy export --format directory`
npx auth0-node22-check ./tenant.yaml            # or the YAML format
AUTH0_DOMAIN=acme.eu.auth0.com AUTH0_TOKEN=... npx auth0-node22-check --live   # read-only, from the tenant
```

It reads every Action, Action module, Rule, Hook, custom database script and custom social connection script, and
reports:

| Check | Severity |
|---|---|
| Tenant runtime (`sandbox_version`) below 22, legacy runtime override | error / warn |
| Action on node12/16/18 | error |
| Hook (removed 30 Apr 2027), with the Action trigger and handler to port it to | error |
| Filesystem writes (disabled on Node 22): fs, fs/promises, fs-extra, destructured imports, `open(..., 'w')`, tmp libraries | error |
| `use npm` directive (gone on Node 22) | error |
| `crypto.createCipher` / `createDecipher` (removed in Node 22) | error |
| `require('module@version')` in Rules / DB / social scripts that is not in Auth0's Node 22 module list, with the nearest listed version | error |
| Module-level variables written by a handler (Node 22 reuses module scope across executions) | warn |
| Runtime-deprecated APIs: `util.isArray()` & co, `util._extend`, `util.log`, `punycode`, `new Buffer()`, `SlowBuffer` | warn |
| `--npm`: Action/Hook dependencies whose `engines` exclude Node 22 or that are deprecated on npm | warn |

Options: `--format text|json|md`, `--out file`, `--npm`, `--refresh-modules` (fetch Auth0's current Node 22 module
list instead of the bundled copy), `--verbose`, `--no-fail`. Exit code 1 when errors are found, so it can gate CI.

`--format md` gives a checklist you can paste in a ticket.

## How sure is it?

It reads code, it doesn't run it. Errors are things Auth0's migration guide says break; warnings need a look.
The module list is Auth0's own (the data behind [Can I require](https://auth0-extensions.github.io/canirequire/)),
bundled as of the date printed in each report. Always test in a development tenant before switching the runtime.

`--live` only sends GET requests. Give it a token with read scopes only: `read:actions read:rules read:hooks
read:connections read:tenant_settings`.

Not affiliated with Auth0 or Okta. MIT licence.

'use strict';
const acorn = require('acorn');
const walk = require('acorn-walk');
const { checkRequire } = require('./canirequire');

const DOCS = {
  migrate: 'https://auth0.com/docs/customize/extensibility-runtime/migrate/from-node-18-to-node-22',
  hooks: 'https://auth0.com/docs/customize/actions/migrate/migrate-from-hooks-to-actions',
  canirequire: 'https://auth0-extensions.github.io/canirequire/',
  deprecations: 'https://nodejs.org/api/deprecations.html',
};

// Hook trigger -> Action trigger and handler (Auth0 "Migrate from Hooks to Actions").
const HOOK_TO_ACTION = {
  'credentials-exchange': ['credentials-exchange', 'onExecuteCredentialsExchange'],
  'pre-user-registration': ['pre-user-registration', 'onExecutePreUserRegistration'],
  'post-user-registration': ['post-user-registration', 'onExecutePostUserRegistration'],
  'post-change-password': ['post-change-password', 'onExecutePostChangePassword'],
  'send-phone-message': ['send-phone-message', 'onExecuteSendPhoneMessage'],
};

const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'fs-extra', 'graceful-fs']);
const FS_WRITE = new Set([
  'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'mkdir', 'mkdirSync',
  'mkdtemp', 'mkdtempSync', 'rename', 'renameSync', 'unlink', 'unlinkSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync',
  'copyFile', 'copyFileSync', 'cp', 'cpSync', 'truncate', 'truncateSync', 'symlink', 'symlinkSync', 'link', 'linkSync',
  'outputFile', 'outputFileSync', 'outputJson', 'outputJsonSync', 'writeJson', 'writeJsonSync', 'ensureDir', 'ensureDirSync',
  'ensureFile', 'ensureFileSync', 'move', 'moveSync', 'remove', 'removeSync', 'emptyDir', 'emptyDirSync',
]);
const TMP_MODULES = new Set(['tmp', 'tmp-promise', 'tempy', 'temp']);
const UTIL_IS = new Set(['isArray', 'isBoolean', 'isBuffer', 'isDate', 'isError', 'isFunction', 'isNull', 'isNullOrUndefined',
  'isNumber', 'isObject', 'isPrimitive', 'isRegExp', 'isString', 'isSymbol', 'isUndefined']);

// Code that runs in the Node 22 sandbox but uses require() from Auth0's fixed module list.
const FIXED_LIST_KINDS = new Set(['rule', 'db-script', 'social-script']);

function parse(code) {
  // auth0-deploy-cli keyword placeholders, e.g. @@ENV@@ or ##API_KEY##, are replaced at deploy time.
  const clean = code.replace(/@@[A-Za-z0-9_]+@@/g, 'undefined').replace(/##[A-Za-z0-9_]+##/g, 'undefined');
  const opts = { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
    allowHashBang: true, locations: true };
  const attempts = [
    () => ({ ast: acorn.parse(clean, { ...opts, sourceType: 'script' }), offset: 0 }),
    // Rules and custom DB scripts are bare function expressions: "function (user, context, callback) { ... }"
    () => ({ ast: acorn.parse(`(${clean}\n)`, { ...opts, sourceType: 'script' }), offset: 1, wrapped: true }),
    () => ({ ast: acorn.parse(clean, { ...opts, sourceType: 'module' }), offset: 0 }),
  ];
  let firstErr;
  for (const a of attempts) {
    try { return a(); } catch (e) { firstErr = firstErr || e; }
  }
  const err = new Error(firstErr.message);
  err.loc = firstErr.loc;
  throw err;
}

function requireArg(node) {
  if (node && node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require' &&
      node.arguments.length && node.arguments[0].type === 'Literal' && typeof node.arguments[0].value === 'string') {
    return node.arguments[0].value;
  }
  return null;
}

function memberName(node) {
  if (!node || node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'Literal') return String(node.property.value);
  return null;
}

// Collect identifiers bound to require('<mod>') or require('<mod>').promises, including destructuring.
function collectBindings(ast) {
  const modOf = new Map(); // local name -> module id
  const fnImports = new Map(); // destructured function name -> { mod, fn }
  walk.full(ast, (n) => {
    if (n.type !== 'VariableDeclarator' || !n.init) return;
    let init = n.init;
    if (init.type === 'AwaitExpression') init = init.argument;
    let mod = requireArg(init);
    if (!mod && init.type === 'MemberExpression') {
      const inner = requireArg(init.object);
      if (inner) mod = `${inner}${memberName(init) === 'promises' ? '/promises' : ''}`;
    }
    if (!mod) return;
    if (n.id.type === 'Identifier') modOf.set(n.id.name, mod);
    if (n.id.type === 'ObjectPattern') {
      for (const p of n.id.properties) {
        if (p.type === 'Property' && p.key.type === 'Identifier') {
          const local = p.value.type === 'Identifier' ? p.value.name : p.key.name;
          fnImports.set(local, { mod, fn: p.key.name });
          if (p.key.name === 'promises') modOf.set(local, `${mod}/promises`);
        }
      }
    }
  });
  return { modOf, fnImports };
}

function baseModule(id) {
  return id.replace(/^node:/, '').replace(/\/promises$/, '');
}

function analyse(code, item) {
  const findings = [];
  const add = (rule, severity, message, node, extra = {}) => findings.push({
    rule, severity, message, line: node && node.loc ? node.loc.start.line : undefined, ...extra,
  });

  // "use npm" directive (not available on Node 22). Text search: it lives in comments or a string directive.
  const useNpm = /(^|\n)\s*(\/\/|\/\*|['"])\s*use npm\b/.exec(code);
  if (useNpm) {
    const line = code.slice(0, useNpm.index + useNpm[1].length).split('\n').length;
    add('use-npm', 'error', 'The "use npm" directive is not available on Node 22: declare the dependency explicitly instead.', null, { line });
  }

  let parsed;
  try {
    parsed = parse(code);
  } catch (e) {
    add('parse-error', 'warn', `Could not parse this script (${e.message}); checks skipped, review it by hand.`, null,
      { line: e.loc ? e.loc.line : undefined });
    return findings;
  }
  const { ast } = parsed;
  const { modOf, fnImports } = collectBindings(ast);
  const isMod = (name, mod) => modOf.has(name) && baseModule(modOf.get(name)) === mod;

  walk.full(ast, (n) => {
    // require() checks
    const req = requireArg(n);
    if (req) {
      if (TMP_MODULES.has(req.split('@')[0])) {
        add('fs-write', 'error', `require('${req}') creates temp files; filesystem writes are disabled on Node 22.`, n);
      }
      if (/^(node:)?punycode$/.test(req.split('@')[0])) {
        add('deprecated-api', 'warn', "The built-in 'punycode' module is runtime-deprecated (DEP0040); use the userland 'punycode/' package or URL APIs.", n);
      }
      if (/^(node:)?sys$/.test(req)) add('deprecated-api', 'warn', "require('sys') is deprecated (DEP0025); use 'util'.", n);
      if (FIXED_LIST_KINDS.has(item.kind)) {
        const r = checkRequire(req, '22');
        if (r && !r.ok) add('require-node22', 'error', r.message, n, { suggestion: r.suggestion });
      }
    }

    if (n.type === 'CallExpression') {
      const callee = n.callee;
      const prop = memberName(callee);
      // fs.writeFileSync(...), fs.promises.writeFile(...), fsp.writeFile(...)
      if (prop && FS_WRITE.has(prop)) {
        const obj = callee.object;
        let fsLike = false;
        if (obj.type === 'Identifier') fsLike = (modOf.has(obj.name) && FS_MODULES.has(modOf.get(obj.name).replace(/\/promises$/, ''))) || /^fs/i.test(obj.name);
        if (obj.type === 'MemberExpression' && memberName(obj) === 'promises' && obj.object.type === 'Identifier') {
          fsLike = (modOf.has(obj.object.name) && FS_MODULES.has(modOf.get(obj.object.name))) || /^fs/i.test(obj.object.name);
        }
        const direct = requireArg(obj);
        if (direct && FS_MODULES.has(direct)) fsLike = true;
        if (fsLike) add('fs-write', 'error', `${prop}() writes to the filesystem; filesystem writes are disabled on Node 22 (keep data in memory or send it to an external store).`, n);
        if (prop === 'rmdir' && fsLike && n.arguments.some((a) => a.type === 'ObjectExpression' && a.properties.some((p) => p.key && p.key.name === 'recursive'))) {
          add('deprecated-api', 'warn', 'fs.rmdir(path, { recursive }) is deprecated (DEP0147).', n);
        }
      }
      // Destructured: const { writeFileSync } = require('fs')
      if (callee.type === 'Identifier' && fnImports.has(callee.name)) {
        const { mod, fn } = fnImports.get(callee.name);
        if (FS_MODULES.has(mod.replace(/\/promises$/, '')) && FS_WRITE.has(fn)) {
          add('fs-write', 'error', `${fn}() (from '${mod}') writes to the filesystem; filesystem writes are disabled on Node 22.`, n);
        }
        if (/^(node:)?crypto$/.test(mod) && (fn === 'createCipher' || fn === 'createDecipher')) {
          add('removed-api', 'error', `crypto.${fn}() was removed in Node 22 (DEP0106); use crypto.${fn}iv() with an explicit key and IV.`, n);
        }
      }
      // crypto.createCipher / createDecipher: removed in Node 22.0.0
      if ((prop === 'createCipher' || prop === 'createDecipher') && callee.object.type === 'Identifier' &&
          (isMod(callee.object.name, 'crypto') || callee.object.name === 'crypto')) {
        add('removed-api', 'error', `crypto.${prop}() was removed in Node 22 (DEP0106); use crypto.${prop}iv() with an explicit key and IV.`, n);
      }
      // util.isArray() & co, util._extend, util.log: runtime-deprecated in Node 22
      if (prop && callee.object.type === 'Identifier' && (isMod(callee.object.name, 'util') || callee.object.name === 'util')) {
        if (UTIL_IS.has(prop)) add('deprecated-api', 'warn', `util.${prop}() is runtime-deprecated in Node 22 (prints a warning, removed in Node 23); use a plain type check.`, n);
        if (prop === '_extend') add('deprecated-api', 'warn', 'util._extend() is runtime-deprecated in Node 22 (DEP0060); use Object.assign().', n);
        if (prop === 'log') add('deprecated-api', 'warn', 'util.log() is runtime-deprecated in Node 22 (DEP0059); use console.log().', n);
      }
      // Buffer() without new
      if (callee.type === 'Identifier' && callee.name === 'Buffer') {
        add('deprecated-api', 'warn', 'Buffer() is deprecated (DEP0005); use Buffer.from() / Buffer.alloc().', n);
      }
    }
    if (n.type === 'NewExpression' && n.callee.type === 'Identifier') {
      if (n.callee.name === 'Buffer') add('deprecated-api', 'warn', 'new Buffer() is deprecated (DEP0005); use Buffer.from() / Buffer.alloc().', n);
      if (n.callee.name === 'SlowBuffer') add('deprecated-api', 'warn', 'SlowBuffer is runtime-deprecated in Node 22 (DEP0030); use Buffer.allocUnsafeSlow().', n);
    }
    // fs.open(path, 'w'|'a') and fs.openSync(...)
    if (n.type === 'CallExpression') {
      const prop = memberName(n.callee);
      if ((prop === 'open' || prop === 'openSync') && n.callee.object.type === 'Identifier' &&
          ((modOf.has(n.callee.object.name) && FS_MODULES.has(modOf.get(n.callee.object.name).replace(/\/promises$/, ''))) || /^fs/i.test(n.callee.object.name))) {
        const flag = n.arguments[1];
        if (flag && flag.type === 'Literal' && /[wa+]/.test(String(flag.value))) {
          add('fs-write', 'error', `${prop}() with flag '${flag.value}' opens a file for writing; filesystem writes are disabled on Node 22.`, n);
        }
      }
    }
  });

  // Module-level state in Actions and Action modules: top-level let/var reassigned inside a function.
  if ((item.kind === 'action' || item.kind === 'action-module') && !parsed.wrapped) {
    const topVars = new Map();
    for (const stmt of ast.body) {
      if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'const') {
        for (const d of stmt.declarations) if (d.id.type === 'Identifier') topVars.set(d.id.name, d);
      }
    }
    if (topVars.size) {
      const reported = new Set();
      walk.ancestor(ast, {
        AssignmentExpression(node, _st, ancestors) {
          if (node.left.type === 'Identifier' && topVars.has(node.left.name) && !reported.has(node.left.name) && inFunction(ancestors) && !shadowed(node.left.name, ancestors) &&
              (inHandler(ancestors) || mentionsEvent(node.right))) {
            reported.add(node.left.name);
            add('module-state', 'warn', `Top-level "${node.left.name}" is reassigned inside a handler. On Node 22, module-level code runs once per instance and is reused across executions: per-request data can leak between logins. Move it inside the handler (or keep it only as a cache).`, node);
          }
        },
        UpdateExpression(node, _st, ancestors) {
          if (node.argument.type === 'Identifier' && topVars.has(node.argument.name) && !reported.has(node.argument.name) && inFunction(ancestors) && !shadowed(node.argument.name, ancestors) &&
              inHandler(ancestors)) {
            reported.add(node.argument.name);
            add('module-state', 'warn', `Top-level "${node.argument.name}" is changed inside a handler; on Node 22 module-level state is shared across executions of the same instance.`, node);
          }
        },
      });
    }
  }
  findings.sort((a, b) => (a.line || 0) - (b.line || 0));
  return findings;
}

// Inside an Action handler: a function whose first parameter is named event (exports.onExecuteX = async (event, api) => ...).
function inHandler(ancestors) {
  return ancestors.some((a) => /Function/.test(a.type) && a.params[0] && a.params[0].type === 'Identifier' && a.params[0].name === 'event');
}

function mentionsEvent(node) {
  let found = false;
  walk.full(node, (n) => { if (n.type === 'Identifier' && (n.name === 'event' || n.name === 'api')) found = true; });
  return found;
}

function inFunction(ancestors) {
  return ancestors.some((a) => /Function/.test(a.type));
}

// True if `name` is declared as a parameter or local inside an enclosing function (so it is not the top-level one).
function shadowed(name, ancestors) {
  for (const a of ancestors) {
    if (!/Function/.test(a.type)) continue;
    if (a.params.some((p) => p.type === 'Identifier' && p.name === name)) return true;
    const body = a.body && a.body.body;
    if (Array.isArray(body) && body.some((s) => s.type === 'VariableDeclaration' && s.declarations.some((d) => d.id.type === 'Identifier' && d.id.name === name))) return true;
  }
  return false;
}

const OLD_RUNTIMES = /^node(1[0-8]|[0-9])(\b|-|$)/;

function checkItem(item) {
  const findings = [];
  if (item.kind === 'action' || item.kind === 'action-module') {
    if (item.runtime && OLD_RUNTIMES.test(item.runtime)) {
      findings.push({ rule: 'action-runtime', severity: 'error',
        message: `Runs on ${item.runtime}. Create and deploy a new version with runtime node22 before 10 May 2027.` });
    }
  }
  if (item.kind === 'hook') {
    const map = HOOK_TO_ACTION[item.trigger];
    findings.push({ rule: 'hook-eol', severity: 'error',
      message: `Hooks stop running and are removed on 30 Apr 2027${item.enabled === false ? ' (this one is disabled: delete it or port it)' : ''}. ` +
        (map ? `Port it to an Action on the "${map[0]}" trigger (exports.${map[1]} = async (event, api) => {...}).` : 'Port it to the matching Action trigger.') });
  }
  if (item.kind === 'rule') {
    findings.push({ rule: 'rule-eol', severity: 'info', message: 'Rules follow the tenant runtime (so they move to Node 22 too) and reach end of life on 31 Jan 2028.' });
  }
  if (item.missing) {
    findings.push({ rule: 'missing-code', severity: 'warn', message: `Code file not found (${item.file || 'no path'}); checks skipped.` });
  } else if (item.code) {
    findings.push(...analyse(item.code, item));
  }
  return findings;
}

function checkTenant(tenant) {
  const out = [];
  const sv = tenant && tenant.sandbox_version;
  if (sv !== undefined && sv !== null && sv !== '') {
    const n = parseInt(String(sv), 10);
    if (Number.isFinite(n) && n < 22) {
      out.push({ rule: 'tenant-runtime', severity: 'error',
        message: `Tenant runtime (sandbox_version) is "${sv}". Set it to Node 22 (Dashboard > Settings > Advanced > Extensibility) after testing, before 10 May 2027. Rules, Hooks, custom DB and social scripts follow it.` });
    }
  } else {
    out.push({ rule: 'tenant-runtime', severity: 'info',
      message: 'The export has no sandbox_version: check Dashboard > Settings > Advanced > Extensibility > Runtime by hand (or run with --live).' });
  }
  const lv = tenant && tenant.legacy_sandbox_version;
  if (lv && !/^(22|same)/i.test(String(lv))) {
    out.push({ rule: 'tenant-runtime', severity: 'warn',
      message: `Legacy Extensibility runtime override is "${lv}": set it to Node 22 or "Same as current runtime".` });
  }
  return out;
}

module.exports = { analyse, checkItem, checkTenant, parse, HOOK_TO_ACTION, DOCS };

#!/usr/bin/env node

/**
 * Every gate on a service principal's capabilities goes through ONE rule,
 * `hasServiceCapability` (`packages/api/src/utils/serviceAuthority.ts`, ADR 0066 "Capabilities"): Oxy's own
 * services hold every capability with no grant, a third party only what it was granted.
 *
 * Why a guard: the scope rule (`hasServiceAuthority`) covered first-party since ADR 0049, but each capability gate
 * was written by hand, and the ones that forgot the first-party rule (`safety:notification-delivery:v1`) answered
 * Mention 403 for weeks: every notification written, none delivered live (OxyHQ/Mention#2930).
 *
 * This fails when a file under `packages/api/src` reads `<something>.capabilities.includes|some|every(` itself.
 * The reads below are on a third party's grant or input, or on an application row an operator names, never on a
 * calling principal, and are listed one by one with the reason.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = 'packages/api/src';

/** `file` → the receivers it may read `.capabilities` of, and why. */
const ALLOWED = {
  'packages/api/src/utils/serviceAuthority.ts': ['principal?'],
  // A grant request's own list against what the catalogue offers (third-party OAuth/capability grants).
  'packages/api/src/services/capabilityGrantPolicy.ts': ['input', 'grant'],
  // The delegation a third party asks for in its own grant input.
  'packages/api/src/routes/capabilities.ts': ['input'],
  // A person's Inbox Plus entitlement, not a service.
  'packages/api/src/services/inboxPlusAccess.service.ts': ['access'],
  // The target application row of an operator's catalogue transfer, not the caller.
  'packages/api/src/utils/applicationCapabilities.ts': ['application'],
  // Identity, not a permission: which of Oxy's own services is Kaana's credential validator.
  'packages/api/src/routes/inferenceProviderConnections.ts': ['live'],
};

const GATE = /([A-Za-z_$][\w$]*\??)\.capabilities\??\.(?:includes|some|every)\(/g;

/** The gates in `source` of `file` that skip the rule: `{ line, receiver }`. */
export function violations(file, source) {
  const allowed = new Set(ALLOWED[file] ?? []);
  const found = [];
  const lines = source.split('\n');
  for (const [index, line] of lines.entries()) {
    if (/^\s*(\/\/|\*)/.test(line)) continue;
    for (const match of line.matchAll(GATE)) {
      if (!allowed.has(match[1])) found.push({ line: index + 1, receiver: match[1] });
    }
  }
  return found;
}

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      out.push(...sourceFiles(path));
    } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

const problems = [];
for (const path of sourceFiles(ROOT)) {
  const file = relative('.', path);
  for (const { line, receiver } of violations(file, readFileSync(path, 'utf8'))) {
    problems.push(
      `${file}:${line}: \`${receiver}.capabilities\` read directly; use hasServiceCapability(principal, capability) (Oxy's own services hold every capability, ADR 0066)`,
    );
  }
}

// Mutation controls: the matcher must catch a gate that skips the rule, and pass the helper itself.
assert.deepEqual(
  violations('packages/api/src/routes/x.ts', 'if (!live.capabilities.includes(CAP)) throw err;'),
  [{ line: 1, receiver: 'live' }],
  'a hand-written principal gate must be caught',
);
assert.deepEqual(
  violations(
    'packages/api/src/routes/x.ts',
    'if (!principal.capabilities?.some((c) => c === CAP)) deny();',
  ),
  [{ line: 1, receiver: 'principal' }],
  'an optional-chained gate must be caught',
);
assert.deepEqual(
  violations(
    'packages/api/src/routes/capabilities.ts',
    'if (!coordinator.capabilities.includes(CAP)) deny();',
  ),
  [{ line: 1, receiver: 'coordinator' }],
  'an allowed file must not allow other receivers',
);
assert.deepEqual(
  violations('packages/api/src/routes/x.ts', 'if (!hasServiceCapability(live, CAP)) deny();'),
  [],
  'the helper is the rule',
);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('service capability gates: every one goes through hasServiceCapability');

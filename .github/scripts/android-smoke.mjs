#!/usr/bin/env node
// The signed-in smoke of an app's Android release build (.github/workflows/android-smoke.yml), run on the emulator the workflow
// started: install the APK, launch it, reach Oxy's sign-in screen with the app's own steps, sign in as Oxy's test account, walk
// the screens the app declares, sign out, and fail on any crash (FATAL EXCEPTION, a native fatal signal) or ANR of the app's
// process in logcat, or on the process dying. Every step leaves a screenshot; logcat and the window dumps are kept beside
// them, with the password taken out of anything written.
//
// The app declares its steps in a file of its own (STEPS_FILE), in three parts, each headed by its name on a line of its own:
//   sign-in-from:  from the app's first screen to Oxy's sign-in screen (none given: `tap /^Sign in/`)
//   screens:       once signed in, through the app's main screens
//   sign-out:      what signs the test account out at the end
// Steps, one per line (`#` starts a comment):
//   open <uri>     opens the link in the app (`inbox://settings`) and waits for the screen to settle
//   tap <text>     taps the last element whose text or description is <text> (any case), or matches /<regex>/
//   see <text>     waits until such an element is on screen
//   back           presses Back
//   wait <s>       waits that many seconds (at most 60)
//   shot <name>    keeps a screenshot named <name>
//
// The environment: PACKAGE (the application id), APK (its path), STEPS_FILE (the app's steps; none: sign in only), OXY_TEST_USERNAME (default
// `test`), OXY_TEST_PASSWORD (the secret: only ever typed into the device, never printed or written), OUT (the artifact folder).

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The 1-minute load under which the device counts as quiet (the runner has 4 cores). */
const QUIET_LOAD = 3;

const OPS = new Set(['open', 'tap', 'see', 'back', 'wait', 'shot']);

/** The steps of a list, each `{ op, arg, line }`; an unknown step or a missing argument is an error before anything runs. */
export function parseSteps(text, what = 'steps') {
  const steps = [];
  for (const [index, raw] of String(text ?? '')
    .split('\n')
    .entries()) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const space = line.search(/\s/);
    const op = (space < 0 ? line : line.slice(0, space)).toLowerCase();
    const arg = space < 0 ? '' : line.slice(space + 1).trim();
    if (!OPS.has(op))
      throw new Error(`${what}, line ${index + 1}: "${op}" is not a step (${[...OPS].join(', ')})`);
    if (op !== 'back' && !arg)
      throw new Error(`${what}, line ${index + 1}: ${op} needs an argument`);
    if (op === 'back' && arg) throw new Error(`${what}, line ${index + 1}: back takes no argument`);
    if (op === 'wait' && !(/^\d+$/.test(arg) && Number(arg) <= 60))
      throw new Error(`${what}, line ${index + 1}: wait takes 0 to 60 seconds`);
    if (op === 'shot' && !/^[a-z0-9][a-z0-9-]*$/.test(arg))
      throw new Error(
        `${what}, line ${index + 1}: a shot's name is lowercase letters, digits and dashes`,
      );
    steps.push({ op, arg, line: index + 1 });
  }
  return steps;
}

const PARTS = { 'sign-in-from': 'signInFrom', screens: 'screens', 'sign-out': 'signOut' };

/** An app's steps file: its three parts, each parsed; a line before the first part's name, or a part named twice, is an error. */
export function parseStepsFile(text) {
  const parts = {};
  let current;
  for (const [index, raw] of String(text ?? '')
    .split('\n')
    .entries()) {
    const head = /^([a-z-]+):\s*(#.*)?$/.exec(raw.trim());
    if (head) {
      if (!(head[1] in PARTS))
        throw new Error(
          `line ${index + 1}: "${head[1]}" is not a part (${Object.keys(PARTS).join(', ')})`,
        );
      if (head[1] in parts) throw new Error(`line ${index + 1}: ${head[1]} is named twice`);
      current = head[1];
      parts[current] = '\n'.repeat(index + 1);
      continue;
    }
    if (current) parts[current] += `${raw}\n`;
    else if (raw.replace(/(^|\s)#.*$/, '').trim())
      throw new Error(
        `line ${index + 1}: a step before any part (${Object.keys(PARTS).join(', ')})`,
      );
  }
  const steps = {
    signInFrom: parseSteps('tap /^Sign in/', 'sign-in-from'),
    screens: [],
    signOut: [],
  };
  for (const [name, text] of Object.entries(parts)) steps[PARTS[name]] = parseSteps(text, name);
  return steps;
}

/** What `tap` and `see` look for: `/regex/flags`, or the text itself in any case. */
export function matcher(arg) {
  const regex = /^\/(.+)\/([a-z]*)$/.exec(arg);
  if (regex) {
    const re = new RegExp(regex[1], regex[2]);
    return (value) => re.test(value);
  }
  const wanted = arg.trim().toLowerCase();
  return (value) => value.trim().toLowerCase() === wanted;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value) =>
  value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
    e[0] === '#'
      ? String.fromCodePoint(
          e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)),
        )
      : ENTITIES[e.toLowerCase()],
  );

/** The elements of a `uiautomator dump`, in its order (later ones are drawn over earlier ones). */
export function parseNodes(xml) {
  const nodes = [];
  for (const match of String(xml).matchAll(/<node\s([^>]*?)\/?>/g)) {
    const attrs = {};
    for (const a of match[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = decode(a[2]);
    const b = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attrs.bounds ?? '');
    if (!b) continue;
    nodes.push({
      text: attrs.text ?? '',
      desc: attrs['content-desc'] ?? '',
      cls: attrs.class ?? '',
      pkg: attrs.package ?? '',
      password: attrs.password === 'true',
      enabled: attrs.enabled !== 'false',
      bounds: { x1: +b[1], y1: +b[2], x2: +b[3], y2: +b[4] },
    });
  }
  return nodes;
}

/** The elements whose text or description the step names, that have a size to tap. */
export function findNodes(nodes, arg) {
  const matches = matcher(arg);
  return nodes.filter(
    (n) =>
      n.bounds.x2 > n.bounds.x1 &&
      n.bounds.y2 > n.bounds.y1 &&
      (matches(n.text) || matches(n.desc)),
  );
}

export const center = ({ bounds }) => [
  Math.round((bounds.x1 + bounds.x2) / 2),
  Math.round((bounds.y1 + bounds.y2) / 2),
];

export const isTextField = (n) => n.cls === 'android.widget.EditText';

/** The device shell's word for `input text`: single-quoted, a space as `%s` (input's own). */
export function shellText(value) {
  return `'${String(value).replace(/'/g, "'\\''").replace(/ /g, '%s')}'`;
}

/** A word for the device shell, single-quoted. */
export const shellWord = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

/**
 * The app's crashes and ANRs in a logcat dump: a `FATAL EXCEPTION` whose `Process:` is the app (or one of its processes,
 * `<package>:<name>`), a native `Fatal signal` of its pid's process, or an `ANR in` it. Each with the lines that tell why.
 * Another process's crash is returned apart, as a note: a fresh emulator's own apps sometimes crash.
 */
export function crashes(logcat, pkg) {
  const lines = String(logcat).split('\n');
  const ours = [];
  const others = [];
  const isOurs = (name) => name === pkg || name.startsWith(`${pkg}:`);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('FATAL EXCEPTION')) {
      let proc = '';
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const m = /Process: ([^\s,]+)/.exec(lines[j]);
        if (m) {
          proc = m[1];
          break;
        }
      }
      const block = lines
        .slice(i, i + 40)
        .filter((l) => /AndroidRuntime|FATAL|Process:|\bat\b|Caused by|Exception|Error/.test(l));
      (isOurs(proc) ? ours : others).push({
        kind: 'FATAL EXCEPTION',
        process: proc,
        text: block.join('\n'),
      });
      continue;
    }
    const signal = /Fatal signal .* pid \d+ \(([^)]+)\)/.exec(line);
    if (signal) {
      (isOurs(signal[1]) ? ours : others).push({
        kind: 'fatal signal',
        process: signal[1],
        text: line,
      });
      continue;
    }
    const anr = /ANR in ([^\s(]+)/.exec(line);
    if (anr) {
      (isOurs(anr[1]) ? ours : others).push({
        kind: 'ANR',
        process: anr[1],
        text: lines.slice(i, i + 8).join('\n'),
      });
    }
  }
  return { ours, others };
}

/** The text with every occurrence of the secret taken out. */
export function redact(text, secret) {
  return secret ? String(text).split(secret).join('[redacted]') : String(text);
}

class SmokeFailure extends Error {}

function main() {
  const env = process.env;
  const need = (name) => {
    if (!env[name]) throw new SmokeFailure(`${name} is not set`);
    return env[name];
  };
  const pkg = need('PACKAGE');
  const apk = need('APK');
  const out = env.OUT || 'android-smoke';
  const password = env.OXY_TEST_PASSWORD ?? '';
  if (!password)
    throw new SmokeFailure(
      'The test account password is empty: the caller passes the org secret OXY_TEST_ACCOUNT_PASSWORD.',
    );
  const username = env.OXY_TEST_USERNAME || 'test';
  // No file: launch, `tap /^Sign in/`, sign in, and nothing more (an app that has not declared its steps yet).
  const { signInFrom, screens, signOut } = parseStepsFile(
    env.STEPS_FILE ? readFileSync(env.STEPS_FILE, 'utf8') : '',
  );
  mkdirSync(out, { recursive: true });

  // The one emulator the workflow started, by serial; a physical device or a second device is refused.
  const devices = execFileSync('adb', ['devices'], { encoding: 'utf8' })
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device');
  if (devices.length !== 1 || !devices[0][0].startsWith('emulator-')) {
    throw new SmokeFailure(
      `Expected exactly one emulator, found: ${devices.map(([s]) => s).join(', ') || 'none'}`,
    );
  }
  const serial = devices[0][0];
  const adb = (args, options = {}) =>
    execFileSync('adb', ['-s', serial, ...args], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 120_000,
      ...options,
    });
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  const log = [];
  const note = (text) => {
    console.log(text);
    log.push(text);
  };
  let shots = 0;
  const shot = (name) => {
    const file = `${String(++shots).padStart(2, '0')}-${name}.png`;
    writeFileSync(join(out, file), adb(['exec-out', 'screencap', '-p'], { encoding: 'buffer' }));
    note(`  screenshot ${file}`);
  };
  let dumps = 0;
  const dump = () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const said = adb(['shell', 'uiautomator', 'dump', '/sdcard/window.xml']);
      if (said.includes('dumped to')) {
        const xml = adb(['exec-out', 'cat', '/sdcard/window.xml']);
        writeFileSync(
          join(out, `window-${String(++dumps).padStart(3, '0')}.xml`),
          redact(xml, password),
        );
        return parseNodes(xml);
      }
      sleep(1000);
    }
    return [];
  };

  // The app's health after every step: its process alive, no crash or ANR of it in logcat so far.
  const health = () => {
    const found = crashes(adb(['logcat', '-d', '-b', 'all']), pkg);
    if (found.ours.length) {
      const first = found.ours[0];
      throw new SmokeFailure(
        `${pkg} crashed (${first.kind} in ${first.process}):\n${redact(first.text, password)}`,
      );
    }
    const pid = adb(['shell', `pidof ${pkg} || true`]).trim();
    if (!pid) throw new SmokeFailure(`${pkg} is no longer running`);
  };

  // Android's own permission prompt (notifications, on Android 13+) answered as a person would: Allow.
  const answerPermission = (nodes) => {
    if (!nodes.some((n) => n.pkg.includes('permissioncontroller'))) return false;
    const allow = findNodes(nodes, '/^Allow$/i').at(-1);
    if (!allow) return false;
    note('  Android asked for a permission: Allow');
    adb(['shell', 'input', 'tap', ...center(allow).map(String)]);
    sleep(1000);
    return true;
  };

  const waitFor = (find, what, seconds = 30) => {
    const until = Date.now() + seconds * 1000;
    for (;;) {
      const nodes = dump();
      if (!answerPermission(nodes)) {
        const found = find(nodes);
        if (found) return found;
      }
      health();
      if (Date.now() > until) throw new SmokeFailure(`${what} did not appear within ${seconds}s`);
      sleep(1000);
    }
  };

  // The screen settles when two dumps a second apart show the same elements, at most `seconds` later.
  const settle = (seconds = 10) => {
    const until = Date.now() + seconds * 1000;
    let last = '';
    while (Date.now() < until) {
      const nodes = dump();
      answerPermission(nodes);
      const now = JSON.stringify(nodes.map((n) => [n.text, n.desc, n.bounds]));
      if (now === last) return;
      last = now;
      sleep(1000);
    }
  };

  const tapNode = (node) => adb(['shell', 'input', 'tap', ...center(node).map(String)]);

  const run = (steps, phase) => {
    for (const step of steps) {
      note(`${phase}: ${step.op} ${step.arg}`.trimEnd());
      if (step.op === 'open') {
        adb([
          'shell',
          `am start -W -a android.intent.action.VIEW -d ${shellWord(step.arg)} -p ${pkg}`,
        ]);
        settle();
      } else if (step.op === 'tap') {
        tapNode(waitFor((nodes) => findNodes(nodes, step.arg).at(-1), `"${step.arg}"`));
        settle(5);
      } else if (step.op === 'see') {
        waitFor((nodes) => findNodes(nodes, step.arg).at(-1), `"${step.arg}"`);
      } else if (step.op === 'back') {
        adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
        settle(5);
      } else if (step.op === 'wait') {
        sleep(Number(step.arg) * 1000);
      } else if (step.op === 'shot') {
        shot(step.arg);
      }
      health();
    }
  };

  // Oxy's sign-in: the identifier, then the password (the secret goes only to the device's input; nothing echoes it).
  const signIn = () => {
    note('sign-in: identifier');
    const identifier = waitFor(
      (nodes) => nodes.find((n) => isTextField(n) && !n.password && n.enabled),
      "Oxy's sign-in identifier field",
    );
    tapNode(identifier);
    adb(['shell', `input text ${shellText(username)}`]);
    shot('sign-in-identifier');
    adb(['shell', 'input', 'keyevent', 'KEYCODE_ENTER']);
    const isPasswordField = (n) =>
      n.password || (isTextField(n) && n.enabled && n.text.trim() !== username);
    let field;
    try {
      field = waitFor((nodes) => nodes.find(isPasswordField), 'The password field', 10);
    } catch (error) {
      if (!(error instanceof SmokeFailure) || /crashed|no longer running/.test(error.message))
        throw error;
      note('sign-in: Continue');
      tapNode(waitFor((nodes) => findNodes(nodes, '/^Continue$/i').at(-1), '"Continue"'));
      field = waitFor((nodes) => nodes.find(isPasswordField), 'The password field');
    }
    note('sign-in: password');
    tapNode(field);
    try {
      adb(['shell', `input text ${shellText(password)}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      // The failed command names its arguments, so its error is not passed on.
      throw new SmokeFailure('Typing the password into the device failed');
    }
    shot('sign-in-password');
    adb(['shell', 'input', 'keyevent', 'KEYCODE_ENTER']);
    const same = (n) =>
      n.password || (isTextField(n) && JSON.stringify(n.bounds) === JSON.stringify(field.bounds));
    const until = Date.now() + 45_000;
    let pressedContinue = false;
    for (;;) {
      sleep(2000);
      health();
      const nodes = dump();
      if (!nodes.some(same)) break;
      if (!pressedContinue && Date.now() > until - 35_000) {
        const action = findNodes(nodes, '/^Continue$/i').at(-1);
        if (action) {
          note('sign-in: Continue');
          tapNode(action);
          pressedContinue = true;
        }
      }
      if (Date.now() > until) {
        shot('sign-in-stuck');
        throw new SmokeFailure(
          'The sign-in did not finish within 45s: the password screen is still showing (is the secret right?)',
        );
      }
    }
    settle(15);
    shot('signed-in');
    health();
    note('sign-in: done');
  };

  let failure;
  let signedIn = false;
  try {
    // A device just booted is still compiling and starting its own services: an app launched into that load can miss Android's
    // 5 s input deadline on a frame that takes 1 s on a phone. The launch waits for a quiet device, as a person's phone is.
    const quietBy = Date.now() + 240_000;
    for (;;) {
      const load = Number(adb(['shell', 'cat', '/proc/loadavg']).split(/\s+/)[0]);
      if (load < QUIET_LOAD || Date.now() > quietBy) {
        note(
          `Device load ${load}${load < QUIET_LOAD ? '' : ' (still busy after 4 minutes; launching anyway)'}`,
        );
        break;
      }
      sleep(10_000);
    }
    note(`Installing ${apk} on ${serial}`);
    adb(['install', '-r', apk]);
    adb(['logcat', '-b', 'all', '-c']);
    adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
    waitFor((nodes) => nodes.some((n) => n.pkg === pkg), `${pkg}'s first screen`, 60);
    settle();
    shot('launch');
    health();
    run(signInFrom, 'sign-in-from');
    signIn();
    signedIn = true;
    run(screens, 'screens');
  } catch (error) {
    failure = error;
  }
  if (signedIn) {
    try {
      if (failure && /crashed|no longer running/.test(failure.message)) {
        note('sign-out: skipped, the app is not running (the session ends with the emulator)');
      } else {
        run(signOut, 'sign-out');
        if (signOut.length) shot('signed-out');
      }
    } catch (error) {
      failure ??= error;
    }
  }
  try {
    if (failure) shot('failure');
  } catch {}

  // A crash or ANR of the app: its threads' stacks (Android's ANR traces, a native crash's tombstone) beside logcat, which names
  // only the reason. Reading them needs the device's debug bridge as root, which the Google APIs image allows; that restarts it,
  // so it comes last.
  if (failure && /crashed/.test(failure.message)) {
    try {
      execFileSync('adb', ['-s', serial, 'root'], { encoding: 'utf8', timeout: 60_000 });
      execFileSync('adb', ['-s', serial, 'wait-for-device'], { timeout: 60_000 });
      const traces = adb([
        'shell',
        'for f in /data/anr/* /data/tombstones/tombstone_*; do [ -f "$f" ] && echo "===== $f" && cat "$f"; done; true',
      ]);
      writeFileSync(join(out, 'crash-traces.txt'), redact(traces, password));
      note('  crash-traces.txt: the ANR traces and tombstones');
    } catch (error) {
      note(`  no crash traces: ${redact(String(error.message).split('\n')[0], password)}`);
    }
  }

  // Logcat for the artifact, the password taken out; then every text file written is checked for it once more.
  try {
    writeFileSync(
      join(out, 'logcat.txt'),
      redact(adb(['logcat', '-d', '-b', 'all', '-v', 'threadtime']), password),
    );
    const others = crashes(readFileSync(join(out, 'logcat.txt'), 'utf8'), pkg).others;
    for (const other of others)
      note(`note: ${other.kind} in ${other.process || 'another process'} (not ${pkg})`);
  } catch (error) {
    failure ??= error;
  }
  for (const file of readdirSync(out)) {
    if (!/\.(txt|xml|md)$/.test(file)) continue;
    const text = readFileSync(join(out, file), 'utf8');
    if (text.includes(password)) writeFileSync(join(out, file), redact(text, password));
  }

  const verdict = failure ? `FAILED: ${redact(failure.message, password)}` : 'passed';
  note(`${pkg} signed-in smoke ${verdict}`);
  writeFileSync(join(out, 'steps.txt'), `${log.join('\n')}\n`);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `### ${pkg} signed-in smoke: ${failure ? 'failed' : 'passed'}\n\n\`\`\`\n${redact(log.join('\n'), password)}\n\`\`\`\n`,
    );
  }
  if (failure) {
    console.log(`::error::${redact(failure.message, password).split('\n')[0]}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    const { env } = process;
    console.log(`::error::${redact(error.message, env.OXY_TEST_PASSWORD)}`);
    process.exitCode = 1;
  }
}

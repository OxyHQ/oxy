import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  crashes,
  findNodes,
  parseNodes,
  parseSteps,
  parseStepsFile,
  redact,
  shellText,
  shellWord,
} from './android-smoke.mjs';

test('steps parse one per line, with comments and blank lines', () => {
  assert.deepEqual(
    parseSteps('tap /^Sign in/  # the gate\n\nopen inbox://settings\nback\nwait 3\nshot settings'),
    [
      { op: 'tap', arg: '/^Sign in/', line: 1 },
      { op: 'open', arg: 'inbox://settings', line: 3 },
      { op: 'back', arg: '', line: 4 },
      { op: 'wait', arg: '3', line: 5 },
      { op: 'shot', arg: 'settings', line: 6 },
    ],
  );
});

test('a wrong step is refused before anything runs', () => {
  assert.throws(() => parseSteps('swipe up'), /"swipe" is not a step/);
  assert.throws(() => parseSteps('tap'), /tap needs an argument/);
  assert.throws(() => parseSteps('back now'), /back takes no argument/);
  assert.throws(() => parseSteps('wait 90'), /0 to 60 seconds/);
  assert.throws(() => parseSteps('shot Settings Page'), /lowercase letters/);
});

const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="sh.inbo.app" content-desc="" password="false" enabled="true" bounds="[0,0][1080,2400]">
<node index="0" text="Sign in with Oxy" resource-id="" class="android.view.View" package="sh.inbo.app" content-desc="" password="false" enabled="true" bounds="[100,1800][980,1920]" />
<node index="1" text="" resource-id="" class="android.widget.EditText" package="sh.inbo.app" content-desc="Password" password="true" enabled="true" bounds="[100,900][980,1020]" />
<node index="2" text="Tom &amp; Jerry&#39;s" resource-id="" class="android.view.View" package="sh.inbo.app" content-desc="" password="false" enabled="true" bounds="[0,0][0,0]" />
</node></hierarchy>`;

test('a window dump reads as its elements', () => {
  const nodes = parseNodes(xml);
  assert.equal(nodes.length, 4);
  assert.deepEqual(nodes[2], {
    text: '',
    desc: 'Password',
    cls: 'android.widget.EditText',
    pkg: 'sh.inbo.app',
    password: true,
    enabled: true,
    bounds: { x1: 100, y1: 900, x2: 980, y2: 1020 },
  });
  assert.equal(nodes[3].text, "Tom & Jerry's");
});

test('tap and see find an element by its text or description, exactly in any case or by a regex, and only with a size', () => {
  const nodes = parseNodes(xml);
  assert.equal(findNodes(nodes, 'sign in with oxy').length, 1);
  assert.equal(findNodes(nodes, 'Sign in').length, 0);
  assert.equal(findNodes(nodes, '/^Sign in/').length, 1);
  assert.equal(findNodes(nodes, 'password')[0].cls, 'android.widget.EditText');
  assert.equal(findNodes(nodes, "Tom & Jerry's").length, 0);
});

test("text for the device's input is one quoted word, a space as input's %s", () => {
  assert.equal(shellText('test'), "'test'");
  assert.equal(shellText("it's a $pw;`x`"), "'it'\\''s%sa%s$pw;`x`'");
  assert.equal(shellWord('inbox://search?q=a b'), "'inbox://search?q=a b'");
});

const logcat = `12-19 10:00:00.000  1234  1234 E AndroidRuntime: FATAL EXCEPTION: main
12-19 10:00:00.000  1234  1234 E AndroidRuntime: Process: sh.inbo.app, PID: 1234
12-19 10:00:00.000  1234  1234 E AndroidRuntime: java.lang.IllegalArgumentException: Key "a" was already used.
12-19 10:00:00.000  1234  1234 E AndroidRuntime: 	at androidx.compose.foundation.lazy.layout.LazyLayoutItemProvider.get(X.kt:1)
12-19 10:00:01.000   500   600 E AndroidRuntime: FATAL EXCEPTION: main
12-19 10:00:01.000   500   600 E AndroidRuntime: Process: com.google.android.apps.messaging, PID: 500
12-19 10:00:02.000  1300  1300 F libc    : Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0 in tid 1301 (RenderThread), pid 1300 (sh.inbo.app:push)
12-19 10:00:03.000   400   420 E ActivityManager: ANR in sh.inbo.app (sh.inbo.app/.MainActivity)
12-19 10:00:04.000   400   420 E ActivityManager: ANR in sh.inbo.application.other
`;

test("crashes are the app's processes' fatal exceptions, fatal signals and ANRs; another app's are notes", () => {
  const found = crashes(logcat, 'sh.inbo.app');
  assert.deepEqual(
    found.ours.map((c) => [c.kind, c.process]),
    [
      ['FATAL EXCEPTION', 'sh.inbo.app'],
      ['fatal signal', 'sh.inbo.app:push'],
      ['ANR', 'sh.inbo.app'],
    ],
  );
  assert.match(found.ours[0].text, /Key "a" was already used/);
  assert.deepEqual(
    found.others.map((c) => c.process),
    ['com.google.android.apps.messaging', 'sh.inbo.application.other'],
  );
  assert.deepEqual(crashes('all quiet', 'sh.inbo.app'), { ours: [], others: [] });
});

test('the password is taken out of anything written', () => {
  assert.equal(redact('a s3cret b s3cret', 's3cret'), 'a [redacted] b [redacted]');
  assert.equal(redact('nothing', ''), 'nothing');
});

test("an app's steps file is its three parts, each with its file's line numbers; sign-in-from defaults to Sign in", () => {
  const steps = parseStepsFile(
    '# Inbosh\nscreens:\nopen inbox://sent\nshot sent\n\nsign-out:  # the account settings\nopen inbox://settings/account\ntap Sign out\n',
  );
  assert.deepEqual(steps.signInFrom, [{ op: 'tap', arg: '/^Sign in/', line: 1 }]);
  assert.deepEqual(steps.screens, [
    { op: 'open', arg: 'inbox://sent', line: 3 },
    { op: 'shot', arg: 'sent', line: 4 },
  ]);
  assert.deepEqual(steps.signOut, [
    { op: 'open', arg: 'inbox://settings/account', line: 7 },
    { op: 'tap', arg: 'Sign out', line: 8 },
  ]);
  assert.deepEqual(parseStepsFile('sign-in-from:\ntap Get started\n').signInFrom, [
    { op: 'tap', arg: 'Get started', line: 2 },
  ]);
  assert.throws(() => parseStepsFile('tap Sign in\n'), /a step before any part/);
  assert.throws(() => parseStepsFile('walk:\n'), /"walk" is not a part/);
  assert.throws(() => parseStepsFile('screens:\nscreens:\n'), /screens is named twice/);
  assert.throws(
    () => parseStepsFile('screens:\nswipe up\n'),
    /screens, line 2: "swipe" is not a step/,
  );
});

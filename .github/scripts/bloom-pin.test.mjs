import assert from 'node:assert/strict';
import { test } from 'node:test';

import { holdReason, parseFragment, parsePin, prBody, prOf, seenReason } from './bloom-pin.mjs';

const sha = (c) => c.repeat(40);

test('a pin is one Bloom commit, 40 lowercase hex digits', () => {
  assert.equal(parsePin(`${sha('a')}\n`), sha('a'));
  assert.throws(() => parsePin('main'), /40 lowercase hex/);
  assert.throws(() => parsePin(sha('A')), /40 lowercase hex/);
  assert.throws(() => parsePin(`${sha('a')}\n${sha('b')}\n`), /40 lowercase hex/);
  assert.throws(() => parsePin(''), /40 lowercase hex/);
});

test("a fragment's front matter is read with its quotes taken off", () => {
  const fields = parseFragment(
    '---\npackage: \'@oxy.so/bloom-language\'\nbump: minor\nsection: Changed\nexisting: changed\nopt-in: "`.bottomBar(mode: .floating)`"\n---\n\n- text: with a colon\n',
  );
  assert.deepEqual(fields, {
    package: '@oxy.so/bloom-language',
    bump: 'minor',
    section: 'Changed',
    existing: 'changed',
    'opt-in': '`.bottomBar(mode: .floating)`',
  });
  assert.deepEqual(parseFragment('- no front matter'), {});
});

test('only a fragment that cannot be read for what apps see holds the bump', () => {
  assert.equal(holdReason({ existing: 'unchanged', section: 'Added' }), '');
  assert.equal(holdReason({ existing: 'unchanged', section: 'Breaking' }), '');
  // Says how apps switch it on, or who approved it as global by design: merges once CI is green.
  assert.equal(holdReason({ existing: 'changed', 'opt-in': '`.mode(.floating)`' }), '');
  assert.equal(
    holdReason({ existing: 'changed', approved: 'the owner, 2026-12-14: one send glyph' }),
    '',
  );
  // Neither, or no `existing` at all (written before the field): held for a person.
  assert.match(holdReason({ existing: 'changed' }), /neither `opt-in:` nor `approved:`/);
  assert.match(holdReason({ section: 'Added' }), /does not say/);
  assert.match(holdReason({ existing: 'maybe' }), /does not say/);
});

test('what apps already see is named, the approved global changes said as such', () => {
  assert.equal(seenReason({ existing: 'unchanged' }), '');
  assert.equal(seenReason({ existing: 'changed', 'opt-in': '`.x`' }), 'opt-in: `.x`');
  assert.match(
    seenReason({
      existing: 'changed',
      approved: 'the owner, 2026-12-14: one send glyph in every app',
    }),
    /^\*\*global by design, every app gets it\*\*: approved: the owner, 2026-12-14: one send glyph in every app$/,
  );
});

test("a squashed subject's pull request number is taken apart", () => {
  assert.deepEqual(prOf('Bottom bar keeps its mode (#2089)'), {
    subject: 'Bottom bar keeps its mode',
    number: '2089',
  });
  assert.deepEqual(prOf('No number'), { subject: 'No number', number: '' });
});

test('the description names held changes and never links Bloom pull requests', () => {
  const body = prBody({
    from: sha('a'),
    to: sha('b'),
    commits: [{ sha: sha('c'), subject: 'Bottom bar <modes> (#2066)' }],
    fragments: [
      {
        path: 'changes/bottom.md',
        fields: { package: 'p', section: 'Changed', existing: 'changed', 'opt-in': '`.x`' },
      },
    ],
    held: [{ path: 'changes/bottom.md', reason: 'changes what apps already see; opt-in: `.x`' }],
  });
  assert.match(body, /Held for a person/);
  assert.match(body, /`changes\/bottom\.md`: changes what apps already see; opt-in: `\.x`/);
  assert.match(body, /`Bloom #2066` Bottom bar modes/);
  assert.doesNotMatch(body, /OxyHQ\/Bloom#|\/pull\//);

  const clean = prBody({ from: sha('a'), to: sha('b'), commits: [], fragments: [], held: [] });
  assert.match(clean, /merges once CI is green/);
  assert.doesNotMatch(clean, /Held for a person/);

  // Approved global changes merge, and are listed first, before the opt-ins.
  const seen = prBody({
    from: sha('a'),
    to: sha('b'),
    commits: [],
    fragments: [],
    held: [],
    seen: [
      {
        path: 'changes/send.md',
        reason: '**global by design, every app gets it**: approved: the owner',
      },
      { path: 'changes/dock.md', reason: 'opt-in: `.docked`' },
    ],
  });
  assert.match(seen, /merges once CI is green/);
  assert.match(seen, /What apps already see changes[\s\S]*send\.md[\s\S]*dock\.md/);
});

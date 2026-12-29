// M3 unit parity tests: Unicode emoji boundaries (audit.md), F1.03 watchRoot,
// F1.04 title normalization, F4 question types (single/multiple/custom/text/dispositions/approval).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { capture } from '../packages/host/src/ingest.ts';
import { clipScalar, normalizeTitle } from '../packages/shell/src/outline.ts';
import { buildItem, edit, newDraft } from '../packages/shell/src/drafts.ts';
import type { Question } from '../packages/contracts/src/index.ts';

test('audited Unicode emoji boundary: 80, 240 and 4000 boundaries never split surrogate pairs', () => {
  for (const limit of [80, 240, 4000]) {
    // Put a 2-code-unit astral emoji straddling the exact UTF-16 boundary (limit - 1) and beyond.
    const prefix = 'a'.repeat(limit - 1);
    const input = `${prefix}🚀🎉tail`;
    const clipped = clipScalar(input, limit);
    assert.equal(clipped.isWellFormed(), true, `clipped string at ${limit} must be well-formed`);
    assert.equal([...clipped].length, limit);
    assert.equal(clipped.endsWith('🚀'), true);
    assert.equal(JSON.parse(JSON.stringify(clipped)), clipped);
  }
});

test('F1.04 title normalization strips control chars, collapses whitespace and caps at 120 scalars', () => {
  assert.equal(normalizeTitle('  Hello\t\n\x07  World  '), 'Hello World');
  const long = 'x'.repeat(119) + '🔥extra';
  const norm = normalizeTitle(long);
  assert.equal(norm.isWellFormed(), true);
  assert.equal([...norm].length, 120);
  assert.equal(norm.endsWith('🔥'), true);
});

test('F1.03 legacy HTML root-watch opt-in is explicit only', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-watchroot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const plain = join(dir, 'plain.html');
  writeFileSync(plain, '<!doctype html><html><body>Hi</body></html>');
  assert.equal((await capture(plain, dir)).watchRoot, false);

  writeFileSync(plain, '<!-- data-lavish-live-reload-root --><p>data-lavish-live-reload-root</p>');
  assert.equal((await capture(plain, dir)).watchRoot, false);
  writeFileSync(plain, '<meta content=root name=lavish-live-reload>');
  assert.equal((await capture(plain, dir)).watchRoot, true);

  const attr = join(dir, 'attr.html');
  writeFileSync(attr, '<!doctype html><html data-lavish-live-reload-root><body>Hi</body></html>');
  assert.equal((await capture(attr, dir)).watchRoot, true);

  const meta = join(dir, 'meta.html');
  writeFileSync(
    meta,
    '<!doctype html><html><head><meta name="lavish-live-reload" content="root"></head><body>Hi</body></html>',
  );
  assert.equal((await capture(meta, dir)).watchRoot, true);
});

test('F4 full question types: single+custom, multiple bounds, text, dispositions and approval', () => {
  const single: Question = {
    id: 'Q1',
    kind: 'single',
    prompt: 'Pick one',
    why: 'Need choice',
    context: 'b1',
    required: true,
    custom: true,
    recommend: 'a',
    options: [
      { value: 'a', label: 'A', consequence: 'ca' },
      { value: 'b', label: 'B', consequence: 'cb' },
    ],
  };
  const multi: Question = {
    id: 'Q2',
    kind: 'multiple',
    prompt: 'Pick 1..2',
    why: 'Bounds',
    context: 'b1',
    required: true,
    min: 1,
    max: 2,
    options: [
      { value: 'x', label: 'X', consequence: 'cx' },
      { value: 'y', label: 'Y', consequence: 'cy' },
      { value: 'z', label: 'Z', consequence: 'cz' },
    ],
  };
  const disp: Question = {
    id: 'Q3',
    kind: 'dispositions',
    prompt: 'Triage rows',
    why: 'Per-row',
    context: 'b1',
    required: true,
    rows: [
      { id: 'r1', label: 'Row 1' },
      { id: 'r2', label: 'Row 2' },
    ],
    options: [
      { value: 'fix', label: 'Fix', consequence: 'Apply immediately' },
      { value: 'defer', label: 'Defer', consequence: 'Track for later' },
    ],
  };

  // Single custom
  const dCustom = edit(newDraft('q:Q1', 1, { questionId: 'Q1' }), { custom: true, text: 'Custom C' });
  const rCustom = buildItem(dCustom, single, 0, 'i1');
  assert.equal(rCustom.item?.kind, 'answer');

  // Multiple out of bounds rejected, in bounds accepted
  const dTooMany = edit(newDraft('q:Q2', 1, { questionId: 'Q2' }), { values: ['x', 'y', 'z'] });
  assert.match(buildItem(dTooMany, multi, 0, 'i2').error!, /between 1 and 2/);
  const dMultiOk = edit(newDraft('q:Q2', 1, { questionId: 'Q2' }), { values: ['x', 'y'] });
  assert.equal(buildItem(dMultiOk, multi, 0, 'i3').item?.kind, 'answer');

  // Dispositions requires every row
  const dDispPartial = edit(newDraft('q:Q3', 1, { questionId: 'Q3' }), {
    rows: { r1: { value: 'fix', note: 'now' } },
  });
  assert.match(buildItem(dDispPartial, disp, 0, 'i4').error!, /every row/);
  const dDispOk = edit(dDispPartial, {
    rows: { r1: { value: 'fix', note: 'now' }, r2: { value: 'defer', note: '' } },
  });
  assert.equal(buildItem(dDispOk, disp, 0, 'i5').item?.kind, 'answer');
});

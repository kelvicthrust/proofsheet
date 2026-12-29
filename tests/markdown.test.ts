import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInline, parseMarkdown } from '../packages/shell/src/markdown.ts';

test('parses GFM pipe tables including code-span pipes and escaped pipes', () => {
  const md = [
    '### Contract',
    '',
    '| Principal | Action | Rule |',
    '| :--- | :---: | ---: |',
    '| CLI | `open \\| revise` | Use `a | b` safely |',
    '| Browser | `POST /reconnect` | Fixed msg |',
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { kind: 'heading', level: 3, text: 'Contract' });
  assert.equal(blocks[1]?.kind, 'table');
  if (blocks[1]?.kind === 'table') {
    assert.deepEqual(blocks[1].headers, ['Principal', 'Action', 'Rule']);
    assert.deepEqual(blocks[1].align, ['left', 'center', 'right']);
    assert.deepEqual(blocks[1].rows, [
      ['CLI', '`open \\| revise`', 'Use `a | b` safely'],
      ['Browser', '`POST /reconnect`', 'Fixed msg'],
    ]);
  }
});

test('parses mixed nested bullet and numbered lists with continuation lines', () => {
  const md = [
    '- **Verified binary:** `/Applications/Orca.app/bin/orca`',
    '  checked permissions.',
    '- **Caught two gaps:**',
    '  1. **Scratch-dir mismatch:** `source.workspaceId` vs `ORCA_CHAT_SCRATCH_DIR`',
    '  2. **Terminal routing:** `orca orchestration send`',
    '- **Quoting:** safe.',
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.kind, 'list');
  if (blocks[0]?.kind === 'list') {
    assert.equal(blocks[0].ordered, false);
    assert.equal(blocks[0].items.length, 3);
    assert.deepEqual(blocks[0].items[0]?.lines, [
      '**Verified binary:** `/Applications/Orca.app/bin/orca`',
      'checked permissions.',
    ]);
    assert.equal(blocks[0].items[1]?.children.length, 1);
    const sub = blocks[0].items[1]?.children[0];
    assert.equal(sub?.ordered, true);
    assert.equal(sub?.items.length, 2);
    assert.equal(
      sub?.items[0]?.lines[0],
      '**Scratch-dir mismatch:** `source.workspaceId` vs `ORCA_CHAT_SCRATCH_DIR`',
    );
    assert.equal(sub?.items[1]?.lines[0], '**Terminal routing:** `orca orchestration send`');
    assert.equal(blocks[0].items[2]?.lines[0], '**Quoting:** safe.');
  }
});

test('parses nested inline code inside bold and enforces https? link allowlist', () => {
  const nodes = parseInline(
    '**Verified live `orca agent show` envelope:** see [docs](https://example.com) and [bad](javascript:alert(1))',
  );
  assert.deepEqual(nodes, [
    {
      kind: 'bold',
      children: [
        { kind: 'text', value: 'Verified live ' },
        { kind: 'code', value: 'orca agent show' },
        { kind: 'text', value: ' envelope:' },
      ],
    },
    { kind: 'text', value: ' see ' },
    {
      kind: 'link',
      href: 'https://example.com',
      children: [{ kind: 'text', value: 'docs' }],
    },
    { kind: 'text', value: ' and [bad](javascript:alert(1))' },
  ]);
});

test('parses blockquotes, horizontal rules, and fenced code blocks', () => {
  const md = ['> Quoted line', '> - Nested item', '', '---', '', '```ts', 'const x = 1;', '```'].join('\n');
  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]?.kind, 'blockquote');
  assert.deepEqual(blocks[1], { kind: 'hr' });
  assert.deepEqual(blocks[2], { kind: 'code', language: 'ts', body: 'const x = 1;' });
});

test('compact aligned tables end before a following heading containing pipes', () => {
  const blocks = parseMarkdown('Name | Cost\n:- | -:\nA \\| B | 10\n## Plan | Risks | Decisions');
  assert.deepEqual(blocks, [
    { kind: 'table', headers: ['Name', 'Cost'], align: ['left', 'right'], rows: [['A | B', '10']] },
    { kind: 'heading', level: 2, text: 'Plan | Risks | Decisions' },
  ]);
});

test('blank lines preserve nested lists and parent numbering', () => {
  const blocks = parseMarkdown('1. Prepare\n\n   - First\n\n   - Second\n\n2. Deliver');
  assert.equal(blocks.length, 1);
  const list = blocks[0];
  assert.ok(list?.kind === 'list' && list.ordered);
  assert.equal(list.items.length, 2);
  assert.deepEqual(
    list.items[0]?.children[0]?.items.map((item) => item.lines),
    [['First'], ['Second']],
  );
});

test('indented headings after tables retain all text across pipe boundaries', () => {
  const blocks = parseMarkdown('  A | B\n  - | -\n  a | b\n  ## Plan | Risks | Decisions');
  assert.deepEqual(blocks, [
    { kind: 'table', headers: ['A', 'B'], align: [null, null], rows: [['a', 'b']] },
    { kind: 'heading', level: 2, text: 'Plan | Risks | Decisions' },
  ]);
});

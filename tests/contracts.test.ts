import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validatePacket,
  validateBatch,
  canonical,
  parseStrict,
  validateDecision,
  validateLibraryCatalog,
} from '../packages/contracts/src/index.ts';
const load = (name: string) => JSON.parse(readFileSync('docs/tech/' + name + '.example.json', 'utf8'));
test('canonical contracts, safe decoding and author mistakes', () => {
  assert.equal(canonical({ z: 1, a: [false, '5'] }), '{"a":[false,"5"],"z":1}');
  for (const value of ['{"a":2,"a":1}', '{"a":1,"\\u0061":2}', '1e999', '[1]x', '{"a":"\\udc00"}'])
    assert.throws(() => parseStrict(value));
  const packet = load('packet');
  validatePacket(packet);
  assert.throws(() => validatePacket({ ...packet, style: 'color:red' }));
  for (const [k, v] of [
    ['context', 'no-block'],
    ['recommend', 'missing'],
    ['options', [packet.questions[0].options[0], packet.questions[0].options[0]]],
  ] as const) {
    const bad = structuredClone(packet);
    bad.questions[0][k] = v;
    assert.throws(() => validatePacket(bad));
  }
  assert.throws(() => validatePacket({ ...packet, documents: [...packet.documents, ...packet.documents] }));
  const batch = load('batch');
  validateBatch(batch);
  assert.throws(() => validateBatch({ ...batch, items: [] }));
  assert.throws(() => validateBatch({ ...batch, items: [...batch.items, batch.items[0]] }));
  assert.throws(() => validateDecision({ kind: 'approve' }));

  const openapi = JSON.parse(readFileSync('docs/tech/http.openapi.json', 'utf8')) as {
    paths: Record<string, Record<string, unknown>>;
  };
  assert.ok(openapi.paths['/v1/reviews/{review}/libraries']?.get);
  validateLibraryCatalog({
    libraries: [{ id: 'infra', count: 1 }],
    items: [{ ref: 'infra/Server', library: 'infra', name: 'Server', elements: [{ type: 'rectangle' }] }],
    skipped: [],
  });
  assert.throws(() => validateLibraryCatalog({ libraries: [], items: [{ ref: 'bad' }], skipped: [] }));
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const schema = JSON.parse(read('../../docs/tech/batch.schema.json'));

test('homepage sign-in examples carry a redacted grant only in the fragment', () => {
  const source = read('../src/components/SecondInkHome.astro');
  const links = source.match(/https?:\/\/127\.0\.0\.1:\d+\/r\/[^\s<]+/g);
  assert.ok(links?.length);
  for (const link of links) {
    const url = new URL(link);
    assert.equal(url.search, '');
    assert.match(new URLSearchParams(url.hash.slice(1)).get('grant') ?? '', /^(?:…|\.{3})$/);
  }
});

function checkFields(value, shape) {
  for (const key of shape.required) assert.ok(Object.hasOwn(value, key), 'Missing ' + key);
  for (const key of Object.keys(value)) assert.ok(Object.hasOwn(shape.properties, key), 'Unexpected ' + key);
}

test('demo sends sentence and screen annotations in a V1 batch', () => {
  // Exercise the component handlers without requiring a browser in the docs unit suite.
  const source = read('../src/components/SecondInkHome.astro');
  const element = () => Object.assign(new EventTarget(), {
    classList: { toggle() {} }, append() {}, replaceChildren() {}, focus() {}, setAttribute() {},
    click() { this.dispatchEvent(new Event('click')); },
  });
  const controls = Object.fromEntries([...source.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => [id, element()]));
  const targets = [...source.matchAll(/<button\s[^>]*data-target-id="([^"]+)"/g)].map(([, targetId]) =>
    Object.assign(element(), { dataset: { targetId } }));
  const root = { querySelectorAll: () => targets, querySelector: element };
  const document = { querySelector: () => root, getElementById: (id) => controls[id], createElement: element };
  runInNewContext(stripTypeScriptTypes(source.match(/<script>([\s\S]*?)<\/script>/)[1]), { document });

  const note = '<img src=x> "test"';
  targets[0].click();
  controls.siComposerInput.value = note;
  controls.siComposerInput.dispatchEvent(new Event('input'));
  controls.siQueueBtn.click();
  targets.at(-1).click();
  controls.siExampleBtn.click();
  controls.siQueueBtn.click();
  controls.siSendBtn.click();

  const batch = JSON.parse(controls.siHandoffCode.textContent);
  checkFields(batch, schema);
  assert.equal(batch.schemaVersion, 1);
  assert.match(batch.digest, new RegExp(schema.$defs.digest.pattern));
  assert.equal(batch.items.length, 2);
  assert.equal(new Set(batch.items.map(item => item.id)).size, 2);
  assert.equal(batch.items[0].note, note);
  for (const [index, item] of batch.items.entries()) {
    const kind = index === 0 ? 'range' : 'element';
    assert.equal(item.kind, 'annotation');
    checkFields(item, schema.$defs.item.oneOf.find(s => s.properties.kind.const === 'annotation'));
    assert.equal(item.anchor.kind, kind);
    checkFields(item.anchor, schema.$defs.anchor.oneOf.find(s => s.properties.kind.const === kind));
    assert.ok(item.anchor.quote && item.note);
  }
});

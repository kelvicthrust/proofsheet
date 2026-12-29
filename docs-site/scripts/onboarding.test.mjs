import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('sign-in guidance and exact grant deadlines agree across the site, skill and contracts', () => {
  const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  for (const path of [
    'README.md',
    'SECURITY.md',
    'docs-site/src/components/SecondInkHome.astro',
    'docs-site/src/content/docs/guides/building-from-source.md',
    'docs-site/src/content/docs/guides/quickstart.md',
    'docs-site/src/content/docs/guides/remote-access-and-security.md',
    'skills/proofsheet/playbooks/v1/handoff.md',
    'docs/tech/interfaces.md',
  ]) {
    const page = read(path);
    assert.match(page, /30[- ]min/i, path);
    assert.doesNotMatch(page, /(?:grant|link|sign-in|single-use)[^\n.]{0,75}\b(?:5|five)[- ]min/i, path);
  }
  assert.match(read('docs/tech/data.md'), /pairing grant.*1,800,000 ms/);
  assert.match(read('docs/tech/quality.md'), /1,799,999 ms.*1,800,000 ms/);
});

test('reviewer guides describe only available closure controls', () => {
  for (const guide of ['authoring-packets', 'reviewing', 'recovery-and-operations']) {
    const path = new URL(`../src/content/docs/guides/${guide}.md`, import.meta.url);
    assert.doesNotMatch(readFileSync(path, 'utf8'), /\*+Send & End\*+/, guide);
  }
});

test('agent onboarding shows both Claude Code and Codex skill invocations', () => {
  const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const skill = read('skills/proofsheet/SKILL.md');
  assert.match(skill, /^name: proofsheet$/m);
  assert.match(skill, /^\$ARGUMENTS$/m);

  for (const path of [
    'README.md',
    'docs-site/src/components/SecondInkHome.astro',
    'docs-site/src/content/docs/guides/quickstart.md',
    'docs-site/src/content/docs/guides/agent-integration.md',
  ]) {
    const page = read(path);
    assert.match(page, /(?:`|<code>)\/proofsheet(?:`|<\/code>)/, path + ' missing slash command');
    assert.match(page, /\$proofsheet\b/, path + ' missing Codex skill mention');
  }
});

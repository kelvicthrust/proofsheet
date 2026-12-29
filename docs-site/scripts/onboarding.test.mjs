import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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

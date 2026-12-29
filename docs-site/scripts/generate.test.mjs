import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { generate, renderPage } from './generate.mjs';

const REPO_ROOT = resolve(new URL('../..', import.meta.url).pathname);

test('renders all four Proofsheet source-backed pages from real repository files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proofsheet-docs-gen-'));
  try {
    const docs = join(dir, 'docs');
    mkdirSync(docs, { recursive: true });
    const manifest = JSON.parse(
      readFileSync(new URL('../generation.json', import.meta.url), 'utf8'),
    );
    generate(REPO_ROOT, docs, manifest);

    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    const version = readFileSync(join(docs, 'generated/version.md'), 'utf8');
    assert.match(version, /data-generated-page="version"/);
    assert.match(version, /`proofsheet-cli`/);
    assert.match(version, new RegExp(`\`${pkg.version.replaceAll('.', '\\.')}\``));
    assert.match(version, /`>=26\.15 <27`/);

    const cli = readFileSync(join(docs, 'generated/cli-reference.md'), 'utf8');
    assert.match(cli, /data-generated-page="cli-reference"/);
    assert.match(cli, /## Publish/);
    assert.match(cli, /## Listen and answer/);
    assert.match(cli, /## Manage/);
    assert.match(cli, /PROOFSHEET_HOME/);

    const playbooks = readFileSync(join(docs, 'generated/playbooks.md'), 'utf8');
    assert.match(playbooks, /data-generated-page="playbooks"/);
    for (const id of ['plan', 'comparison', 'explanation', 'diagram', 'table', 'code', 'slides', 'input']) {
      assert.match(playbooks, new RegExp(`### \`${id}\``));
    }

    const api = readFileSync(join(docs, 'generated/http-api.md'), 'utf8');
    assert.match(api, /data-generated-page="http-api"/);
    assert.match(api, /\/v1\/reviews\/\{review\}\/batches/);
    assert.match(api, /\/v1\/reviews\/\{review\}\/libraries/);
    assert.match(api, /`LibraryCatalog`/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects malformed or drifted sources across all custom adapters', () => {
  assert.throws(
    () =>
      renderPage(
        { slug: 'version', title: 'V', provenance: 'pkg', format: 'package-version' },
        JSON.stringify({ name: 'proofsheet', version: 'not-semver' }),
      ),
    /semver/,
  );

  assert.throws(
    () =>
      renderPage(
        { slug: 'cli', title: 'CLI', provenance: 'main.ts', format: 'cli-help' },
        'export const NOT_HELP = "missing";',
      ),
    /HELP/,
  );

  assert.throws(
    () =>
      renderPage(
        { slug: 'playbooks', title: 'PB', provenance: 'guide.ts', format: 'playbooks' },
        "const playbooks: Record<string, string> = {\n  plan: ['# Playbook: plan', '- one'].join('\\n'),\n};\nconst DESIGN_GUIDE = ['# D', '- x'].join('\\n');",
      ),
    /expected 8 built-in playbooks/,
  );

  assert.throws(
    () =>
      renderPage(
        { slug: 'api', title: 'API', provenance: 'openapi', format: 'openapi' },
        JSON.stringify({ openapi: '3.1.0', paths: {}, components: { schemas: {} } }),
      ),
    /zero paths/,
  );
});

test('rejects unmanaged files inside generated/ and duplicate slugs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proofsheet-docs-unmanaged-'));
  try {
    const root = join(dir, 'repo');
    const docs = join(dir, 'docs');
    mkdirSync(join(docs, 'generated'), { recursive: true });
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'VERSION'), '1.0.0\n');
    writeFileSync(join(docs, 'generated/stray.md'), '# hand-written\n');
    assert.throws(
      () =>
        generate(root, docs, [
          { slug: 'version', source: 'VERSION', format: 'version', title: 'V', provenance: 'VERSION' },
        ]),
      /unmanaged/,
    );
    assert.throws(
      () =>
        generate(root, docs, [
          { slug: 'version', source: 'VERSION', format: 'version', title: 'V', provenance: 'VERSION' },
          { slug: 'version', source: 'VERSION', format: 'version', title: 'V2', provenance: 'VERSION' },
        ]),
      /duplicate/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

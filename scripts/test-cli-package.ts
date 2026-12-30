import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const ALLOWED_ROOT_FILES = new Set([
  'package.json',
  'README.md',
  'LICENSE',
  'SECURITY.md',
  'THIRD_PARTY_NOTICES.md',
]);

const ALLOWED_PREFIXES = ['dist/', 'skills/proofsheet/', 'examples/field-guide/'];

const FORBIDDEN_PATTERNS = [
  /(?:^|\/)\.{1,2}(?:\/|$)|\\|\/\//,
  /(?:^|\/)(?:\.npmrc|\.netrc|id_rsa|id_ed25519)$|\.(?:key|pem|p12|pfx)$/i,
  /(?:^|\/)\.env(?:\.|$)/i,
  /(?:^|\/)\.git(?:\/|$)/,
  /(?:^|\/)tests\//,
  /\.map$/i,
  /\.tgz$/i,
  /docs\/proofsheet-plan\.html$/,
  /(?:^|\/)dist\/web\/excalidraw\/fonts\/(?:Xiaolai|Assistant)(?:\/|$)/,
  /(?:^|\/)dist\/web\/assets\/(?:kaa|[a-z]{2,3}-[A-Z]{2,3})-[A-Za-z0-9_-]+\.js$/,
  /(?:^|\/)dist\/web\/assets\/(?:gitGraphDiagram|infoDiagram|kanban-definition|pieDiagram|requirementDiagram|swimlanesDiagram|diagram)\b/,
  /(?:^|\/)dist\/web\/assets\/(?:cytoscape|cose-bilkent|mermaid-parser|katex|swimlanes|architectureDiagram|mindmap-definition|wardleyDiagram|cynefinDiagram|ebnfDiagram|abnfDiagram|pegDiagram|railroadDiagram|ishikawaDiagram|vennDiagram)\b/,
];

const PRIVATE_TEXT_RE = /\/(?:Users|home)\/|\b[\w-]+\.ts\.net\b|#grant=[\w-]{30,}/i;

export function verifyTarballText(textFile: string, body: string): void {
  assert.ok(!PRIVATE_TEXT_RE.test(body), `Private machine text leaked into ${textFile}`);
}

export function verifyTarballEntries(entries: string[]): void {
  assert.ok(entries.length > 0, 'Tarball must not be empty');
  const required = [
    'package/package.json',
    'package/README.md',
    'package/LICENSE',
    'package/SECURITY.md',
    'package/THIRD_PARTY_NOTICES.md',
    'package/dist/cli/src/index.js',
    'package/dist/web/index.html',
    'package/skills/proofsheet/SKILL.md',
    'package/examples/field-guide/proofsheet.json',
  ];
  const entrySet = new Set(entries);
  for (const item of required) {
    assert.ok(entrySet.has(item), `Tarball is missing required file: ${item}`);
  }
  for (const entry of entries) {
    assert.ok(entry.startsWith('package/'), `Unexpected tarball entry outside package/: ${entry}`);
    const rel = entry.slice('package/'.length);
    for (const pattern of FORBIDDEN_PATTERNS) {
      assert.ok(!pattern.test(rel), `Forbidden file in tarball: ${rel}`);
    }
    const allowed = ALLOWED_ROOT_FILES.has(rel) || ALLOWED_PREFIXES.some((prefix) => rel.startsWith(prefix));
    assert.ok(allowed, `Unexpected file outside package allowlist: ${rel}`);
  }
}

export async function testCliPackage(tarballPath: string): Promise<{
  tarball: string;
  sha256: string;
  version: string;
  entryCount: number;
}> {
  const archive = resolve(tarballPath);
  const bytes = readFileSync(archive);
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  verifyTarballEntries(entries);

  const pkg = JSON.parse(
    execFileSync('tar', ['-xOzf', archive, 'package/package.json'], { encoding: 'utf8' }),
  ) as { name: string; version: string };
  assert.equal(pkg.name, 'proofsheet-cli', 'Packed package name must be proofsheet-cli');

  for (const textFile of [
    'package/README.md',
    'package/skills/proofsheet/SKILL.md',
    'package/package.json',
  ]) {
    const body = execFileSync('tar', ['-xOzf', archive, textFile], { encoding: 'utf8' });
    verifyTarballText(textFile, body);
  }

  const scratch = mkdtempSync(join(tmpdir(), 'ps-pkg-'));
  const home = join(scratch, 'h');
  const installDir = join(scratch, 'app');
  const env = {
    ...process.env,
    PROOFSHEET_HOME: home,
    PROOFSHEET_NO_OPEN: '1',
  };
  let started = false;
  const bin = join(installDir, 'node_modules', '.bin', 'proofsheet');

  try {
    mkdirSync(installDir, { recursive: true });
    writeFileSync(
      join(installDir, 'package.json'),
      JSON.stringify({ name: 'proofsheet-tarball-smoke', private: true }),
    );
    execFileSync(
      'npm',
      [
        'install',
        '--prefix',
        installDir,
        '--omit=dev',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        archive,
      ],
      { stdio: 'pipe', env },
    );

    const help = execFileSync(bin, ['--help'], { encoding: 'utf8', env });
    assert.match(help, new RegExp(`proofsheet ${pkg.version.replaceAll('.', '\\.')}`));

    const versionOut = execFileSync(bin, ['--version'], { encoding: 'utf8', env }).trim();
    assert.equal(versionOut, pkg.version);

    const designOut = execFileSync(bin, ['design'], { encoding: 'utf8', env });
    assert.ok(designOut.length > 100, 'proofsheet design returned empty output');

    const playbookOut = execFileSync(bin, ['playbook', 'plan'], { encoding: 'utf8', env });
    assert.ok(playbookOut.length > 50, 'proofsheet playbook plan returned empty output');

    const sample = join(
      installDir,
      'node_modules',
      'proofsheet-cli',
      'examples',
      'field-guide',
      'proofsheet.json',
    );
    const validateRaw = execFileSync(bin, ['validate', '--json', '--', sample], {
      encoding: 'utf8',
      env,
    });
    const validated = JSON.parse(validateRaw) as { ok: boolean };
    assert.equal(validated.ok, true, 'proofsheet validate --json failed');

    const openRaw = execFileSync(bin, ['open', '--json', '--', sample], {
      encoding: 'utf8',
      env,
    });
    started = true;
    const opened = JSON.parse(openRaw) as {
      ok: boolean;
      result?: { url?: string; review?: string };
    };
    assert.equal(opened.ok, true, 'proofsheet open --json failed');
    assert.ok(opened.result?.url, 'proofsheet open did not return a URL');
    assert.ok(opened.result?.review, 'proofsheet open did not return a review ID');

    const response = await fetch(opened.result.url.split('#')[0]!);
    assert.equal(response.status, 200, `Expected HTTP 200 from live review shell, got ${response.status}`);
    const html = await response.text();
    assert.match(html, /Proofsheet/i, 'Served review shell missing Proofsheet title');

    const statusRaw = execFileSync(bin, ['status', '--json', '--review', opened.result.review], {
      encoding: 'utf8',
      env,
    });
    const status = JSON.parse(statusRaw) as { ok: boolean };
    assert.equal(status.ok, true, 'proofsheet status --json failed');

    execFileSync(bin, ['stop'], { encoding: 'utf8', env });
    started = false;
  } finally {
    if (started) {
      try {
        execFileSync(bin, ['stop'], { stdio: 'ignore', env });
      } catch {
        // Best-effort teardown on failure.
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }

  return { tarball: archive, sha256, version: pkg.version, entryCount: entries.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
  };
  const target = process.argv[2] ?? join(ROOT, 'release-artifacts', `${pkg.name}-${pkg.version}.tgz`);
  const summary = await testCliPackage(target);
  console.log(
    `Verified ${summary.tarball} (v${summary.version}, ${summary.entryCount} entries, sha256 ${summary.sha256}).`,
  );
}

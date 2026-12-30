import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  checkReleaseVersion,
  compareStableVersions,
  readProtocolVersion,
  readSkillCliVersion,
  selectReleaseVersion,
} from '../scripts/check-release-version.ts';
import {
  bump,
  evaluateLabelRelease,
  formatNotes,
  highestLabel,
  refreshedNotes,
  updateVersionFiles,
} from '../scripts/prepare-label-release.ts';
import { checkLatestTag, publishReleaseNpm, tarballIntegrity } from '../scripts/publish-release-npm.ts';
import { verifyTarballEntries, verifyTarballText } from '../scripts/test-cli-package.ts';
import {
  ALLOWED_EXCALIDRAW_LOCALE_CHUNKS,
  ALLOWED_MERMAID_DIAGRAM_CHUNKS,
  isAllowedExcalidrawLocaleChunk,
  isAllowedMermaidChunk,
  pruneExcalidrawLocalesPlugin,
  pruneMermaidBundlePlugin,
  shouldCopyExcalidrawFont,
  stripExcalidrawXiaolaiPlugin,
  stripXiaolaiFontMetadata,
} from '../scripts/bundle-plugins.mjs';

function makeTempRepo(options: {
  version: string;
  protocolVersion?: string;
  skillVersion?: string;
  skillText?: string;
  isPrivate?: boolean;
  notes?: string | null;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'ps-rel-'));
  mkdirSync(join(dir, 'packages', 'cli', 'src'), { recursive: true });
  mkdirSync(join(dir, 'skills', 'proofsheet'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'releases'), { recursive: true });
  const pkg: Record<string, unknown> = {
    name: 'proofsheet-cli',
    version: options.version,
  };
  if (options.isPrivate) pkg.private = true;
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(
    join(dir, 'packages', 'cli', 'src', 'protocol.ts'),
    `export const PROTOCOL = 1;\nexport const VERSION = '${options.protocolVersion ?? options.version}';\n`,
  );
  writeFileSync(
    join(dir, 'skills', 'proofsheet', 'SKILL.md'),
    options.skillText ?? `Run \`npx -y proofsheet-cli@${options.skillVersion ?? options.version} --help\`.\n`,
  );
  if (options.notes !== null) {
    writeFileSync(
      join(dir, 'docs', 'releases', `v${options.version}.md`),
      options.notes ?? `# What's new in v${options.version}\n\n- Release summary.\n`,
    );
  }
  return dir;
}

describe('check-release-version', () => {
  it('validates stable versions and compares semver numerically', () => {
    assert.equal(selectReleaseVersion('0.1.0'), '0.1.0');
    assert.equal(selectReleaseVersion('1.10.2'), '1.10.2');
    assert.throws(() => selectReleaseVersion('0.1.0-beta.1'), /stable X\.Y\.Z/);
    assert.throws(() => selectReleaseVersion('01.0.0'), /stable X\.Y\.Z/);
    assert.equal(compareStableVersions('0.2.0', '0.1.9'), 1);
    assert.equal(compareStableVersions('0.10.0', '0.2.0'), 1);
    assert.equal(compareStableVersions('0.1.0', '0.1.0'), 0);
    assert.equal(compareStableVersions('0.1.0', '0.1.1'), -1);
  });

  it('rejects an unpinned invocation even alongside a valid pin', () => {
    for (const command of ['npx proofsheet-cli', 'npx --yes proofsheet-cli', 'npx -y proofsheet-cli@']) {
      assert.throws(() => readSkillCliVersion('npx -y proofsheet-cli@0.1.5 design\n' + command + ' open'));
    }
  });

  it('accepts valid bumps and initial public transition, and rejects mismatches or missing notes', () => {
    const repo = makeTempRepo({ version: '0.2.0' });
    try {
      assert.equal(checkReleaseVersion({ root: repo, previous: '0.1.0' }), '0.2.0');
      assert.equal(checkReleaseVersion({ root: repo, previous: '0.2.0' }), '');
      assert.throws(
        () => checkReleaseVersion({ root: repo, previous: '0.3.0' }),
        /must be newer than 0\.3\.0/,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }

    const initialPublic = makeTempRepo({ version: '0.1.0', isPrivate: false });
    try {
      assert.equal(
        checkReleaseVersion({
          root: initialPublic,
          previous: '0.1.0',
          previousPrivate: true,
          hasPublishedRelease: false,
        }),
        '0.1.0',
      );
      assert.equal(
        checkReleaseVersion({
          root: initialPublic,
          previous: '0.1.0',
          previousPrivate: true,
          hasPublishedRelease: true,
        }),
        '',
      );
    } finally {
      rmSync(initialPublic, { recursive: true, force: true });
    }

    const mismatched = makeTempRepo({ version: '0.2.0', protocolVersion: '0.1.0' });
    try {
      assert.throws(
        () => checkReleaseVersion({ root: mismatched, previous: '0.1.0' }),
        /versions must match/,
      );
    } finally {
      rmSync(mismatched, { recursive: true, force: true });
    }

    const mismatchedSkill = makeTempRepo({ version: '0.2.0', skillVersion: '0.1.0' });
    try {
      assert.throws(
        () => checkReleaseVersion({ root: mismatchedSkill, previous: '0.1.0' }),
        /skills\/proofsheet\/SKILL\.md.*versions must match/,
      );
    } finally {
      rmSync(mismatchedSkill, { recursive: true, force: true });
    }

    const unpinnedSkill = makeTempRepo({
      version: '0.2.0',
      skillText: 'Run `npx -y proofsheet-cli --help`.\n',
    });
    try {
      assert.throws(() => checkReleaseVersion({ root: unpinnedSkill, previous: '0.1.0' }), /unpinned/);
    } finally {
      rmSync(unpinnedSkill, { recursive: true, force: true });
    }

    assert.equal(readSkillCliVersion('`npx -y proofsheet-cli@0.1.5 --help`'), '0.1.5');
    assert.throws(
      () =>
        readSkillCliVersion('`npx -y proofsheet-cli@0.1.5 --help` and `npx -y proofsheet-cli@0.1.4 design`'),
      /conflicting pinned/,
    );
    assert.throws(() => readSkillCliVersion('no cli invocation here'), /at least one pinned/);
    assert.doesNotThrow(() => checkReleaseVersion());

    const missingNotes = makeTempRepo({ version: '0.2.0', notes: null });
    try {
      assert.throws(
        () => checkReleaseVersion({ root: missingNotes, previous: '0.1.0' }),
        /Create docs\/releases\/v0\.2\.0\.md/,
      );
    } finally {
      rmSync(missingNotes, { recursive: true, force: true });
    }

    const emptyNotes = makeTempRepo({
      version: '0.2.0',
      notes: "# What's new in v0.2.0\n\n",
    });
    try {
      assert.throws(() => checkReleaseVersion({ root: emptyNotes, previous: '0.1.0' }), /needs the heading/);
    } finally {
      rmSync(emptyNotes, { recursive: true, force: true });
    }
  });
});

describe('prepare-label-release', () => {
  it('keeps edited draft notes through a higher bump without reintroducing rewritten entries', () => {
    const notes = refreshedNotes(
      'owner/repo',
      'v0.1.0',
      'main',
      '0.1.0',
      '0.2.0',
      [
        { commit: 'old', number: 1, title: 'Rewritten change' },
        { commit: 'new', number: 2, title: 'New feature' },
      ],
      '0.1.1',
      (command, ...args) => {
        if (command === 'log') return args.some((arg) => arg.startsWith('--grep=')) ? 'a'.repeat(40) : '';
        if (command === 'merge-base') return '';
        if (command === 'rev-list') return 'old';
        if (command === 'show' && args[0]?.endsWith(':docs/releases/v0.1.1.md'))
          return "# What's new in v0.1.1\n\nReviewed text.";
        throw new Error('Unknown draft revision');
      },
    );
    assert.match(notes, /^# What's new in v0\.2\.0\n\nReviewed text\./);
    assert.match(notes, /New feature/);
    assert.doesNotMatch(notes, /Rewritten change/);
  });
  it('picks the highest release label and computes semver bumps', () => {
    assert.equal(bump('0.1.0', 'release:patch'), '0.1.1');
    assert.equal(bump('0.1.5', 'release:minor'), '0.2.0');
    assert.equal(bump('0.9.3', 'release:major'), '1.0.0');
    assert.equal(highestLabel([{ labels: [{ name: 'documentation' }] }]), undefined);
    assert.equal(
      highestLabel([{ labels: [{ name: 'release:patch' }] }, { labels: [{ name: 'release:minor' }] }]),
      'release:minor',
    );
    assert.equal(
      highestLabel([{ labels: [{ name: 'release:minor' }] }, { labels: [{ name: 'release:major' }] }]),
      'release:major',
    );
  });

  it('escapes PR titles and preserves reviewed notes', () => {
    const first = formatNotes('0.1.1', 'kelvicthrust/proofsheet', [
      { number: 12, title: 'Fix <dialog> & @mention `code` [edge]' },
    ]);
    assert.match(first, /^# What's new in v0\.1\.1\n\n/);
    assert.match(first, /&lt;dialog&gt; &amp; &#64;mention \\`code\\` \\\[edge\\\]/);
    assert.match(first, /https:\/\/github\.com\/kelvicthrust\/proofsheet\/pull\/12/);

    const merged = formatNotes(
      '0.1.1',
      'kelvicthrust/proofsheet',
      [{ number: 15, title: 'Add keyboard shortcut' }],
      "# What's new in v0.1.1\n\nEdited summary by owner.\n",
    );
    assert.match(merged, /Edited summary by owner\./);
    assert.match(merged, /Add keyboard shortcut/);
  });

  it('updates package.json, protocol.ts, and SKILL.md together and enforces label staleness rules', () => {
    const repo = makeTempRepo({
      version: '0.1.0',
      skillText: 'npx -y proofsheet-cli@0.1.0 design\nnpx  -y proofsheet-cli@0.1.0 open',
    });
    try {
      updateVersionFiles(repo, '0.1.0', '0.1.1');
      const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
        version: string;
      };
      const proto = readProtocolVersion(
        readFileSync(join(repo, 'packages', 'cli', 'src', 'protocol.ts'), 'utf8'),
      );
      const skill = readSkillCliVersion(readFileSync(join(repo, 'skills', 'proofsheet', 'SKILL.md'), 'utf8'));
      assert.equal(pkg.version, '0.1.1');
      assert.equal(proto, '0.1.1');
      assert.equal(skill, '0.1.1');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }

    // Initial release (no prior tag) is allowed
    assert.doesNotThrow(() => evaluateLabelRelease({ publishedVersion: null, targetVersion: '0.1.0' }));
    // Exact retry on same commit is allowed; different commit is rejected
    assert.doesNotThrow(() =>
      evaluateLabelRelease({
        publishedVersion: '0.1.0',
        targetVersion: '0.1.0',
        publishedTagMatchesTip: true,
      }),
    );
    assert.throws(
      () =>
        evaluateLabelRelease({
          publishedVersion: '0.1.0',
          targetVersion: '0.1.0',
          publishedTagMatchesTip: false,
        }),
      /points to a different commit/,
    );
    // Stale patch when a minor PR landed is rejected
    assert.throws(
      () =>
        evaluateLabelRelease({
          publishedVersion: '0.1.0',
          targetVersion: '0.1.1',
          pendingHighestLabel: 'release:minor',
        }),
      /below the release:minor release pending/,
    );
    // Downgrade is rejected
    assert.throws(
      () => evaluateLabelRelease({ publishedVersion: '0.2.0', targetVersion: '0.1.9' }),
      /behind the published v0\.2\.0/,
    );
  });
});

it('distinguishes private dispatch, initial push, exact retry and GitHub API failures', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const step = workflow.split('id: version\n')[1]?.split('run: |\n')[1]?.split('\n      - name:')[0];
  assert.ok(step);
  const root = makeTempRepo({ version: '0.1.0', isPrivate: true });
  const output = join(root, 'output');
  try {
    const run = (event: string, status: string) => {
      writeFileSync(output, '');
      const result = spawnSync(
        'bash',
        [
          '-c',
          `
        node() { local script="$SOURCE/$1"; shift; command node "$script" "$@" --root "$PWD"; }
        git() { case "$1" in show) echo '{"private":true,"version":"0.1.0"}' ;; rev-parse) echo abc ;; show-ref) return 0 ;; *) exit 88 ;; esac; }
        gh() { if [[ "$STATUS" == 200 ]]; then echo v0.1.0; else echo "HTTP $STATUS" >&2; return 1; fi; }
      ` + step,
        ],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            SOURCE: process.cwd(),
            GITHUB_OUTPUT: output,
            GITHUB_EVENT_NAME: event,
            BEFORE: 'before',
            GITHUB_SHA: 'abc',
            GITHUB_REPOSITORY: 'owner/repo',
            RUNNER_TEMP: root,
            STATUS: status,
          },
          encoding: 'utf8',
        },
      );
      return { result, outputs: readFileSync(output, 'utf8') };
    };
    const dispatch = run('workflow_dispatch', '200');
    assert.equal(dispatch.result.status, 0, dispatch.result.stderr);
    assert.doesNotMatch(dispatch.outputs, /publishable=true/);
    writeFileSync(join(root, 'package.json'), '{"version":"0.1.0"}');
    for (const code of ['404', '200']) {
      const push = run('push', code);
      assert.equal(push.result.status, 0, push.result.stderr);
      assert.match(push.outputs, /publishable=true/);
      assert.match(push.outputs, /version=0\.1\.0/);
    }
    assert.equal(run('push', '403').result.status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('accepts only matching published GitHub assets on a release retry', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const step = workflow.split('working-directory: release\n')[1]?.split('run: |\n')[1]?.split('\n  site:')[0];
  assert.ok(step);
  const dir = mkdtempSync(join(tmpdir(), 'ps-assets-'));
  try {
    const fixture = `
      VERSION=0.1.0 BUILT_COMMIT=abc GITHUB_SERVER_URL=https://example.invalid GH_REPO=owner/repo
      git() { echo "abc refs/tags/v0.1.0"; }
      gh() {
        case "$2" in
          view) echo "$DRAFT" ;;
          download)
            while [[ "$1" != --dir ]]; do shift; done
            cp SHA256SUMS *.tgz *.md "$2/"
            if [[ -n "$CONFLICT" ]]; then echo conflict > "$2/$CONFLICT"; fi ;;
          *) exit 88 ;;
        esac
      }
      echo notes > v0.1.0.md
      echo bytes > proofsheet-cli-0.1.0.tgz
      sha256sum *.tgz *.md > SHA256SUMS
    `;
    const retry = (conflict = '', draft = 'false') =>
      spawnSync('bash', ['-c', fixture + step], {
        cwd: dir,
        env: { PATH: process.env.PATH, TMPDIR: dir, DRAFT: draft, CONFLICT: conflict },
        encoding: 'utf8',
      });
    const valid = retry();
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(retry('', 'true').status, 1);
    for (const asset of ['SHA256SUMS', 'v0.1.0.md', 'proofsheet-cli-0.1.0.tgz'])
      assert.equal(retry(asset).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('publish-release-npm', () => {
  function makeFixture(options: { version?: string; isPrivate?: boolean } = {}) {
    const version = options.version ?? '0.1.0';
    const dir = mkdtempSync(join(tmpdir(), 'ps-npm-'));
    const pkgPath = join(dir, 'package.json');
    const pkg: Record<string, unknown> = { name: 'proofsheet-cli', version };
    if (options.isPrivate) pkg.private = true;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    const tarballBytes = Buffer.from(`fake-tarball-bytes-${version}`);
    writeFileSync(join(dir, `proofsheet-cli-${version}.tgz`), tarballBytes);
    return { dir, pkgPath, tarballBytes, integrity: tarballIntegrity(tarballBytes) };
  }

  it('ignores build metadata for ordering and validates numeric prerelease identifiers', () => {
    const check = (latest: string) =>
      checkLatestTag('proofsheet-cli', { 'dist-tags': { latest }, versions: {} }, '0.1.0');
    for (const tag of ['0.1.0+001', '0.1.0-0.01a+build.002']) assert.equal(check(tag), tag);
    assert.throws(() => check('0.2.0-rc.1+001'), /Refusing to promote/);
    for (const tag of ['', '0.1.0-00', '0.1.0-rc.01+build', '0.1.0+build..1']) {
      assert.throws(() => check(tag), /Unexpected npm latest tag version/, tag);
    }
  });

  it('rejects malformed latest before publishing and again before promotion', async () => {
    const fx = makeFixture();
    try {
      for (const latest of [null, ['0.1.0'], '', '0.1.0-rc.01']) {
        for (const retry of [false, true]) {
          const calls: string[][] = [];
          let downloaded = false;
          await assert.rejects(
            publishReleaseNpm('0.1.0', fx.dir, {
              packageJsonPath: fx.pkgPath,
              log: () => {},
              runNpm: (args) => calls.push(args),
              fetchImpl: async (input) => {
                if (String(input).includes('/-/')) {
                  downloaded = true;
                  return new Response(fx.tarballBytes);
                }
                return Response.json({
                  'dist-tags': { latest: retry && !downloaded ? '0.0.0-stage' : latest },
                  versions: retry ? { '0.1.0': { dist: { integrity: fx.integrity } } } : {},
                });
              },
            }),
            /Unexpected npm latest tag version/,
          );
          assert.equal(downloaded, retry);
          assert.deepEqual(calls, []);
        }
      }
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('resumes @next only after verifying downloaded bytes and rechecking latest', async () => {
    const fx = makeFixture();
    try {
      for (const scenario of ['corrupt', 'advanced', 'matching']) {
        const calls: string[][] = [];
        let downloaded = false;
        const attempt = publishReleaseNpm('0.1.0', fx.dir, {
          packageJsonPath: fx.pkgPath,
          log: () => {},
          runNpm: (args) => calls.push(args),
          fetchImpl: async (input) => {
            if (String(input).includes('/-/')) {
              downloaded = true;
              return new Response(scenario === 'corrupt' ? 'other' : fx.tarballBytes);
            }
            return Response.json({
              'dist-tags': {
                next: '0.1.0',
                latest: downloaded && scenario === 'advanced' ? '0.2.0' : '0.0.9',
              },
              versions: { '0.1.0': { dist: { integrity: fx.integrity } } },
            });
          },
        });
        if (scenario === 'matching') {
          assert.equal((await attempt).published, false);
          assert.deepEqual(calls, [['dist-tag', 'add', 'proofsheet-cli@0.1.0', 'latest']]);
        } else {
          await assert.rejects(
            attempt,
            scenario === 'corrupt' ? /differs from the verified build/ : /Refusing to promote/,
          );
          assert.deepEqual(calls, []);
        }
      }
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('refuses to publish when package.json is private', async () => {
    const fx = makeFixture({ isPrivate: true });
    try {
      await assert.rejects(
        () =>
          publishReleaseNpm('0.1.0', fx.dir, {
            packageJsonPath: fx.pkgPath,
            runNpm: () => {
              throw new Error('should not run npm');
            },
          }),
        /Refusing to publish to npm while package\.json has "private": true/,
      );
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('publishes an initial package (404 -> publish @next -> verify bytes -> promote latest)', async () => {
    const fx = makeFixture({ version: '0.1.0' });
    const npmCalls: string[][] = [];
    let metadataReads = 0;
    let downloadReads = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/-/proofsheet-cli-0.1.0.tgz')) {
        downloadReads += 1;
        if (downloadReads === 1) return new Response('not yet', { status: 404 });
        return new Response(fx.tarballBytes, { status: 200 });
      }
      metadataReads += 1;
      if (metadataReads === 1) return new Response('not found', { status: 404 });
      return new Response(
        JSON.stringify({
          'dist-tags': { next: '0.1.0' },
          versions: { '0.1.0': { dist: { integrity: fx.integrity } } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    try {
      const result = await publishReleaseNpm('0.1.0', fx.dir, {
        packageJsonPath: fx.pkgPath,
        fetchImpl,
        runNpm: (args) => npmCalls.push(args),
        sleep: async () => {},
        log: () => {},
      });
      assert.equal(result.published, true);
      assert.equal(result.promoted, true);
      assert.equal(npmCalls.length, 2);
      assert.equal(npmCalls[0]![0], 'publish');
      assert.ok(npmCalls[0]!.includes('--provenance'));
      assert.ok(npmCalls[0]!.includes('--tag=next'));
      assert.deepEqual(npmCalls[1], ['dist-tag', 'add', 'proofsheet-cli@0.1.0', 'latest']);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('skips re-publish on identical retry and rejects conflicting bytes, downgrades, or HTTP 403', async () => {
    const fx = makeFixture({ version: '0.1.0' });
    const npmCalls: string[][] = [];
    try {
      // Identical existing version already latest -> idempotent no-op
      const result = await publishReleaseNpm('0.1.0', fx.dir, {
        packageJsonPath: fx.pkgPath,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/-/')) return new Response(fx.tarballBytes, { status: 200 });
          return new Response(
            JSON.stringify({
              'dist-tags': { latest: '0.1.0' },
              versions: { '0.1.0': { dist: { integrity: fx.integrity } } },
            }),
            { status: 200 },
          );
        },
        runNpm: (args) => npmCalls.push(args),
        log: () => {},
      });
      assert.equal(result.published, false);
      assert.equal(result.promoted, false);
      assert.equal(npmCalls.length, 0);

      // Conflicting SHA-512 integrity on retry -> fail closed
      await assert.rejects(
        () =>
          publishReleaseNpm('0.1.0', fx.dir, {
            packageJsonPath: fx.pkgPath,
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  'dist-tags': {},
                  versions: { '0.1.0': { dist: { integrity: 'sha512-DIFFERENT' } } },
                }),
                { status: 200 },
              ),
            runNpm: () => {
              throw new Error('should not run npm');
            },
            log: () => {},
          }),
        /already exists on npm with different bytes/,
      );

      // Registry HTTP 403 permission error -> fail closed
      await assert.rejects(
        () =>
          publishReleaseNpm('0.1.0', fx.dir, {
            packageJsonPath: fx.pkgPath,
            fetchImpl: async () => new Response('Forbidden', { status: 403 }),
            runNpm: () => {},
            log: () => {},
          }),
        /HTTP 403/,
      );

      // npm publish permission failure -> propagates
      await assert.rejects(
        () =>
          publishReleaseNpm('0.1.0', fx.dir, {
            packageJsonPath: fx.pkgPath,
            fetchImpl: async () => new Response('not found', { status: 404 }),
            runNpm: () => {
              throw new Error('E403 403 Forbidden - OIDC trusted publisher not configured');
            },
            log: () => {},
          }),
        /OIDC trusted publisher/,
      );

      // Downgrade and prerelease bootstrap checks
      assert.equal(
        checkLatestTag('proofsheet-cli', { 'dist-tags': { latest: '0.0.0-stage' }, versions: {} }, '0.1.0'),
        '0.0.0-stage',
      );
      assert.equal(
        checkLatestTag('proofsheet-cli', { 'dist-tags': { latest: '0.1.0-rc.1' }, versions: {} }, '0.1.0'),
        '0.1.0-rc.1',
      );
      assert.throws(
        () => checkLatestTag('proofsheet-cli', { 'dist-tags': { latest: '0.2.0' }, versions: {} }, '0.1.0'),
        /Refusing to promote 0\.1\.0/,
      );
      assert.throws(
        () =>
          checkLatestTag('proofsheet-cli', { 'dist-tags': { latest: '0.2.0-rc.1' }, versions: {} }, '0.1.0'),
        /Refusing to promote 0\.1\.0/,
      );
      assert.throws(
        () => checkLatestTag('proofsheet-cli', { 'dist-tags': { latest: 'invalid' }, versions: {} }, '0.1.0'),
        /Unexpected npm latest tag version/,
      );
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });
});

it('rejects private package text while accepting shipped documentation and metadata', () => {
  for (const file of ['README.md', 'skills/proofsheet/SKILL.md', 'package.json']) {
    verifyTarballText(file, readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  }
  for (const leak of [
    '/home/reader@example.org/project',
    '/Users/Example User/repo',
    '/Users/reader',
    'https://mini.example.ts.net:8443',
    '#grant=' + 'A'.repeat(43),
  ]) {
    assert.throws(() => verifyTarballText('README.md', leak), /Private machine text leaked into README.md/);
  }
});

describe('verifyTarballEntries', () => {
  const minimalValid = [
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

  it('accepts allowlisted entries and rejects private or unexpected files', () => {
    assert.doesNotThrow(() => verifyTarballEntries(minimalValid));
    for (const path of ['dist/../secret', 'examples/field-guide/.npmrc', 'skills/proofsheet/private.key']) {
      assert.throws(() => verifyTarballEntries([...minimalValid, 'package/' + path]), /Forbidden/);
    }
    assert.throws(() => verifyTarballEntries([...minimalValid, 'package/.env.local']), /Forbidden file/);
    assert.throws(
      () => verifyTarballEntries([...minimalValid, 'package/dist/cli/src/index.js.map']),
      /Forbidden file/,
    );
    assert.throws(
      () => verifyTarballEntries([...minimalValid, 'package/docs/proofsheet-plan.html']),
      /Forbidden file/,
    );
    for (const bloated of [
      'package/dist/web/excalidraw/fonts/Xiaolai/Xiaolai-Regular-001.woff2',
      'package/dist/web/excalidraw/fonts/Assistant/Assistant-Regular.woff2',
      'package/dist/web/assets/kaa-6HZHGXH3-1234.js',
      'package/dist/web/assets/mr-IN-CRQNXWMA-1234.js',
      'package/dist/web/assets/zh-CN-LNUGB5OW-1234.js',
      'package/dist/web/assets/cytoscape.esm-1234.js',
      'package/dist/web/assets/cose-bilkent-1234.js',
      'package/dist/web/assets/mermaid-parser.core-1234.js',
      'package/dist/web/assets/katex-1234.js',
      'package/dist/web/assets/swimlanes-1234.js',
      'package/dist/web/assets/architectureDiagram-1234.js',
      'package/dist/web/assets/mindmap-definition-1234.js',
      'package/dist/web/assets/wardleyDiagram-1234.js',
      'package/dist/web/assets/gitGraphDiagram-WWUBYQGX-1234.js',
      'package/dist/web/assets/infoDiagram-1234.js',
      'package/dist/web/assets/kanban-definition-1234.js',
      'package/dist/web/assets/pieDiagram-1234.js',
      'package/dist/web/assets/requirementDiagram-1234.js',
      'package/dist/web/assets/swimlanesDiagram-1234.js',
      'package/dist/web/assets/diagram-Z3DM3KII-1234.js',
    ]) {
      assert.throws(() => verifyTarballEntries([...minimalValid, bloated]), /Forbidden file/, bloated);
    }
    assert.throws(
      () => verifyTarballEntries([...minimalValid, 'package/notes.txt']),
      /outside package allowlist/,
    );
  });
});

describe('bundle-plugins', () => {
  it('excludes Excalidraw Xiaolai fonts while keeping lightweight Latin and code fonts', () => {
    const fontsRoot = '/tmp/fonts';
    assert.equal(shouldCopyExcalidrawFont(fontsRoot, '/tmp/fonts'), true);
    assert.equal(shouldCopyExcalidrawFont(fontsRoot, '/tmp/fonts/Excalifont/Excalifont-Regular.woff2'), true);
    assert.equal(shouldCopyExcalidrawFont(fontsRoot, '/tmp/fonts/Xiaolai'), false);
    assert.equal(shouldCopyExcalidrawFont(fontsRoot, '/tmp/fonts/Xiaolai/Xiaolai-Regular-abc.woff2'), false);
    assert.equal(shouldCopyExcalidrawFont(fontsRoot, '/tmp/fonts/Assistant'), false);
    assert.equal(shouldCopyExcalidrawFont(fontsRoot, '/tmp/fonts/Assistant/Assistant-Regular.woff2'), false);

    const sample =
      'return r.push(new URL(n,jn.ASSETS_FALLBACK_URL)),r;' +
      '[Un.Xiaolai]:{metrics:{unitsPerEm:1e3,ascender:880,descender:-144,lineHeight:1.15},fallback:!0},' +
      'var a="./fonts/Xiaolai/Xiaolai-Regular-111.woff2",b="./fonts/Excalifont/Excalifont-Regular.woff2";';
    const stripped = stripXiaolaiFontMetadata(sample);
    assert.equal(stripped.metadataReplaced, true);
    assert.equal(stripped.cdnFallbackGuarded, true);
    assert.equal(stripped.uriCount, 1);
    assert.match(stripped.code, /return r\.length\|\|r\.push\(new URL\(n,jn\.ASSETS_FALLBACK_URL\)\),r;/);
    assert.match(stripped.code, /local:!0,fallback:!0\}/);
    assert.match(stripped.code, /var a="local:",b="\.\/fonts\/Excalifont\/Excalifont-Regular\.woff2";/);
    assert.doesNotMatch(stripped.code, /fonts\/Xiaolai/);

    const plugin = stripExcalidrawXiaolaiPlugin();
    assert.throws(() => plugin.buildEnd(), /Expected to strip Excalidraw Xiaolai/);
    const out = plugin.transform(sample, '/repo/node_modules/@excalidraw/excalidraw/dist/prod/chunk.js');
    assert.ok(out?.code);
    assert.doesNotThrow(() => plugin.buildEnd());
  });

  it('keeps allowlisted Mermaid diagrams, prunes unused chunks/layouts, and escapes math fallback', async () => {
    assert.equal(isAllowedMermaidChunk('flowDiagram-HODETNUW.mjs'), true);
    assert.equal(isAllowedMermaidChunk('stateDiagram-v2-MP3YSRHH.mjs'), true);
    assert.equal(isAllowedMermaidChunk('mindmap-definition-YA3MSWOX.mjs'), false);
    assert.equal(isAllowedMermaidChunk('architectureDiagram-5GKGNRK7.mjs'), false);

    const plugin = pruneMermaidBundlePlugin();
    const coreImporter = '/repo/node_modules/mermaid/dist/mermaid.core.mjs';
    const chunkImporter = '/repo/node_modules/mermaid/dist/chunks/mermaid.core/chunk-TLUHSLCS.mjs';

    assert.throws(() => plugin.buildEnd(), /Expected Mermaid diagram chunks/);
    for (const prefix of ALLOWED_MERMAID_DIAGRAM_CHUNKS) {
      assert.equal(plugin.resolveId(`./chunks/mermaid.core/${prefix}ABC.mjs`, coreImporter), null);
    }
    assert.throws(() => plugin.buildEnd(), /layout chunks/);
    const prunedId = plugin.resolveId('./chunks/mermaid.core/wardleyDiagram-VM6X3IG4.mjs', coreImporter);
    assert.ok(prunedId);
    const prunedSource = plugin.load(prunedId);
    assert.ok(prunedSource);
    assert.match(prunedSource, /not bundled in Proofsheet/);

    const cytoId = plugin.resolveId('./cose-bilkent-JH36ORCC.mjs', chunkImporter);
    const swimId = plugin.resolveId('./swimlanes-42K2YHIH.mjs', chunkImporter);
    assert.ok(cytoId && swimId);
    const cytoSource = plugin.load(cytoId);
    assert.ok(cytoSource);
    assert.match(cytoSource, /layout algorithm is not bundled/);
    assert.throws(() => plugin.buildEnd(), /KaTeX/);

    const mathId = plugin.resolveId('katex', chunkImporter);
    assert.ok(mathId);
    const mathSource = plugin.load(mathId);
    assert.ok(mathSource);
    const mathMod = await import(`data:text/javascript;base64,${Buffer.from(mathSource).toString('base64')}`);
    assert.equal(mathMod.default.renderToString('x < 1 & "y"'), 'x &lt; 1 &amp; &quot;y&quot;');

    assert.doesNotThrow(() => plugin.buildEnd());
  });

  it('keeps English Excalidraw locales and stubs non-English locale chunks', async () => {
    assert.equal(isAllowedExcalidrawLocaleChunk('en-B4ZKOASM.js'), true);
    assert.equal(isAllowedExcalidrawLocaleChunk('percentages-BXMCSKIN.js'), true);
    assert.equal(isAllowedExcalidrawLocaleChunk('mr-IN-CRQNXWMA.js'), false);

    const plugin = pruneExcalidrawLocalesPlugin();
    const importer = '/repo/node_modules/@excalidraw/excalidraw/dist/prod/index.js';
    assert.throws(() => plugin.buildEnd(), /Expected Excalidraw locale chunks/);
    for (const prefix of ALLOWED_EXCALIDRAW_LOCALE_CHUNKS) {
      assert.equal(plugin.resolveId(`./locales/${prefix}ABC.js`, importer), null);
    }
    assert.throws(() => plugin.buildEnd(), /non-English Excalidraw locale chunks/);
    const stubId = plugin.resolveId('./locales/mr-IN-CRQNXWMA.js', importer);
    assert.ok(stubId);
    assert.equal(plugin.resolveId('./locales/kaa-6HZHGXH3.js', importer), stubId);
    const stubCode = plugin.load(stubId);
    assert.equal(stubCode, 'export default {};');
    assert.doesNotThrow(() => plugin.buildEnd());
  });

  it('generates self-contained validate.cjs without runtime ajv require() calls', () => {
    const generated = readFileSync(
      new URL('../packages/contracts/src/generated/validate.cjs', import.meta.url),
      'utf8',
    );
    assert.doesNotMatch(generated, /\brequire\s*\(/);
    assert.match(generated, /function __ucs2length\(/);
  });
});

it('only accepts v0.1.0 for the initial public transition', () => {
  const root = makeTempRepo({ version: '0.2.0' });
  try {
    for (const previous of ['0.1.0', '0.2.0']) {
      assert.throws(
        () => checkReleaseVersion({ root, previous, previousPrivate: true, hasPublishedRelease: false }),
        /0\.1\.0/,
      );
    }
    assert.throws(() => evaluateLabelRelease({ publishedVersion: null, targetVersion: '0.2.0' }), /0\.1\.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

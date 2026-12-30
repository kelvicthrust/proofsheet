import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PACKAGE_PATH,
  PINNED_SKILL_CLI_RE,
  INITIAL_VERSION,
  PROTOCOL_PATH,
  SKILL_PATH,
  compareStableVersions,
  readProtocolVersion,
  readSkillCliVersion,
  selectReleaseVersion,
} from './check-release-version.ts';

export const RELEASE_BRANCH = 'automation/proofsheet-release';
const REMOTE_BRANCH = `refs/remotes/origin/${RELEASE_BRANCH}`;
const MAIN_REF = 'refs/remotes/origin/main';
export const RELEASE_LABELS = ['release:major', 'release:minor', 'release:patch'] as const;
export type ReleaseLabel = (typeof RELEASE_LABELS)[number];

export type MergedPull = {
  number: number;
  title: string;
  labels: { name: string }[];
  base: { ref: string };
  head: { ref: string; repo: { full_name: string } | null };
  merged_at: string | null;
  merge_commit_sha: string | null;
};

type ReleasePull = {
  number: number;
  user: { login: string };
  title: string;
  draft: boolean;
  head: MergedPull['head'];
};

function run(command: string, ...args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8' }).trim();
}

function git(...args: string[]): string {
  return run('git', ...args);
}

export function bump(version: string, label: ReleaseLabel): string {
  selectReleaseVersion(version);
  const [major, minor, patch] = version.split('.').map(BigInt) as [bigint, bigint, bigint];
  switch (label) {
    case 'release:major':
      return `${major + 1n}.0.0`;
    case 'release:minor':
      return `${major}.${minor + 1n}.0`;
    case 'release:patch':
      return `${major}.${minor}.${patch + 1n}`;
  }
}

export function highestLabel(pulls: { labels: { name: string }[] }[]): ReleaseLabel | undefined {
  const names = new Set(pulls.flatMap((pull) => pull.labels.map(({ name }) => name)));
  return RELEASE_LABELS.find((label) => names.has(label));
}

export function notePath(version: string): string {
  return `docs/releases/v${version}.md`;
}

export function formatNotes(
  version: string,
  repository: string,
  pulls: Pick<MergedPull, 'number' | 'title'>[],
  priorNotes = '',
): string {
  const heading = `# What's new in v${version}`;
  const priorBody = priorNotes
    .replace(/^# What's new in v[^\r\n]+\r?\n/, '')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .trimEnd();
  const additions = pulls.map(({ number, title }) => {
    const plain = title
      .replace(/\p{Cc}+/gu, ' ')
      .trim()
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('@', '&#64;')
      .replace(/[\\`*_{}[\]()~]/g, '\\$&');
    return `- ${plain} ([#${number}](https://github.com/${repository}/pull/${number}))`;
  });
  return [heading, priorBody, additions.join('\n')].filter(Boolean).join('\n\n') + '\n';
}

export function updateVersionFiles(root: string, previous: string, version: string): void {
  const pkgPath = resolve(root, PACKAGE_PATH);
  const protocolPath = resolve(root, PROTOCOL_PATH);
  const skillPath = resolve(root, SKILL_PATH);
  const pkgText = readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(pkgText) as { version?: unknown };
  const protocolText = readFileSync(protocolPath, 'utf8');
  const currentProtocol = readProtocolVersion(protocolText);
  const skillText = readFileSync(skillPath, 'utf8');
  const currentSkill = readSkillCliVersion(skillText);
  if (pkg.version !== previous || currentProtocol !== previous || currentSkill !== previous) {
    throw new Error(`Expected package, protocol, and skill versions to be ${previous} before updating.`);
  }
  pkg.version = version;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  const nextProtocol = protocolText.replace(
    /^export const VERSION = '[^']+';$/m,
    `export const VERSION = '${version}';`,
  );
  if (readProtocolVersion(nextProtocol) !== version) {
    throw new Error(`Failed to update VERSION in ${PROTOCOL_PATH}.`);
  }
  writeFileSync(protocolPath, nextProtocol);
  const nextSkill = skillText.replace(PINNED_SKILL_CLI_RE, (pin) => pin.slice(0, -previous.length) + version);
  if (readSkillCliVersion(nextSkill) !== version) {
    throw new Error(`Failed to update pinned CLI version in ${SKILL_PATH}.`);
  }
  writeFileSync(skillPath, nextSkill);
}

function commitsAfter(base: string, tip: string): string[] {
  return git('rev-list', '--first-parent', '--reverse', `${base}..${tip}`).split('\n').filter(Boolean);
}

function pendingPulls(repository: string, tag: string, tip: string) {
  git('merge-base', '--is-ancestor', `${tag}^{commit}`, tip);
  return commitsAfter(tag, tip).flatMap((commit) => {
    const pages = JSON.parse(
      run('gh', 'api', '--paginate', '--slurp', `repos/${repository}/commits/${commit}/pulls?per_page=100`),
    ) as MergedPull[][];
    return pages
      .flat()
      .filter(
        (pull) =>
          pull.base.ref === 'main' &&
          !(pull.head.ref === RELEASE_BRANCH && pull.head.repo?.full_name === repository) &&
          pull.merged_at &&
          pull.merge_commit_sha === commit,
      )
      .map((pull) => ({ ...pull, commit }));
  });
}

/** Returns null when the repository has no published GitHub Release yet (404). */
function publishedTag(repository: string): string | null {
  const result = spawnSync('gh', ['api', `repos/${repository}/releases/latest`, '--jq', '.tag_name'], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim();
    if (/\bHTTP 404\b/.test(stderr)) {
      return null;
    }
    throw new Error(stderr || `Failed to inspect latest GitHub release for ${repository}.`);
  }
  const tag = result.stdout.trim();
  if (!tag.startsWith('v')) {
    throw new Error('Expected the latest published release to have a v-prefixed version tag.');
  }
  selectReleaseVersion(tag.slice(1));
  return tag;
}

function releasePull(repository: string): ReleasePull | undefined {
  const [owner] = repository.split('/');
  const head = encodeURIComponent(`${owner}:${RELEASE_BRANCH}`);
  const pages = JSON.parse(
    run(
      'gh',
      'api',
      '--paginate',
      '--slurp',
      `repos/${repository}/pulls?state=open&base=main&head=${head}&per_page=100`,
    ),
  ) as ReleasePull[][];
  const pulls = pages
    .flat()
    .filter((pull) => pull.head.ref === RELEASE_BRANCH && pull.head.repo?.full_name === repository);
  if (pulls.length > 1 || pulls.some((pull) => pull.user.login !== 'github-actions[bot]')) {
    throw new Error(`Expected a single GitHub Actions PR for ${RELEASE_BRANCH}.`);
  }
  return pulls[0];
}

function versionAt(ref: string): string {
  return selectReleaseVersion(
    (JSON.parse(git('show', `${ref}:${PACKAGE_PATH}`)) as { version: unknown }).version,
  );
}

function versionCommit(tag: string, tip: string, version: string): string {
  const commits = git('log', '--first-parent', '--format=%H', `${tag}..${tip}`, '--', PACKAGE_PATH)
    .split('\n')
    .filter(Boolean);
  let introduction: string | undefined;
  for (const commit of commits) {
    if (versionAt(commit) !== version) break;
    introduction = commit;
  }
  if (!introduction) throw new Error(`Could not locate the v${version} change on main.`);
  return introduction;
}

function differsFrom(ref: string): boolean {
  const result = spawnSync('git', ['diff', '--quiet', '--cached', ref, '--']);
  if (result.status === 0) return false;
  if (result.status === 1) return true;
  throw new Error('Could not compare staged release files against the release branch.');
}

function hasRef(ref: string): boolean {
  return spawnSync('git', ['show-ref', '--verify', '--quiet', ref]).status === 0;
}

export function refreshedNotes(
  repository: string,
  tag: string,
  tip: string,
  previous: string,
  version: string,
  changes: Pick<MergedPull & { commit: string }, 'title' | 'number' | 'commit'>[],
  draftVersion?: string,
  readGit = git,
): string {
  let priorNotes = '';
  let additions = changes;

  if (draftVersion && compareStableVersions(draftVersion, tag.slice(1)) > 0 && draftVersion !== previous) {
    const baseTrailer = readGit(
      'log',
      '-1',
      '--grep=^Release-Notes-Base: ',
      '--format=%(trailers:key=Release-Notes-Base,valueonly)',
      `${tip}..${REMOTE_BRANCH}`,
    );
    priorNotes = readGit('show', `${REMOTE_BRANCH}:${notePath(draftVersion)}`);
    if (/^[0-9a-f]{40}$/.test(baseTrailer)) {
      readGit('merge-base', '--is-ancestor', baseTrailer, tip);
      const recorded = new Set(
        readGit('rev-list', '--first-parent', '--reverse', `${tag}..${baseTrailer}`).split('\n'),
      );
      additions = changes.filter(
        ({ commit, number }) => !recorded.has(commit) && !priorNotes.includes(`/pull/${number})`),
      );
    } else {
      additions = changes.filter(({ number }) => !priorNotes.includes(`/pull/${number})`));
    }
  } else if (previous !== tag.slice(1) && readGit('ls-tree', '--name-only', tip, '--', notePath(previous))) {
    // A stale release PR already merged; preserve its reviewed notes in the correction.
    priorNotes = readGit('show', `${tip}:${notePath(previous)}`);
    additions = changes.filter(({ number }) => !priorNotes.includes(`/pull/${number})`));
  }

  return formatNotes(version, repository, additions, priorNotes);
}

function updateRelease(
  repository: string,
  tag: string,
  tip: string,
  previous: string,
  version: string,
  changes: (MergedPull & { commit: string })[],
  pull: ReleasePull | undefined,
): void {
  const title = `Release v${version}`;
  const branchExists = hasRef(REMOTE_BRANCH);
  const draftVersion = branchExists ? versionAt(REMOTE_BRANCH) : undefined;
  const notesBody = refreshedNotes(repository, tag, tip, previous, version, changes, draftVersion);
  git('switch', '--detach', tip);
  updateVersionFiles(process.cwd(), previous, version);
  const notes = notePath(version);
  writeFileSync(notes, notesBody);
  git('add', '--', PACKAGE_PATH, PROTOCOL_PATH, SKILL_PATH, notes);

  if (!branchExists || differsFrom(REMOTE_BRANCH)) {
    if (pull && !pull.draft) {
      run('gh', 'pr', 'ready', String(pull.number), '--repo', repository, '--undo');
    }
    git('commit', '-m', title, '-m', `Release-Notes-Base: ${tip}`);
    if (branchExists) {
      git('merge', '--no-edit', '-s', 'ours', REMOTE_BRANCH);
    }
    git(
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!gh auth git-credential',
      'push',
      'origin',
      `HEAD:refs/heads/${RELEASE_BRANCH}`,
    );
  }

  if (!pull) {
    const body =
      "Review the version, publication targets, and generated What's New notes in Files changed. Edit the notes as needed and mark the PR ready before merging.";
    console.log(
      run(
        'gh',
        'pr',
        'create',
        '--repo',
        repository,
        '--base',
        'main',
        '--head',
        RELEASE_BRANCH,
        '--draft',
        '--title',
        title,
        '--body',
        body,
      ),
    );
  } else if (pull.title !== title) {
    run('gh', 'api', '--method', 'PATCH', `repos/${repository}/pulls/${pull.number}`, '-f', `title=${title}`);
  }
}

function reconcile(repository: string): void {
  if (git('status', '--porcelain')) {
    throw new Error('Release preparation requires a clean checkout.');
  }
  const tag = publishedTag(repository);
  if (!tag) {
    console.log('No published GitHub release exists yet; waiting for initial public release.');
    return;
  }
  const tip = git('rev-parse', MAIN_REF);
  const previous = versionAt(tip);
  const published = tag.slice(1);
  if (compareStableVersions(previous, published) < 0) {
    throw new Error('Main is behind the latest published version.');
  }
  const changes = pendingPulls(repository, tag, tip);
  const label = highestLabel(changes);
  const version = label ? bump(published, label) : published;
  const pull = releasePull(repository);

  if (previous !== published) {
    const candidate = versionCommit(tag, tip, previous);
    const included = new Set(commitsAfter(tag, candidate));
    const candidateLabel = highestLabel(changes.filter(({ commit }) => included.has(commit)));
    if (!candidateLabel || compareStableVersions(previous, bump(published, candidateLabel)) >= 0) {
      if (pull) run('gh', 'pr', 'close', String(pull.number), '--repo', repository);
      console.log(`Waiting for v${previous} to publish before preparing the next draft.`);
      return;
    }
  }

  if (compareStableVersions(version, previous) <= 0) {
    if (pull) run('gh', 'pr', 'close', String(pull.number), '--repo', repository);
    console.log(`No further version bump is needed from ${previous}.`);
    return;
  }

  git('config', 'user.name', 'github-actions[bot]');
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  updateRelease(repository, tag, tip, previous, version, changes, pull);
}

export function evaluateLabelRelease(params: {
  publishedVersion: string | null;
  targetVersion: string;
  publishedTagMatchesTip?: boolean;
  pendingHighestLabel?: ReleaseLabel;
}): void {
  const target = selectReleaseVersion(params.targetVersion);
  if (params.publishedVersion === null) {
    if (target !== INITIAL_VERSION)
      throw new Error(`The initial public release must be v${INITIAL_VERSION}.`);
    return;
  }
  const published = selectReleaseVersion(params.publishedVersion);
  const order = compareStableVersions(target, published);
  if (order < 0) {
    throw new Error(`v${target} is behind the published v${published}.`);
  }
  if (order === 0) {
    if (!params.publishedTagMatchesTip) {
      throw new Error(`Published v${published} points to a different commit.`);
    }
    return;
  }
  if (params.pendingHighestLabel) {
    const required = bump(published, params.pendingHighestLabel);
    if (compareStableVersions(target, required) < 0) {
      throw new Error(
        `v${target} is below the ${params.pendingHighestLabel} release pending from v${published}. Merge the correction release PR before publishing.`,
      );
    }
  }
}

function checkLabelRelease(repository: string, tip: string, version: string): void {
  const tag = publishedTag(repository);
  if (!tag) {
    evaluateLabelRelease({ publishedVersion: null, targetVersion: version });
    return;
  }
  const published = tag.slice(1);
  const order = compareStableVersions(selectReleaseVersion(version), published);
  const publishedTagMatchesTip =
    order === 0 ? git('rev-parse', `${tag}^{commit}`) === git('rev-parse', tip) : undefined;
  const pendingHighestLabel = order > 0 ? highestLabel(pendingPulls(repository, tag, tip)) : undefined;
  evaluateLabelRelease({
    publishedVersion: published,
    targetVersion: version,
    publishedTagMatchesTip,
    pendingHighestLabel,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , repository, option, tip, version] = process.argv;
  if (repository && option === undefined) {
    reconcile(repository);
  } else if (repository && option === '--check' && tip && version) {
    checkLabelRelease(repository, tip, version);
  } else {
    throw new Error('Usage: prepare-label-release.ts <repository> [--check <commit> <version>]');
  }
}

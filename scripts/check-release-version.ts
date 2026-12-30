import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PROTOCOL_PATH = 'packages/cli/src/protocol.ts';
export const PACKAGE_PATH = 'package.json';
export const SKILL_PATH = 'skills/proofsheet/SKILL.md';
export const INITIAL_VERSION = '0.1.0';
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PROTOCOL_VERSION_RE = /^export const VERSION = '([^']+)';$/m;
const UNPINNED_SKILL_CLI_RE = /\bnpx\s+-y\s+proofsheet-cli(?![@\w-])/;
const PINNED_SKILL_CLI_RE = /\bnpx\s+-y\s+proofsheet-cli@([^\s`'"]+)/g;

export function selectReleaseVersion(value: unknown): string {
  if (typeof value !== 'string' || !STABLE.test(value)) {
    throw new Error('Release builds require a stable X.Y.Z package version.');
  }
  return value;
}

export function compareStableVersions(version: string, previous: string): number {
  const previousParts = selectReleaseVersion(previous).split('.').map(BigInt);
  for (const [index, part] of selectReleaseVersion(version).split('.').map(BigInt).entries()) {
    const last = previousParts[index]!;
    if (part !== last) return part < last ? -1 : 1;
  }
  return 0;
}

export function readProtocolVersion(source: string): string {
  const match = PROTOCOL_VERSION_RE.exec(source);
  if (!match) {
    throw new Error(`Expected "export const VERSION = '<X.Y.Z>';" in ${PROTOCOL_PATH}.`);
  }
  return selectReleaseVersion(match[1]);
}

export function readSkillCliVersion(source: string): string {
  if (UNPINNED_SKILL_CLI_RE.test(source)) {
    throw new Error(`Found unpinned "npx -y proofsheet-cli" in ${SKILL_PATH}; pin to "@<X.Y.Z>".`);
  }
  const versions = [...source.matchAll(PINNED_SKILL_CLI_RE)].map((match) => selectReleaseVersion(match[1]));
  if (versions.length === 0) {
    throw new Error(`Expected at least one pinned "npx -y proofsheet-cli@<X.Y.Z>" in ${SKILL_PATH}.`);
  }
  const unique = new Set(versions);
  if (unique.size > 1) {
    throw new Error(
      `Found conflicting pinned proofsheet-cli versions in ${SKILL_PATH}: ${[...unique].join(', ')}.`,
    );
  }
  return versions[0]!;
}

export function readRepoVersions(root: string): {
  version: string;
  protocolVersion: string;
  skillVersion: string;
  isPrivate: boolean;
} {
  const pkg = JSON.parse(readFileSync(resolve(root, PACKAGE_PATH), 'utf8')) as {
    version?: unknown;
    private?: unknown;
  };
  const version = selectReleaseVersion(pkg.version);
  const protocolVersion = readProtocolVersion(readFileSync(resolve(root, PROTOCOL_PATH), 'utf8'));
  const skillVersion = readSkillCliVersion(readFileSync(resolve(root, SKILL_PATH), 'utf8'));
  return { version, protocolVersion, skillVersion, isPrivate: pkg.private === true };
}

export function validateReleaseNotes(root: string, version: string): string {
  const notesRel = `docs/releases/v${version}.md`;
  const notesPath = resolve(root, notesRel);
  const heading = `# What's new in v${version}`;
  if (!existsSync(notesPath)) {
    throw new Error(`Create ${notesRel} before releasing v${version}.`);
  }
  const [firstLine, ...body] = readFileSync(notesPath, 'utf8').trim().split(/\r?\n/);
  if (firstLine !== heading || !body.some((line) => line.trim() !== '')) {
    throw new Error(`${notesRel} needs the heading "${heading}" and release notes below it.`);
  }
  return notesRel;
}

export type CheckReleaseOptions = {
  root?: string;
  previous?: string;
  previousPrivate?: boolean;
  hasPublishedRelease?: boolean;
};

export function checkReleaseVersion(options: CheckReleaseOptions = {}): string {
  const root = options.root ?? resolve(new URL('..', import.meta.url).pathname);
  const { version, protocolVersion, skillVersion, isPrivate } = readRepoVersions(root);
  if (protocolVersion !== version) {
    throw new Error(
      `${PACKAGE_PATH} (${version}) and ${PROTOCOL_PATH} (${protocolVersion}) versions must match.`,
    );
  }
  if (skillVersion !== version) {
    throw new Error(`${PACKAGE_PATH} (${version}) and ${SKILL_PATH} (${skillVersion}) versions must match.`);
  }

  if (options.previous === undefined) {
    validateReleaseNotes(root, version);
    return version;
  }

  const order = compareStableVersions(version, options.previous);
  if (options.hasPublishedRelease === false && !isPrivate && version !== INITIAL_VERSION) {
    throw new Error(`The initial public release must be v${INITIAL_VERSION}.`);
  }
  if (order < 0) {
    throw new Error(`Package version ${version} must be newer than ${options.previous}.`);
  }
  if (order === 0) {
    const initialPublicTransition =
      options.previousPrivate === true && !isPrivate && options.hasPublishedRelease === false;
    if (!initialPublicTransition) return '';
  }

  validateReleaseNotes(root, version);
  return version;
}

function parseCliArgs(argv: string[]): CheckReleaseOptions {
  const options: CheckReleaseOptions = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--previous-private') {
      options.previousPrivate = true;
    } else if (arg === '--no-published-release') {
      options.hasPublishedRelease = false;
    } else if (arg === '--has-published-release') {
      options.hasPublishedRelease = true;
    } else if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new Error('--root requires a directory path.');
      options.root = resolve(value);
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 1) {
    throw new Error(
      'Usage: node scripts/check-release-version.ts [previousVersion] [--previous-private] [--no-published-release]',
    );
  }
  if (positional[0] !== undefined) options.previous = positional[0];
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const version = checkReleaseVersion(parseCliArgs(process.argv.slice(2)));
  if (version) console.log(version);
}

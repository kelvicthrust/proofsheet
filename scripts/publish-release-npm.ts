import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { compareStableVersions, selectReleaseVersion } from './check-release-version.ts';

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';
export const PACKAGE_NAME = 'proofsheet-cli';

export type RegistryMetadata = {
  'dist-tags': { latest?: string };
  versions: Record<string, { dist?: { integrity?: string } }>;
};

export type PublishDeps = {
  registry?: string;
  fetchImpl?: typeof fetch;
  runNpm?: (args: string[]) => void;
  sleep?: (ms: number) => Promise<void>;
  verifyTimeoutMs?: number;
  pollIntervalMs?: number;
  packageJsonPath?: string;
  log?: (message: string) => void;
};

export function tarballIntegrity(bytes: Buffer): string {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
}

const SEMVER_TAG =
  /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function checkLatestTag(
  name: string,
  data: RegistryMetadata | null,
  targetVersion: string,
): string | undefined {
  const latest = data?.['dist-tags']?.latest;
  if (latest === undefined) return undefined;
  if (typeof latest !== 'string') throw new Error('Unexpected npm latest tag version type.');
  const match = SEMVER_TAG.exec(latest);
  if (!match || match[2]?.split('.').some((id) => /^0\d+$/.test(id))) {
    throw new Error(`Unexpected npm latest tag version ${latest}.`);
  }
  if (compareStableVersions(match[1]!, targetVersion) > 0) {
    throw new Error(`${name}@${latest} is already latest. Refusing to promote ${targetVersion}.`);
  }
  return latest;
}

async function fetchMetadata(
  registry: string,
  name: string,
  fetchImpl: typeof fetch,
): Promise<RegistryMetadata | null> {
  const response = await fetchImpl(`${registry}${encodeURIComponent(name)}?release-check=${Date.now()}`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      accept: 'application/vnd.npm.install-v1+json',
      'cache-control': 'no-cache',
    },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Cannot read ${name} on npm (HTTP ${response.status}).`);
  }
  return (await response.json()) as RegistryMetadata;
}

export async function publishReleaseNpm(
  versionArg: string,
  directory: string,
  deps: PublishDeps = {},
): Promise<{ published: boolean; promoted: boolean; integrity: string }> {
  const version = selectReleaseVersion(versionArg);
  const registry = (deps.registry ?? DEFAULT_REGISTRY).replace(/\/?$/, '/');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const verifyTimeoutMs = deps.verifyTimeoutMs ?? 25 * 60_000;
  const pollIntervalMs = deps.pollIntervalMs ?? 30_000;
  const log = deps.log ?? ((message: string) => console.log(message));
  const runNpm =
    deps.runNpm ??
    ((args: string[]) => {
      execFileSync('npm', [...args, `--registry=${registry}`], { stdio: 'inherit' });
    });

  const packageJsonPath =
    deps.packageJsonPath ?? resolve(new URL('../package.json', import.meta.url).pathname);
  const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    name?: string;
    version?: string;
    private?: boolean;
  };
  if (manifest.private === true) {
    throw new Error('Refusing to publish to npm while package.json has "private": true.');
  }
  if (manifest.name !== PACKAGE_NAME) {
    throw new Error(`Expected package.json name "${PACKAGE_NAME}", found "${manifest.name ?? ''}".`);
  }
  if (manifest.version !== version) {
    throw new Error(`Expected package.json version ${version}, found ${manifest.version ?? 'missing'}.`);
  }

  const archive = resolve(directory, `${PACKAGE_NAME}-${version}.tgz`);
  const expected = readFileSync(archive);
  const integrity = tarballIntegrity(expected);

  const initial = await fetchMetadata(registry, PACKAGE_NAME, fetchImpl);
  checkLatestTag(PACKAGE_NAME, initial, version);

  const existing = initial?.versions?.[version];
  let published = false;
  if (existing) {
    if (existing.dist?.integrity !== integrity) {
      throw new Error(`${PACKAGE_NAME}@${version} already exists on npm with different bytes.`);
    }
    log(`${PACKAGE_NAME}@${version} already exists on npm with matching SHA-512 integrity.`);
  } else {
    runNpm(['publish', archive, '--ignore-scripts', '--provenance', '--access=public', '--tag=next']);
    published = true;
  }

  const downloadUrl = `${registry}${PACKAGE_NAME}/-/${PACKAGE_NAME}-${version}.tgz`;
  const deadline = Date.now() + verifyTimeoutMs;
  while (true) {
    const response = await fetchImpl(downloadUrl, { signal: AbortSignal.timeout(30_000) });
    if (response.ok) {
      const actual = Buffer.from(await response.arrayBuffer());
      if (!actual.equals(expected)) {
        throw new Error(`Downloaded ${PACKAGE_NAME}@${version} differs from the verified build.`);
      }
      log(`Verified ${PACKAGE_NAME}@${version} bytes from npm.`);
      break;
    }
    if (response.status !== 404 || Date.now() >= deadline) {
      throw new Error(`Cannot download ${PACKAGE_NAME}@${version} from npm (HTTP ${response.status}).`);
    }
    log(`Waiting for npm to make ${PACKAGE_NAME}@${version} downloadable.`);
    await sleep(pollIntervalMs);
  }

  const after = await fetchMetadata(registry, PACKAGE_NAME, fetchImpl);
  if (!after?.versions?.[version]) {
    throw new Error(`${PACKAGE_NAME}@${version} is missing from npm registry metadata after publish.`);
  }
  const latest = checkLatestTag(PACKAGE_NAME, after, version);
  let promoted = false;
  if (latest !== version) {
    runNpm(['dist-tag', 'add', `${PACKAGE_NAME}@${version}`, 'latest']);
    promoted = true;
  }
  return { published, promoted, integrity };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , version, directory] = process.argv;
  if (!version || !directory) {
    throw new Error('Usage: node scripts/publish-release-npm.ts <X.Y.Z> <release directory>');
  }
  await publishReleaseNpm(version, directory);
}

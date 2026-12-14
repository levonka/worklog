import type { ReleaseManifest } from '../shared/model.ts';
import { isReleaseUrl, parseReleaseManifest, releaseCheckOf } from '../shared/model.ts';
import { RELEASE_PUBLIC_KEY } from '../shared/release-key.ts';
import { verifyRelease } from './release-sign.ts';
import type { UpdateChecker } from './update-check.ts';
import { createChecker } from './update-check.ts';

/** a dead network must not keep the check waiting: the server stays alive, the check says «could not ask» */
const MANIFEST_TIMEOUT_MS = 30_000;

/** also the reason an update by the button stops with */
export const UNSIGNED_RELEASE = 'выпуск не подписан Worklog';

export type FetchText = (url: string, timeoutMs: number) => Promise<string>;

export const httpText: FetchText = async (url, timeoutMs) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${url}: ответ ${response.status}`);
  return response.text();
};

/** a publish in progress may serve the two files from different releases: a mismatch is asked once more */
const SIGNED_ATTEMPTS = 2;

/** latest.json of the newest release, read only when its signature matches the key */
export async function fetchLatest(fetchText: FetchText, releasesUrl: string, publicKey: string): Promise<ReleaseManifest> {
  const base = `${releasesUrl.replace(/\/+$/, '')}/latest/download/latest.json`;
  for (let attempt = 1; attempt <= SIGNED_ATTEMPTS; attempt++) {
    const [text, signature] = await Promise.all([fetchText(base, MANIFEST_TIMEOUT_MS), fetchText(`${base}.sig`, MANIFEST_TIMEOUT_MS)]);
    if (!verifyRelease(text, signature.trim(), publicKey)) continue;
    const manifest = parseReleaseManifest(parseJson(text));
    if (manifest === null) break;
    return manifest;
  }
  throw new Error(UNSIGNED_RELEASE);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** the key of Worklog; another one only for a test server on this machine */
export function releaseKeyOf(releasesUrl: string, override: string | undefined): string {
  if (!isReleaseUrl(releasesUrl)) throw new Error(`Адрес выпусков должен быть https:// или http://127.0.0.1: ${releasesUrl}`);
  const local = new URL(releasesUrl);
  return override !== undefined && local.protocol === 'http:' && local.hostname === '127.0.0.1' ? override : RELEASE_PUBLIC_KEY;
}

export interface ReleaseChecker extends UpdateChecker {
  /** the last release found; null before the first successful look */
  manifest(): ReleaseManifest | null;
}

/** the installed program against the newest release; `content` is the version of the code it runs, `shell` of the shell around it */
export function createReleaseChecker(opts: {
  latest: () => Promise<ReleaseManifest>;
  content: string;
  shell: string | null;
  intervalMs: number;
  onChange: () => void;
  busy?: () => Promise<boolean>;
}): ReleaseChecker {
  let found: ReleaseManifest | null = null;
  const checker = createChecker({
    ...opts,
    ask: async () => {
      const latest = await opts.latest();
      found = latest;
      return releaseCheckOf(latest, opts.content, opts.shell);
    },
  });
  return { ...checker, manifest: () => found };
}

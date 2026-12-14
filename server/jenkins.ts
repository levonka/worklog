import { readFile } from 'node:fs/promises';
import https from 'node:https';
import tls from 'node:tls';
import type { BuildCell, BuildJob } from '../shared/model.ts';
import { buildStateOf } from '../shared/model.ts';
import { isErrorCode } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import type { JiraFiles, ReadPassword } from './jira.ts';

/** `<login>:<API token>` of one Jenkins, kept in the keychain under this name plus its host */
export const JENKINS_SERVICE_PREFIX = 'worklog-jenkins-';
const TIMEOUT_MS = 15_000;
const JOB_TREE = 'inQueue,lastBuild[number,result,building,url],property[parameterDefinitions[name]]';
const NETWORK_CODES = ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'];
const STARTED = [200, 201, 302];

export interface JenkinsTls {
  pfx?: Buffer;
  passphrase?: string;
  ca?: string[];
}

export interface JenkinsAnswer {
  status: number;
  body: string;
}

/** `auth` is `<login>:<token>`, sent as Basic only to the host it was saved for */
export type JenkinsRequest = (url: string, init: { method: 'GET' | 'POST'; auth: string; tls: JenkinsTls }) => Promise<JenkinsAnswer>;

export interface JenkinsOptions {
  readPassword: ReadPassword;
  /** the company's client certificate, the one Jira takes too; {} without it */
  tls: () => Promise<JenkinsTls>;
  request?: JenkinsRequest;
}

export interface Jenkins {
  states(jobs: readonly BuildJob[]): Promise<BuildCell[]>;
  /** started where it could, each cell with what Jenkins said */
  start(jobs: readonly BuildJob[]): Promise<BuildCell[]>;
  /** the login Jenkins takes the saved token for; throws a message for the user */
  whoAmI(host: string): Promise<string>;
}

export function jenkinsService(host: string): string {
  return `${JENKINS_SERVICE_PREFIX}${host}`;
}

export function jenkinsTokenPage(host: string): string {
  return `https://${host}/me/security/`;
}

/** the login part of a saved `<login>:<token>`, null for anything else */
export function jenkinsLogin(secret: string | null): string | null {
  const at = secret?.indexOf(':') ?? -1;
  return secret === null || at <= 0 || at === secret.length - 1 ? null : secret.slice(0, at);
}

export const httpsJenkins: JenkinsRequest = (url, { method, auth, tls: options }) =>
  new Promise((resolve, reject) => {
    try {
      const headers = { Authorization: `Basic ${Buffer.from(auth).toString('base64')}`, Accept: 'application/json' };
      const req = https.request(url, { method, ...options, headers, timeout: TIMEOUT_MS }, res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
      req.on('error', reject);
      req.end();
    } catch (error) {
      reject(error);
    }
  });

async function readIfExists(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return null;
    throw error;
  }
}

/** Jira's certificate and CA: the company's Jenkins asks for the same one; without them, a plain TLS */
export function companyTls(files: Pick<JiraFiles, 'p12Path' | 'keychainService' | 'caPath'>, readPassword: ReadPassword): () => Promise<JenkinsTls> {
  return async () => {
    const [pfx, caText] = await Promise.all([readIfExists(files.p12Path), readIfExists(files.caPath)]);
    const passphrase = pfx === null ? null : await readPassword(files.keychainService);
    return {
      ...(pfx === null || passphrase === null ? {} : { pfx, passphrase }),
      ...(caText === null ? {} : { ca: [...tls.rootCertificates, caText.toString('utf8')] }),
    };
  };
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function problemOf(answer: JenkinsAnswer, host: string): string {
  if (answer.status === 401 || answer.status === 403) return `${host} не принял токен: выпустите новый и сохраните его на странице «Интеграции»`;
  if (answer.status === 400 && answer.body.includes('SSL certificate')) return `${host} не принял сертификат: он тот же, что у Jira`;
  return `${host} ответил ${answer.status}`;
}

function requestProblem(error: unknown, host: string): string {
  if (NETWORK_CODES.some(code => isErrorCode(error, code))) return `нет связи с ${host}`;
  return `ошибка запроса к ${host} (${error instanceof Error ? error.message : String(error)})`;
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function parameterized(job: unknown): boolean {
  const properties = isRecord(job) && Array.isArray(job.property) ? job.property : [];
  return properties.some((item: unknown) => isRecord(item) && Array.isArray(item.parameterDefinitions) && item.parameterDefinitions.length > 0);
}

const jobPath = (job: BuildJob, tail: string): string => `${job.url.replace(/\/+$/, '')}/${tail}`;

export function createJenkins({ readPassword, tls: readTls, request = httpsJenkins }: JenkinsOptions): Jenkins {
  /** one keychain and certificate read for all the cells of a request */
  const session = (): { auth(host: string): Promise<string | null>; tls(): Promise<JenkinsTls> } => {
    const auths = new Map<string, Promise<string | null>>();
    let tlsOnce: Promise<JenkinsTls> | undefined;
    return {
      auth: host => {
        let found = auths.get(host);
        if (found === undefined) {
          found = readPassword(jenkinsService(host)).then(secret => (jenkinsLogin(secret?.trim() ?? null) === null ? null : (secret?.trim() ?? null)));
          auths.set(host, found);
        }
        return found;
      },
      tls: () => (tlsOnce ??= readTls()),
    };
  };

  type Read = { cell: BuildCell; job?: unknown; auth?: string; tls?: JenkinsTls };

  const read = async (job: BuildJob, s: ReturnType<typeof session>): Promise<Read> => {
    const base = { platform: job.platform, segment: job.segment };
    const host = hostOf(job.url);
    if (host === null) return { cell: { ...base, state: 'error', detail: 'адрес сборки в профиле — не ссылка' } };
    let auth: string | null;
    let options: JenkinsTls;
    try {
      auth = await s.auth(host);
      if (auth === null) return { cell: { ...base, state: 'off', detail: `нет токена для ${host}: страница «Интеграции»` } };
      options = await s.tls();
    } catch (error) {
      // a secret that cannot be read: the cell says why, the other cells go on
      return { cell: { ...base, state: 'error', detail: error instanceof Error ? error.message : String(error) } };
    }
    let answer: JenkinsAnswer;
    try {
      answer = await request(jobPath(job, `api/json?tree=${encodeURIComponent(JOB_TREE)}`), { method: 'GET', auth, tls: options });
    } catch (error) {
      return { cell: { ...base, state: 'error', detail: requestProblem(error, host) } };
    }
    if (answer.status === 404) return { cell: { ...base, state: 'missing', detail: 'в Jenkins нет задачи этой ветки: она появится, когда Jenkins просканирует ветки' } };
    if (answer.status !== 200) return { cell: { ...base, state: 'error', detail: problemOf(answer, host) } };
    const body = parsed(answer.body);
    const state = buildStateOf(body);
    if (state === null) return { cell: { ...base, state: 'error', detail: `${host} ответил непонятно` } };
    return { cell: { ...base, ...state }, job: body, auth, tls: options };
  };

  const startOne = async (job: BuildJob, s: ReturnType<typeof session>): Promise<BuildCell> => {
    const found = await read(job, s);
    const { cell, auth, tls: options } = found;
    if (auth === undefined || options === undefined || cell.state === 'queued') return cell;
    const host = hostOf(job.url) ?? '';
    try {
      const answer = await request(jobPath(job, parameterized(found.job) ? 'buildWithParameters' : 'build'), { method: 'POST', auth, tls: options });
      if (!STARTED.includes(answer.status)) return { ...cell, state: 'error', detail: `не запустилась: ${problemOf(answer, host)}` };
    } catch (error) {
      return { ...cell, state: 'error', detail: `не запустилась: ${requestProblem(error, host)}` };
    }
    return { ...cell, state: 'queued' };
  };

  return {
    async states(jobs) {
      const s = session();
      return Promise.all(jobs.map(async job => (await read(job, s)).cell));
    },
    async start(jobs) {
      const s = session();
      return Promise.all(jobs.map(job => startOne(job, s)));
    },
    async whoAmI(host) {
      const s = session();
      const auth = await s.auth(host);
      if (auth === null) throw new Error('нет токена');
      let answer: JenkinsAnswer;
      try {
        answer = await request(`https://${host}/whoAmI/api/json`, { method: 'GET', auth, tls: await s.tls() });
      } catch (error) {
        throw new Error(requestProblem(error, host));
      }
      if (answer.status !== 200) throw new Error(problemOf(answer, host));
      const body = parsed(answer.body);
      const name = isRecord(body) && typeof body.name === 'string' ? body.name : null;
      // a token Jenkins does not take makes the request a guest's
      if (name === null || name === 'anonymous') throw new Error(`${host} не принял токен: выпустите новый и сохраните его на странице «Интеграции»`);
      return name;
    },
  };
}

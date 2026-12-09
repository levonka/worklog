import type { Profile } from '../shared/model.ts';
import { buildJobs } from '../shared/model.ts';
import { HttpError } from './http.ts';
import type { Route } from './http.ts';
import { isRecord, isString } from './guards.ts';
import type { Jenkins } from './jenkins.ts';

const OK = 200;
const BAD_REQUEST = 400;
const UNAVAILABLE = 503;
// the branch becomes a part of the job's address: nothing that leaves the job's folder
const BRANCH = /^[A-Za-z0-9._/-]+$/;

export interface BuildRoutesOptions {
  jenkins: Jenkins;
  profile: Profile | null;
}

function branchOf(value: unknown): string {
  if (!isString(value) || !BRANCH.test(value) || value.includes('..')) throw new HttpError(BAD_REQUEST, 'Неверное имя ветки');
  return value;
}

/** the jobs come from the profile's templates only: the window names a platform and a segment, never an address */
export function createBuildRoutes(options: BuildRoutesOptions | undefined): Route[] {
  return [
    {
      method: 'GET',
      pattern: /^\/api\/builds$/,
      handler: async ctx => {
        if (options === undefined) return { status: OK, body: { cells: [] } };
        const jobs = buildJobs(branchOf(ctx.query.get('branch')), ctx.query.getAll('platform'), options.profile);
        return { status: OK, body: { cells: await options.jenkins.states(jobs) } };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/builds$/,
      handler: async ctx => {
        if (options === undefined) throw new HttpError(UNAVAILABLE, 'Сборки не настроены');
        const raw = await ctx.readBody();
        if (!isRecord(raw) || !Array.isArray(raw.cells)) throw new HttpError(BAD_REQUEST, 'Нет поля cells');
        const branch = branchOf(raw.branch);
        const wanted = raw.cells.flatMap((cell: unknown) => (isRecord(cell) && isString(cell.platform) && isString(cell.segment) ? [`${cell.platform}\n${cell.segment}`] : []));
        const platforms = [...new Set(wanted.map(key => key.split('\n')[0]))];
        const jobs = buildJobs(branch, platforms, options.profile).filter(job => wanted.includes(`${job.platform}\n${job.segment}`));
        if (jobs.length === 0) throw new HttpError(BAD_REQUEST, 'Нет таких сборок в профиле');
        return { status: OK, body: { cells: await options.jenkins.start(jobs) } };
      },
    },
  ];
}

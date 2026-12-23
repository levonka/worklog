import type { ProfileLinkGroup, ProfileUpload } from '../shared/model.ts';
import { newProfileLinks, ProfileError } from '../shared/model.ts';
import { readEnvFile, setEnvValue, settingIn } from './env-file.ts';
import { writeTextAtomic } from './fs-utils.ts';
import { loadProfile, profileFromText, profileVersionOf } from './profile.ts';

export interface ProfileUploadOptions {
  profilePath: string;
  envFile: string;
  gitlabUser?: string;
  importLinks: (groups: readonly ProfileLinkGroup[]) => Promise<{ added: number; present: number }>;
}

/** the profile from a file picked in the window; a bad one changes nothing */
export async function saveUploadedProfile(text: string, opts: ProfileUploadOptions): Promise<ProfileUpload> {
  if (profileVersionOf(text) === null) throw new ProfileError('Это не профиль компании или файл повреждён. Нужен файл .json, который прислали для Worklog');
  const profile = profileFromText(text, 'из файла');
  const previous = await loadProfile(opts.profilePath);
  const { groups, skipped } = newProfileLinks(profile, previous.profile, opts.gitlabUser);
  // the profile goes last: after a failure the next try still sees the previous one and adds every link
  const { added, present } = await opts.importLinks(groups);
  const jiraIsNew = profile.jira !== undefined && previous.error === null && previous.profile?.jira === undefined;
  if (jiraIsNew && settingIn(readEnvFile(opts.envFile), 'WORKLOG_JIRA') === undefined) await setEnvValue(opts.envFile, 'WORKLOG_JIRA', 'off');
  // an update of Worklog would fetch the previous profile again
  await setEnvValue(opts.envFile, 'WORKLOG_PROFILE_SOURCE', '');
  await writeTextAtomic(opts.profilePath, text);
  return { added, present, skipped };
}

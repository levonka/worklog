import { envFilePath } from '../server/env-file.ts';
import { errorMessage } from '../server/fs-utils.ts';
import type { CliResult } from './commands.ts';
import { isSetupCommand } from './setup-commands.ts';

async function withConfig(argv: string[]): Promise<CliResult> {
  let config: typeof import('../server/config.ts');
  try {
    config = await import('../server/config.ts');
  } catch (error) {
    return { code: 1, stdout: '', stderr: `${errorMessage(error)}\nИсправить: worklog config set <ИМЯ> <значение>, проверить: worklog doctor\n` };
  }
  const { loadProfile } = await import('../server/profile.ts');
  const { runCli } = await import('./commands.ts');
  const { SECURITY_BIN, secretStore } = await import('../server/secrets.ts');
  const secrets = secretStore(config.PLATFORM, { securityBin: SECURITY_BIN, secretsBin: config.SECRETS_BIN });
  const { withPersonalBranch } = await import('../shared/model.ts');
  const { gitReadyCheck } = await import('../server/git-ready.ts');
  const { profile, error } = await loadProfile(config.PROFILE_PATH);
  if (error !== null) process.stderr.write(`${error}\n`);
  return runCli(argv, {
    dataDir: config.DATA_DIR,
    ...config.SNAPSHOT_PLACE,
    chromeDir: config.CHROME_DIR,
    codeRoot: config.CODE_ROOT,
    gitReady: gitReadyCheck(config.INSTALL_MODE, config.PLATFORM),
    profile: withPersonalBranch(profile, config.PERSONAL_BRANCH),
    envFile: config.ENV_FILE,
    profilePath: config.PROFILE_PATH,
    profileSource: config.PROFILE_SOURCE,
    gitlabUser: config.GITLAB_USER,
    transcribe: config.TRANSCRIBE,
    talkOrigin: config.TALK_ORIGIN,
    talkService: config.TALK_SERVICE,
    chatOrigin: config.CHAT_ORIGIN,
    chatUser: config.CHAT_USER,
    chatService: config.CHAT_SERVICE,
    readSecret: service => secrets.read(service),
  });
}

const argv = process.argv.slice(2);
async function setup(argv: string[]): Promise<CliResult> {
  const { runSetup } = await import('./setup.ts');
  return runSetup(argv, { envFile: envFilePath() });
}

const { code, stdout, stderr } = isSetupCommand(argv[0]) ? await setup(argv) : await withConfig(argv);
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = code;

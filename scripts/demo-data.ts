// fills a data folder with invented directions, todos, links, a note, colleagues and calls for screenshots and manual checks: node scripts/demo-data.ts <data dir> <profile file>
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDate, nextWorkday } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import { Store } from '../server/store.ts';
import { saveBotEntry } from '../server/bot-log.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DAY_MS = 24 * 60 * 60 * 1000;

/** a two-second video for «▶ Запись»; null without ffmpeg */
function recordVideo(file: string): string | null {
  const result = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x0a84ff:s=640x360:d=2', '-pix_fmt', 'yuv420p', file, '-y']);
  return result.status === 0 ? file : null;
}

/** a shared-screen picture for a call frame: boxes of a diagram drawn by ffmpeg; null without ffmpeg */
function drawFrame(file: string): string | null {
  const boxes = [
    'drawbox=x=0:y=0:w=1280:h=56:color=0xe8e8ed:t=fill',
    'drawbox=x=90:y=200:w=260:h=140:color=0x0a84ff:t=fill',
    'drawbox=x=510:y=200:w=260:h=140:color=0x30d158:t=fill',
    'drawbox=x=930:y=200:w=260:h=140:color=0xff9f0a:t=fill',
    'drawbox=x=350:y=262:w=160:h=16:color=0x8e8e93:t=fill',
    'drawbox=x=770:y=262:w=160:h=16:color=0x8e8e93:t=fill',
    'drawbox=x=510:y=460:w=260:h=140:color=0xbf5af2:t=fill',
    'drawbox=x=632:y=340:w=16:h=120:color=0x8e8e93:t=fill',
  ].join(',');
  const result = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=white:s=1280x720,${boxes}`, '-frames:v', '1', file, '-y']);
  return result.status === 0 ? file : null;
}

export async function seedDemo(dataDir: string, profilePath: string): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(profilePath, JSON.stringify(TEST_PROFILE, null, 2));
  const env = { ...process.env, WORKLOG_DATA_DIR: dataDir, WORKLOG_PROFILE: profilePath, WORKLOG_ENV_FILE: '/nonexistent', WORKLOG_JIRA: 'off' };
  const worklog = (...args: string[]): string => execFileSync(path.join(ROOT, 'bin', 'worklog'), args, { env, encoding: 'utf8' }).trim();

  const map = worklog('dir', 'add', 'Карта пунктов выдачи', '--ticket', 'APP-101', '--ticket', 'WEB-102');
  worklog('link', 'add', map, 'https://www.figma.com/design/demo/Map', '--title', 'макет');
  worklog('link', 'add', map, 'https://wiki.example.com/pages/viewpage.action?pageId=101', '--title', 'BRD', '--desc', 'Пункты выдачи на карте рядом с адресом; тексты ошибок согласует дизайнер');
  worklog('event', map, 'Разобрал BRD, задал аналитику вопросы по радиусу поиска');
  worklog('event', map, 'Сверстал виджет карты, осталось состояние ошибки');
  worklog('todo', 'add', 'Уточнить текст ошибки карты', '--dir', map, '--from', 'Ани');
  worklog('todo', 'edit', worklog('todo', 'add', 'Прогнать e2e по карте', '--dir', map), '--background');

  const certificate = worklog('dir', 'add', 'Сертификат для стенда', '--ticket', 'WEB-110', '--status', 'wait', '--waiting', 'девопсы');
  worklog('event', certificate, 'Создал задачу девопсам на выпуск сертификата, жду реакции');

  const theme = worklog('dir', 'add', 'Тёмная тема настроек', '--ticket', 'APP-120', '--status', 'mr');
  worklog('link', 'add', theme, 'https://git.example.com/team/app/-/merge_requests/42', '--title', 'MR !42', '--desc', 'APP-120 Тёмная тема в настройках');
  worklog('link', 'add', theme, 'https://git.example.com/team/api/-/merge_requests/318', '--title', 'MR !318', '--desc', 'APP-120 Цвета темы в ответе настроек');
  worklog('event', theme, 'Поправил замечания ревью по контрасту');

  worklog('dir', 'add', 'Экспорт истории заказов', '--ticket', 'APP-160', '--status', 'backlog');
  worklog('dir', 'add', 'Фильтр по брендам', '--ticket', 'WEB-170', '--status', 'backlog');

  worklog('dir', 'add', 'Push-уведомления', '--ticket', 'APP-130', '--ticket', 'WEB-131', '--status', 'test');
  worklog('dir', 'add', 'Удаление старых тоглов', '--ticket', 'WEB-140', '--status', 'release');
  const widget = worklog('dir', 'add', 'Платёжный виджет', '--ticket', 'APP-150', '--status', 'parked');
  worklog('dir', 'add', 'SEO-тексты', '--ticket', 'WEB-160', '--status', 'done');

  worklog('todo', 'add', 'Ответить в треде про релиз', '--due', localDate(new Date()));
  const inDays = (days: number): string => localDate(new Date(Date.now() + days * 86_400_000));
  worklog('todo', 'add', 'Сдать отчёт по спринту', '--due', inDays(6));
  worklog('todo', 'add', 'Продлить пропуск в офис', '--due', nextWorkday(localDate(new Date())), '--on-day');
  worklog('todo', 'add', 'Обновить сертификат стенда', '--due', inDays(40), '--on-day');
  worklog('todo', 'add', 'Подать заявку на отпуск', '--due', inDays(90), '--on-day');
  const review = worklog('todo', 'add', 'Посмотреть MR коллеги', '--from', 'Олега', '--link', 'https://git.example.com/team/app/-/merge_requests/41');
  worklog('todo', 'edit', review, '--background');
  worklog('repeat', 'add', 'Дейлик', '--every', 'weekdays', '--time', '11:30', '--link', 'https://meet.example.com/daily');
  worklog('repeat', 'add', 'Проверить почту', '--every', 'day', '--link', 'https://mail.example.com');

  worklog('quicklink', 'add', 'Каждый день', 'Почта', 'https://mail.example.com');
  worklog('quicklink', 'add', 'Каждый день', 'Календарь', 'https://calendar.example.com');
  worklog('quicklink', 'add', 'Разработка', 'Jira', 'https://jira.example.com', '--desc', 'Вход по сертификату');
  worklog('quicklink', 'add', 'Разработка', 'GitLab', 'https://git.example.com');

  const today = new Date();
  const monthDay = `${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  worklog('colleague', 'add', 'Олег Смирнов', '--position', 'Бэкенд-разработчик', '--team', 'Платежи', '--area', 'бэк: платежи', '--area', 'бэк: профиль', '--contact', '@oleg.s', '--birthday', '03-14', '--note', 'Отвечает быстро в личке, созвоны лучше после 14');
  worklog('colleague', 'add', 'Марина Соколова', '--position', 'QA', '--area', 'тестирование', '--area', 'оплата', '--birthday', monthDay);
  worklog('colleague', 'add', 'Вера Козлова', '--position', 'Дизайнер', '--area', 'дизайн', '--area', 'карта пунктов', '--birthday', '10', '--chat', 'https://chat.example.com/direct/vera.kozlova');
  worklog('colleague', 'add', 'Игорь Лебедев', '--position', 'Тимлид бэкенда', '--area', 'бэк');
  // written before he left: the note asks to be checked
  worklog('note', 'add', 'Кто перезапускает тестовый стенд', '--body', 'Стенд перезапускает @Игорь Лебедев — писать ему в личку с названием стенда.', '--dir', map);
  worklog('colleague', 'edit', 'Игорь Лебедев', '--archive');
  worklog('event', map, '@Марина Соколова подтвердила баг выдачи точек на стенде');
  worklog('event', map, 'Обсудил с @Олегом Смирновым формат статуса заказа');
  worklog('todo', 'add', 'Прислать макет состояния ошибки', '--dir', map, '--from', '@Вера Козлова');
  worklog('agreement', 'add', 'Ошибку 409 на оплате показываем как «повторите позже»', '--with', 'Олег Смирнов', '--dir', map, '--link', 'https://chat.example.com/m/409');
  // «Не получилось» on the «Интеграции» page
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  // Jira is off in the demo: the map's statuses and sub-tasks as a poll would write them
  const subtask = (key: string, summary: string, type: string, status: string, done = false) => ({ key, summary, type, status, done });
  await store.applyJira(
    [
      {
        key: 'APP-101',
        status: 'Open',
        segments: ['EU', 'US'],
        subtasks: [
          subtask('APP-201', 'Карта не центрируется на адресе доставки', 'Bug', 'In Review'),
          subtask('APP-202', 'Пустой список пунктов при смене города', 'Bug', 'Open'),
          subtask('APP-203', 'Тестирование карты', 'Test', 'In QA'),
          subtask('APP-204', 'Сборка на стенд EU', 'Build', 'Closed', true),
          subtask('APP-205', 'Сборка на стенд US', 'Build', 'Closed', true),
        ],
      },
      { key: 'WEB-102', status: 'Open', segments: ['EU', 'US'] },
    ],
    new Date().toISOString(),
  );
  const { run } = await store.startRun({ template: 'integration', integration: 'transcribe-connect', include: [], extra: '', branch: 'dev' });
  await store.finishRun(run.id, new Date(), 'нет ffmpeg - поставьте: brew install ffmpeg');
  const transcriptDir = await mkdtemp(path.join(tmpdir(), 'worklog-demo-call-'));
  const transcript = path.join(transcriptDir, 'call.txt');
  await writeFile(transcript, 'Олег: статус заказа отдадим отдельным полем status.\nМарина: тогда тесты на ошибки перепишу под него.\n');
  const call = worklog(
    'call', 'add', '--with', 'Олег Смирнов', '--with', 'Марина Соколова', '--at', `${localDate(today)} 10:00`, '--duration', '30', '--dir', map,
    '--summary', 'Формат статуса заказа и ошибки оплаты на карте',
    '--outcome', '@Олег Смирнов отдаёт поле status', '--outcome', 'Ошибки показываем по коду, не по тексту',
    '--transcript', transcript,
  );
  await rm(transcriptDir, { recursive: true, force: true });
  worklog('todo', 'add', 'Переписать разбор статуса на поле status', '--dir', map, '--from', '@Олег Смирнов', '--call', call);

  const at = (daysAgo: number, time: string): string => `${localDate(new Date(today.getTime() - daysAgo * DAY_MS))} ${time}`;
  worklog(
    'call', 'add', '--title', 'Планёрка платежей', '--with', 'Олег Смирнов', '--with', 'Марина Соколова', '--at', at(9, '11:00'), '--duration', '45', '--dir', map,
    '--summary', 'Разобрали ошибки оплаты на карте и порядок релиза',
    '--outcome', 'Релиз карты — после фикса 409',
    '--next', 'Схема повторов оплаты', '--next', 'Кто пишет тексты ошибок',
  );
  const longDir = await mkdtemp(path.join(tmpdir(), 'worklog-demo-long-'));
  const longTranscript = path.join(longDir, 'call.txt');
  await writeFile(
    longTranscript,
    [
      '[00:00:05] Олег Смирнов: Начнём с повторов оплаты, я нарисовал схему.',
      '[00:04:30] Олег Смирнов: После 409 клиент ждёт и повторяет не больше трёх раз.',
      '[00:05:10] Марина Соколова: А если все три раза 409? Что видит пользователь?',
      '[00:05:25] Олег Смирнов: Ошибку «повторите позже», текст пока черновой.',
      '[00:12:10] Марина Соколова: Тексты ошибок пока никто не согласовал.',
      '[00:18:40] Пётр Волков: Дизайн ошибок пришлю до пятницы.',
      '[00:25:00] Олег Смирнов: Кэш точек на карте сбрасываем раз в час.',
      '',
    ].join('\n'),
  );
  const frame = drawFrame(path.join(longDir, 'scheme.png'));
  // next to the data, not in the folder removed below: «▶ Запись» opens it
  const video = recordVideo(path.join(path.dirname(profilePath), 'planning.mp4'));
  const planning = worklog(
    'call', 'add', '--title', 'Планёрка платежей', '--absent', '--with', 'Олег Смирнов', '--with', 'Марина Соколова', '--guest', 'Пётр Волков',
    '--at', at(2, '11:00'), '--duration', '52', '--dir', map, '--dir', widget,
    '--summary', 'Схема повторов оплаты, тексты ошибок и кэш точек на карте',
    '--for-me', 'Карта: кэш точек сбрасывается раз в час — поправить запрос', '--for-me', 'Состояние ошибки ждёт дизайна до пятницы',
    '--promise', '@Олег Смирнов: прислать схему повторов', '--promise', 'Пётр Волков: дизайн ошибок до пятницы',
    '--topic', '[00:05] Повторы оплаты — после 409 не больше трёх повторов', '--topic', '[12:10] Тексты ошибок — пока не согласованы',
    '--topic', '[25:00] Кэш точек — сброс раз в час',
    '--outcome', 'Повторяем оплату не больше трёх раз', '--open', 'Кто согласует тексты ошибок',
    '--next', 'Проверить схему на стенде',
    ...(video === null ? [] : ['--recording', video]),
    ...(frame === null ? [] : ['--frame', `${frame}@04:30 схема повторов оплаты`]),
    '--transcript', longTranscript,
  );
  await rm(longDir, { recursive: true, force: true });
  worklog('call', 'edit', planning, '--promise-done', '1');

  worklog('note', 'add', 'Ключ карты на стендах', '--dir', map, '--body', 'На стендах ключ API карты берётся из конфига стенда, на проде — из переменной окружения.', '--link', 'https://wiki.example.com/pages/viewpage.action?pageId=102 Настройки карты');

  const todayAt = (hour: number, minute: number): string => {
    const at = new Date();
    at.setHours(hour, minute, 0, 0);
    return at.toISOString();
  };
  const chat = 'https://chat.example.com/direct/DemoRoomAnnaKotova';
  await saveBotEntry(dataDir, { id: 'demo1', at: todayAt(10, 12), login: 'kotova_av', question: 'есть ли на десктопе экран службы поддержки и какая у него ссылка?', link: `${chat}?msg=demo1`, branch: null, answer: 'Да, есть: страница «Служба поддержки» по адресу /support-service. Её открывает пункт «Помощь» в меню профиля.', answeredAt: todayAt(10, 12) });
  await saveBotEntry(dataDir, { id: 'demo2', at: todayAt(11, 40), login: 'kotova_av', question: 'по APP-101 что показывается, если пунктов выдачи рядом нет?', link: `${chat}?msg=demo2`, branch: 'feature/APP-101_map', answer: 'Ветка: feature/APP-101_map\nПод картой текст «Рядом нет пунктов выдачи» и кнопка «Расширить радиус» — радиус растёт с 3 до 10 км.', answeredAt: todayAt(11, 41) });
  await saveBotEntry(dataDir, { id: 'demo3', at: todayAt(12, 5), login: 'kotova_av', question: 'откуда берутся тексты ошибок оплаты?', link: `${chat}?msg=demo3`, branch: null, failure: 'timeout', answeredAt: todayAt(12, 10) });
}

/** a project on dev beside a bare origin with the map direction's branch, two child branches and MRs 12 and 14; branches named by hand: one for the certificate, two for the push notifications */
export async function seedDemoCode(codeDir: string): Promise<void> {
  const parent = path.dirname(codeDir);
  const origin = path.join(parent, 'origin.git');
  const seed = await mkdtemp(path.join(tmpdir(), 'worklog-demo-seed-'));
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=Демо', '-c', 'user.email=demo@example.com', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
  const base = 'feature/APP-101_WEB-102';
  try {
    await mkdir(parent, { recursive: true });
    execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
    execFileSync('git', ['init', '-q', '-b', 'dev', seed]);
    git(seed, 'commit', '-q', '--allow-empty', '-m', 'Начало');
    git(seed, 'remote', 'add', 'origin', origin);
    git(seed, 'push', '-q', 'origin', 'dev');
    const heads: string[] = [];
    for (const [branch, from, message] of [[base, 'dev', 'Виджет карты'], [`${base}_widget`, base, 'Состояния виджета'], [`${base}_errors`, base, 'Тексты ошибок']]) {
      git(seed, 'checkout', '-q', '-b', branch, from);
      git(seed, 'commit', '-q', '--allow-empty', '-m', message);
      git(seed, 'push', '-q', 'origin', branch);
      heads.push(git(seed, 'rev-parse', 'HEAD'));
    }
    git(seed, 'checkout', '-q', 'dev');
    git(seed, 'push', '-q', 'origin', 'dev:WEB-110-cert', 'dev:WEB-131_APP-130', 'dev:release/WEB-131_APP-130');
    git(origin, 'update-ref', 'refs/merge-requests/12/head', heads[0] ?? '');
    git(origin, 'update-ref', 'refs/merge-requests/14/head', heads[1] ?? '');
    execFileSync('git', ['clone', '-q', '-b', 'dev', origin, codeDir], { stdio: 'pipe' });
  } finally {
    await rm(seed, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dataDir, profilePath, codeDir] = process.argv.slice(2);
  if (dataDir === undefined || profilePath === undefined) {
    console.error('Использование: node scripts/demo-data.ts <папка данных> <файл профиля> [папка проекта]');
    process.exit(2);
  }
  await seedDemo(path.resolve(dataDir), path.resolve(profilePath));
  if (codeDir !== undefined) await seedDemoCode(path.resolve(codeDir));
}

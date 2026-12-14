import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationsView as View, IntegrationTask } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';
import { IntegrationsView } from './integrations-view';

const JIRA: NonNullable<View['jira']> = { state: 'none', detail: 'не подключена', steps: { cert: 'todo', password: 'todo', token: 'todo' }, tokenPageUrl: 'https://jira.example.com/secure/ViewProfile.jspa' };

const VIEW: View = {
  jira: JIRA,
  transcribe: { state: 'none', detail: 'расшифровка не подключена' },
  secondAgent: { agent: 'codex', state: 'none', detail: 'Codex найден: /opt/codex' },
  terminal: { value: 'terminal', installed: ['warp', 'terminal'] },
  editor: { value: null, installed: ['vscode'] },
  talk: { state: 'none', detail: 'нет адреса пространства и ключа', url: null },
  chat: { state: 'none', detail: 'нет адреса, нет user id, нет токена', url: null, userId: null },
  jenkins: [],
  platform: 'mac',
  branch: null,
};

function fakeIntegrations(view: View | null) {
  return {
    view: signal<View | null>(view),
    loading: signal(false),
    restarting: signal(false),
    failure: signal<string | null>(null),
    running: signal<ReadonlySet<IntegrationTask>>(new Set()),
    failures: signal<ReadonlyMap<IntegrationTask, string>>(new Map()),
    reset: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    reloadIfWatched: vi.fn(),
    set: vi.fn(async (): Promise<boolean> => true),
    start: vi.fn(async () => undefined),
    saveCert: vi.fn(async () => true),
    saveSecret: vi.fn(async () => true),
  };
}

describe('IntegrationsView', () => {
  let fixture: ComponentFixture<IntegrationsView>;
  let host: HTMLElement;
  let store: ReturnType<typeof fakeIntegrations>;

  function render(view: View | null): void {
    store = fakeIntegrations(view);
    TestBed.configureTestingModule({ providers: [{ provide: IntegrationsStore, useValue: store }] });
    fixture = TestBed.createComponent(IntegrationsView);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function button(text: string): HTMLButtonElement | undefined {
    return Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === text);
  }

  function groups(): string[] {
    return Array.from(host.querySelectorAll('.iv__group')).map(group => group.getAttribute('aria-label') ?? '');
  }

  afterEach(() => TestBed.resetTestingModule());

  it('loads on opening and shows a group for each integration', () => {
    render(VIEW);
    expect(store.load).toHaveBeenCalled();
    expect(groups()).toEqual(['Jira', 'Расшифровка созвонов', 'Толк', 'Rocket.Chat', 'Бот в чате', 'Второй агент', 'Терминал и редактор']);
  });

  it('has no Jira without it in the profile and no second agent when none is found', () => {
    render({ ...VIEW, jira: null, secondAgent: null });
    expect(groups()).toEqual(['Расшифровка созвонов', 'Толк', 'Rocket.Chat', 'Бот в чате', 'Терминал и редактор']);
  });

  it('Подключить hands the transcription to the agent; while it works no second start', () => {
    render(VIEW);
    const transcribe = host.querySelector('[aria-label="Расшифровка созвонов"]');
    Array.from(transcribe?.querySelectorAll('button') ?? []).find(item => item.textContent?.trim() === 'Подключить')?.click();
    expect(store.start).toHaveBeenCalledWith('transcribe-connect');
    store.running.set(new Set(['transcribe-connect']));
    fixture.detectChanges();
    expect(transcribe?.textContent).toContain('Агент работает в терминале…');
    expect(Array.from(transcribe?.querySelectorAll('button') ?? []).map(item => item.textContent?.trim())).toEqual(['Сбросить']);
  });

  it('Удалить asks again in its row before the agent removes the transcription', () => {
    render({ ...VIEW, transcribe: { state: 'on', detail: 'whisper, модель ggml-small.bin' } });
    button('Удалить')?.click();
    fixture.detectChanges();
    expect(store.start).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Убрать программы и модель расшифровки?');
    host.querySelector<HTMLButtonElement>('.iv__button_danger')?.click();
    expect(store.start).toHaveBeenCalledWith('transcribe-remove');
  });

  it('a broken integration shows why and offers the agent to fix it', () => {
    render({ ...VIEW, secondAgent: { agent: 'codex', state: 'error', detail: '/opt/codex не найден или не запускается', fix: 'почини второго агента в worklog' } });
    expect(host.textContent).toContain('/opt/codex не найден или не запускается');
    button('Починить')?.click();
    expect(store.start).toHaveBeenCalledWith('second-agent-fix');
  });

  function section(label: string): Element | null {
    return host.querySelector(`[aria-label="${label}"]`);
  }

  it('неудачная починка расшифровки видна у «Починить», идущую можно сбросить', () => {
    render({ ...VIEW, transcribe: { state: 'error', detail: 'нет модели' } });
    store.failures.set(new Map([['transcribe-fix', 'модель не скачалась']]));
    fixture.detectChanges();
    expect(section('Расшифровка созвонов')?.textContent).toContain('Не получилось: модель не скачалась');
    store.running.set(new Set(['transcribe-fix']));
    fixture.detectChanges();
    expect(section('Расшифровка созвонов')?.textContent).not.toContain('Не получилось');
    Array.from(section('Расшифровка созвонов')?.querySelectorAll('button') ?? []).find(item => item.textContent?.trim() === 'Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['transcribe-connect', 'transcribe-fix', 'transcribe-remove']);
  });

  it('неудачное подключение второго агента видно у «Подключить», идущее можно сбросить', () => {
    render(VIEW);
    store.failures.set(new Map([['second-agent-connect', 'нет прав на папку']]));
    fixture.detectChanges();
    expect(section('Второй агент')?.textContent).toContain('Не получилось: нет прав на папку');
    store.running.set(new Set(['second-agent-connect']));
    fixture.detectChanges();
    Array.from(section('Второй агент')?.querySelectorAll('button') ?? []).find(item => item.textContent?.trim() === 'Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['second-agent-connect', 'second-agent-fix']);
  });

  function sectionButton(label: string, text: string): HTMLButtonElement | undefined {
    return Array.from(section(label)?.querySelectorAll('button') ?? []).find(item => item.textContent?.trim() === text);
  }

  it('у Толка, Rocket.Chat и Jenkins - агент в любой момент', () => {
    render({ ...VIEW, jenkins: [{ host: 'ci.example.com', state: 'none', detail: 'нет токена', user: null, tokenPageUrl: 'https://ci.example.com/me/configure' }] });
    sectionButton('Толк', 'Через агента')?.click();
    sectionButton('Rocket.Chat', 'Через агента')?.click();
    sectionButton('Jenkins', 'Через агента')?.click();
    expect(store.start.mock.calls).toEqual([['talk-connect'], ['chat-connect'], ['jenkins-connect']]);
  });

  it('без Jenkins в профиле нет и его кнопки агента', () => {
    render(VIEW);
    expect(host.querySelectorAll('wl-agent-action').length).toBe(2);
  });

  it('у подключённых интеграций нет кнопки агента', () => {
    render({
      ...VIEW,
      jira: { ...JIRA, state: 'on', detail: 'отвечает', steps: { cert: 'done', password: 'done', token: 'done' } },
      transcribe: { state: 'on', detail: 'whisper' },
      secondAgent: { agent: 'codex', state: 'on', detail: 'Codex' },
      talk: { state: 'on', detail: 'ключ в связке ключей', url: 'https://talk.example.com' },
      chat: { state: 'on', detail: 'токен в связке ключей', url: 'https://chat.example.com', userId: 'u1' },
      jenkins: [{ host: 'ci.example.com', state: 'on', detail: 'вход как me', user: 'me', tokenPageUrl: 'https://ci.example.com/me/configure' }],
    });
    expect(Array.from(host.querySelectorAll('button')).map(item => item.textContent?.trim()).filter(text => text?.includes('агента'))).toEqual([]);
  });

  it('пока агент работает у подключённой интеграции, его можно сбросить', () => {
    render({ ...VIEW, talk: { state: 'on', detail: 'ключ в связке ключей', url: 'https://talk.example.com' } });
    store.running.set(new Set(['talk-connect']));
    fixture.detectChanges();
    expect(section('Толк')?.textContent).toContain('Агент работает в терминале…');
    sectionButton('Толк', 'Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['talk-connect']);
  });

  it('the second agent is switched off in place', () => {
    render({ ...VIEW, secondAgent: { agent: 'codex', state: 'on', detail: '/opt/codex' } });
    button('Отключить')?.click();
    expect(store.set).toHaveBeenCalledWith('second-agent', 'off');
  });

  it('a terminal or editor is sent only when it changes', () => {
    render(VIEW);
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    const editor = host.querySelector<HTMLSelectElement>('select[aria-label="Редактор"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Warp', 'Терминал']);
    expect(Array.from(editor?.options ?? []).map(option => option.textContent)).toEqual(['VS Code', 'Нет']);
    expect(editor?.value).toBe('none');
    terminal?.dispatchEvent(new Event('change'));
    expect(store.set).not.toHaveBeenCalled();
    if (terminal !== null) terminal.value = 'warp';
    terminal?.dispatchEvent(new Event('change'));
    expect(store.set).toHaveBeenCalledWith('terminal', 'warp');
  });

  it('на Windows в списке только терминалы Windows', () => {
    render({ ...VIEW, platform: 'win', terminal: { value: 'windows-terminal', installed: ['warp', 'windows-terminal', 'powershell'] } });
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Windows Terminal', 'PowerShell']);
    expect(terminal?.value).toBe('windows-terminal');
  });

  it('на маке терминалы Windows не предлагаются', () => {
    render({ ...VIEW, terminal: { value: 'terminal', installed: ['warp', 'terminal', 'powershell'] } });
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Warp', 'Терминал']);
  });

  it('a refused choice puts the list back to the saved value', async () => {
    render(VIEW);
    store.set.mockResolvedValueOnce(false);
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    if (terminal !== null) terminal.value = 'warp';
    terminal?.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve));
    expect(terminal?.value).toBe('terminal');
  });

  it('a broken integration shows how to fix it as well', () => {
    render({ ...VIEW, transcribe: { state: 'error', detail: 'нет модели /opt/model.bin', fix: 'почини расшифровку созвонов в worklog' } });
    expect(host.textContent).toContain('почини расшифровку созвонов в worklog');
  });

  it('keeps a chosen editor that is no longer found in the list', () => {
    render({ ...VIEW, editor: { value: 'cursor', installed: ['vscode'] } });
    const editor = host.querySelector<HTMLSelectElement>('select[aria-label="Редактор"]');
    expect(Array.from(editor?.options ?? []).map(option => option.textContent)).toEqual(['Cursor — не найден', 'VS Code', 'Нет']);
  });

  it('while the server restarts it says so instead of the rows', () => {
    render(VIEW);
    store.restarting.set(true);
    fixture.detectChanges();
    expect(groups()).toEqual([]);
    expect(host.textContent).toContain('Worklog перезапускается с новыми настройками…');
  });
});

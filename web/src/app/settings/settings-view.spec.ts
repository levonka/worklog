import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationsView as View, ProfileUpload } from '@worklog/model';
import { TEST_PROFILE } from '@worklog/test-profile';
import { IntegrationsStore } from '../integrations/integrations-store';
import { ProfileStore } from '../core/profile-store';
import { SettingsView } from './settings-view';

const BRANCH: NonNullable<View['branch']> = { template: null, separator: null, profile: { prefix: 'feature/', separator: '_' } };

const VIEW: View = {
  profile: { state: 'on', detail: 'Jira, проектов: 2' },
  jira: null,
  transcribe: { state: 'none', detail: '' },
  secondAgent: null,
  terminal: { value: 'terminal', installed: ['warp', 'terminal'] },
  editor: { value: null, installed: ['vscode'] },
  talk: { state: 'none', detail: '', url: null },
  chat: { state: 'none', detail: '', url: null, userId: null },
  jenkins: [],
  platform: 'mac',
  models: [],
  branch: BRANCH,
};

function fakeIntegrations(view: View | null) {
  return {
    view: signal<View | null>(view),
    loading: signal(false),
    restarting: signal(false),
    failure: signal<string | null>(null),
    load: vi.fn(async () => undefined),
    set: vi.fn(async (): Promise<boolean> => true),
    profileUpload: signal<ProfileUpload | null>(null),
    uploadProfile: vi.fn(async (_file: File): Promise<boolean> => true),
  };
}

describe('SettingsView', () => {
  let fixture: ComponentFixture<SettingsView>;
  let host: HTMLElement;
  let store: ReturnType<typeof fakeIntegrations>;

  function render(view: View | null): void {
    store = fakeIntegrations(view);
    TestBed.configureTestingModule({
      providers: [
        { provide: IntegrationsStore, useValue: store },
        { provide: ProfileStore, useValue: { profile: signal(TEST_PROFILE) } },
      ],
    });
    fixture = TestBed.createComponent(SettingsView);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function input(label: string): HTMLInputElement {
    const found = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (found === null) throw new Error(`нет поля ${label}`);
    return found;
  }

  function type(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function example(): string {
    return host.querySelector('.sv__example')?.textContent?.trim() ?? '';
  }

  function groups(): string[] {
    return Array.from(host.querySelectorAll('.sv__group')).map(group => group.getAttribute('aria-label') ?? '');
  }

  function select(label: string): HTMLSelectElement {
    const found = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
    if (found === null) throw new Error(`нет списка ${label}`);
    return found;
  }

  function options(field: HTMLSelectElement): string[] {
    return Array.from(field.options).map(option => option.textContent?.trim() ?? '');
  }

  const MODELS: View['models'] = [
    { agent: 'claude', chosen: { effort: 'high' }, own: { model: 'sonnet', effort: 'medium' } },
    { agent: 'codex', chosen: {}, own: { model: 'gpt-6.1-sol' } },
  ];

  it('модели: что стоит у агента — в подписи «Как в …», выбранное в Worklog выбрано', () => {
    render({ ...VIEW, models: MODELS });
    expect(groups()).toContain('Модели');
    expect(options(select('Модель Claude Code'))).toEqual(['Как в Claude Code (sonnet)', 'opus', 'sonnet', 'haiku', 'fable']);
    expect(select('Модель Claude Code').value).toBe('');
    expect(options(select('Effort Claude Code'))).toEqual(['Как в Claude Code (medium)', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(select('Effort Claude Code').value).toBe('high');
    expect(input('Модель Codex').placeholder).toBe('Как в Codex (gpt-6.1-sol)');
    expect(options(select('Effort Codex'))[0]).toBe('Как в Codex');
  });

  it('модели: выбор сохраняется настройкой, тот же — ничего не шлёт, неверное имя Codex не уходит', async () => {
    render({ ...VIEW, models: MODELS });
    const model = select('Модель Claude Code');
    model.value = 'opus';
    model.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.set).toHaveBeenCalledExactlyOnceWith('claude-model', 'opus');

    store.set.mockClear();
    const effort = select('Effort Claude Code');
    effort.value = 'high';
    effort.dispatchEvent(new Event('change'));
    const codex = input('Модель Codex');
    codex.value = 'gpt 6';
    codex.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.set).not.toHaveBeenCalled();
    expect(codex.value).toBe('');

    codex.value = 'gpt-6.1-sol';
    codex.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.set).toHaveBeenCalledExactlyOnceWith('codex-model', 'gpt-6.1-sol');
  });

  it('показывает ветки и терминал с редактором', () => {
    render(VIEW);
    expect(groups()).toEqual(['Профиль компании', 'Ветки', 'Терминал и редактор']);
  });

  it('без ветки в профиле блока «Ветки» нет', () => {
    render({ ...VIEW, branch: null });
    expect(groups()).toEqual(['Профиль компании', 'Терминал и редактор']);
  });

  it('пример ветки меняется при наборе', () => {
    render(VIEW);
    expect(input('Шаблон ветки').placeholder).toBe('feature/{keys}');
    expect(example()).toBe('feature/APP-1234_WEB-1234');
    type(input('Шаблон ветки'), '{keys}');
    type(input('Разделитель'), '-');
    expect(example()).toBe('APP-1234-WEB-1234');
  });

  it('шаблон отправляется по change, некорректный — нет', () => {
    render(VIEW);
    const field = input('Шаблон ветки');
    type(field, '{keys}/x');
    field.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(store.set).not.toHaveBeenCalled();
    expect(field.classList).toContain('sv__input_invalid');
    type(field, '{keys}');
    field.dispatchEvent(new Event('change'));
    expect(store.set).toHaveBeenCalledWith('branch-template', '{keys}');
  });

  it('«Сбросить» очищает обе настройки', async () => {
    render({ ...VIEW, branch: { ...BRANCH, template: '{keys}' } });
    expect(input('Шаблон ветки').value).toBe('{keys}');
    expect(host.textContent).toContain('Из профиля: feature/{keys}, «_»');
    Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === 'Сбросить')?.click();
    await new Promise(resolve => setTimeout(resolve));
    expect(store.set).toHaveBeenCalledWith('branch-template', '');
    expect(store.set).toHaveBeenCalledWith('branch-separator', '');
  });

  it('отказ возвращает в поле сохранённое значение', async () => {
    render(VIEW);
    store.set.mockResolvedValueOnce(false);
    const field = input('Разделитель');
    type(field, '-');
    field.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();
    expect(field.value).toBe('');
  });

  it('терминал отправляется только при смене', () => {
    render(VIEW);
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Warp', 'Терминал']);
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

  it('отказ возвращает список терминалов к сохранённому', async () => {
    render(VIEW);
    store.set.mockResolvedValueOnce(false);
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    if (terminal !== null) terminal.value = 'warp';
    terminal?.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve));
    expect(terminal?.value).toBe('terminal');
  });

  it('редактор, которого больше нет, остаётся в списке', () => {
    render({ ...VIEW, editor: { value: 'cursor', installed: ['vscode'] } });
    const editor = host.querySelector<HTMLSelectElement>('select[aria-label="Редактор"]');
    expect(Array.from(editor?.options ?? []).map(option => option.textContent)).toEqual(['Cursor — не найден', 'VS Code', 'Нет']);
  });

  function profileSection(): string {
    return host.querySelector('[aria-label="Профиль компании"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  }

  function profileButton(): HTMLButtonElement {
    const found = host.querySelector<HTMLButtonElement>('[aria-label="Профиль компании"] button');
    if (found === null) throw new Error('нет кнопки профиля');
    return found;
  }

  function pick(file: File): HTMLInputElement {
    const field = input('Файл профиля');
    Object.defineProperty(field, 'files', { value: [file], configurable: true });
    field.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    return field;
  }

  it('профиль: не загружен, загружен, не читается', () => {
    render({ ...VIEW, profile: { state: 'none', detail: 'не загружен' } });
    expect(profileSection()).toContain('Не загружен');
    expect(profileButton().textContent?.trim()).toBe('Выбрать файл…');
    store.view.set(VIEW);
    fixture.detectChanges();
    expect(profileSection()).toContain('Загружен · Jira, проектов: 2');
    expect(profileButton().textContent?.trim()).toBe('Заменить…');
    store.view.set({ ...VIEW, profile: { state: 'on', detail: '' } });
    fixture.detectChanges();
    expect(profileSection()).not.toContain('·');
    store.view.set({ ...VIEW, profile: { state: 'error', detail: 'Профиль: не JSON' } });
    fixture.detectChanges();
    expect(profileSection()).toContain('Профиль: не JSON');
    expect(profileButton().textContent?.trim()).toBe('Выбрать файл…');
  });

  it('профиль: кнопка открывает выбор файла, итог загрузки виден в разделе', () => {
    render(VIEW);
    const open = vi.spyOn(input('Файл профиля'), 'click').mockImplementation(() => undefined);
    profileButton().click();
    expect(open).toHaveBeenCalledOnce();
    store.profileUpload.set({ added: 7, present: 3, skipped: [] });
    fixture.detectChanges();
    expect(profileSection()).toContain('Добавлено ссылок: 7, уже были: 3');
  });

  it('профиль: пока файл уходит, кнопка недоступна; после отказа тот же файл можно выбрать снова', async () => {
    render(VIEW);
    let answer = (_ok: boolean): void => undefined;
    store.uploadProfile.mockImplementationOnce(() => new Promise<boolean>(resolve => (answer = resolve)));
    const file = new File(['{'], 'profile.json');
    const field = input('Файл профиля');
    const cleared = vi.spyOn(field, 'value', 'set');
    pick(file);
    expect(store.uploadProfile).toHaveBeenCalledExactlyOnceWith(file);
    expect(profileButton().disabled).toBe(true);
    answer(false);
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();
    expect(profileButton().disabled).toBe(false);
    expect(cleared).toHaveBeenLastCalledWith('');
    pick(file);
    expect(store.uploadProfile).toHaveBeenCalledTimes(2);
  });
});

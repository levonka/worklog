import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationsView, IntegrationTask, Platform } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';
import { JiraConnect } from './jira-connect';

type Jira = NonNullable<IntegrationsView['jira']>;

const JIRA: Jira = { state: 'none', detail: 'не подключена', steps: { cert: 'todo', password: 'todo', token: 'todo' }, tokenPageUrl: 'https://jira.example.com/secure/ViewProfile.jspa' };

function fakeIntegrations() {
  return {
    running: signal<ReadonlySet<IntegrationTask>>(new Set()),
    failures: signal<ReadonlyMap<IntegrationTask, string>>(new Map()),
    reset: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
    start: vi.fn(async () => undefined),
    saveCert: vi.fn(async () => true),
    saveSecret: vi.fn(async () => true),
  };
}

function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve));
}

describe('JiraConnect', () => {
  let fixture: ComponentFixture<JiraConnect>;
  let host: HTMLElement;
  let store: ReturnType<typeof fakeIntegrations>;

  function render(jira: Jira, platform: Platform = 'mac'): void {
    store = fakeIntegrations();
    TestBed.configureTestingModule({ providers: [{ provide: IntegrationsStore, useValue: store }] });
    fixture = TestBed.createComponent(JiraConnect);
    fixture.componentRef.setInput('jira', jira);
    fixture.componentRef.setInput('platform', platform);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function button(text: string): HTMLButtonElement | undefined {
    return Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === text);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('Подключить unfolds the three steps; Включить Jira waits for all of them', () => {
    render(JIRA);
    expect(host.querySelector('.jc__steps')).toBeNull();
    button('Подключить')?.click();
    fixture.detectChanges();
    expect(host.querySelectorAll('.jc__step')).toHaveLength(3);
    expect(button('Включить Jira')?.disabled).toBe(true);
  });

  it('without a client certificate only the token is asked', () => {
    render({ ...JIRA, steps: { cert: 'skip', password: 'skip', token: 'todo' } });
    button('Подключить')?.click();
    fixture.detectChanges();
    expect(Array.from(host.querySelectorAll('.jc__step-name')).map(name => name.firstChild?.textContent?.trim())).toEqual(['Токен']);
    const link = host.querySelector<HTMLAnchorElement>('.jc__how a');
    expect([link?.href, link?.target, link?.rel]).toEqual(['https://jira.example.com/secure/ViewProfile.jspa', '_blank', 'noopener']);
  });

  it('a step done already opens the steps at once, and every step done lets Jira on', () => {
    render({ ...JIRA, steps: { cert: 'skip', password: 'skip', token: 'done' } });
    expect(host.querySelector('.jc__steps')).not.toBeNull();
    expect(button('Включить Jira')?.disabled).toBe(false);
    button('Включить Jira')?.click();
    expect(store.set).toHaveBeenCalledWith('jira', 'on');
  });

  it('сохранённый шаг назван по хранилищу секретов системы', () => {
    render({ ...JIRA, steps: { cert: 'skip', password: 'skip', token: 'done' } });
    expect(host.querySelector('.jc__done')?.textContent).toBe('✓ В связке ключей');
    TestBed.resetTestingModule();
    render({ ...JIRA, steps: { cert: 'skip', password: 'skip', token: 'done' } }, 'win');
    expect(host.querySelector('.jc__done')?.textContent).toBe('✓ В Диспетчере учётных данных Windows');
  });

  it('Enter saves the token and empties the field only once it is saved', async () => {
    render({ ...JIRA, steps: { cert: 'done', password: 'done', token: 'todo' } });
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Токен Jira"]');
    store.saveSecret.mockResolvedValueOnce(false);
    if (field !== null) field.value = 'tok-123';
    field?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(store.saveSecret).toHaveBeenCalledWith('token', 'tok-123');
    expect(field?.value).toBe('tok-123');
    field?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(field?.value).toBe('');
  });

  it('secret fields are no password fields for Chrome to offer saving, and a typed one holds a reload back', () => {
    render({ ...JIRA, steps: { cert: 'done', password: 'todo', token: 'todo' } });
    for (const label of ['Пароль сертификата', 'Токен Jira']) {
      const field = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      expect([field?.type, field?.autocomplete, field?.getAttribute('spellcheck'), field?.classList.contains('jc__secret')]).toEqual(['text', 'off', 'false', true]);
      expect(field?.closest('[data-autosave]')).toBeNull();
    }
  });

  it('an old-format certificate is repacked by the agent', () => {
    render({ ...JIRA, steps: { cert: 'legacy', password: 'done', token: 'done' } });
    expect(host.textContent).toContain('Старый формат');
    button('Перепаковать через агента')?.click();
    expect(store.start).toHaveBeenCalledWith('jira-repack');
  });

  function failed(task: IntegrationTask, reason: string): void {
    store.failures.set(new Map([[task, reason]]));
    fixture.detectChanges();
  }

  function working(task: IntegrationTask): void {
    store.running.set(new Set([task]));
    fixture.detectChanges();
  }

  it('неудачная перепаковка видна рядом с кнопкой повтора', () => {
    render({ ...JIRA, steps: { cert: 'legacy', password: 'done', token: 'done' } });
    failed('jira-repack', 'нет OpenSSL 3');
    expect(host.textContent).toContain('Не получилось: нет OpenSSL 3');
    expect(button('Перепаковать через агента')).toBeDefined();
  });

  it('пока перепаковка идёт, причины нет, а «Сбросить» сбрасывает запуск', () => {
    render({ ...JIRA, steps: { cert: 'legacy', password: 'done', token: 'done' } });
    failed('jira-repack', 'нет OpenSSL 3');
    working('jira-repack');
    expect(host.textContent).toContain('Агент работает в терминале…');
    expect(host.textContent).not.toContain('Не получилось');
    button('Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['jira-repack', 'jira-fix', 'jira-connect']);
  });

  it('сертификат уже в порядке - старой причины нет', () => {
    render({ ...JIRA, steps: { cert: 'done', password: 'done', token: 'done' } });
    failed('jira-repack', 'нет OpenSSL 3');
    expect(host.textContent).not.toContain('Не получилось');
  });

  it('неудачная починка видна у «Починить через агента», идущую можно сбросить', () => {
    render({ ...JIRA, state: 'error', detail: 'сеть недоступна', steps: { cert: 'done', password: 'done', token: 'done' } });
    failed('jira-fix', 'VPN выключен');
    expect(host.textContent).toContain('Не получилось: VPN выключен');
    expect(button('Починить через агента')).toBeDefined();
    working('jira-fix');
    button('Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['jira-repack', 'jira-fix', 'jira-connect']);
  });

  it('Jira можно подключить через агента, пока она не подключена и не в ошибке', () => {
    render(JIRA);
    button('Через агента')?.click();
    expect(store.start).toHaveBeenCalledWith('jira-connect');
    TestBed.resetTestingModule();
    render({ ...JIRA, state: 'off', detail: 'отключена' });
    expect(button('Через агента')).toBeDefined();
    TestBed.resetTestingModule();
    render({ ...JIRA, state: 'on', detail: 'отвечает' });
    expect(button('Через агента')).toBeUndefined();
    TestBed.resetTestingModule();
    render({ ...JIRA, state: 'error', detail: 'сеть недоступна', steps: { cert: 'done', password: 'done', token: 'done' } });
    expect(button('Через агента')).toBeUndefined();
    expect(button('Починить через агента')).toBeDefined();
  });

  it('пока агент подключает Jira, шаги открыты: пароль и токен можно ввести', () => {
    render(JIRA);
    expect(host.querySelector('.jc__steps')).toBeNull();
    button('Через агента')?.click();
    working('jira-connect');
    expect(host.querySelector('.jc__steps')).not.toBeNull();
    expect(host.querySelector('[aria-label="Токен Jira"]')).not.toBeNull();
  });

  it('Jira в ошибке после подключения через агента показывает его причину', () => {
    render({ ...JIRA, state: 'error', detail: 'сеть недоступна', steps: { cert: 'done', password: 'done', token: 'done' } });
    failed('jira-connect', 'VPN выключен');
    expect(host.textContent).toContain('Не получилось: VPN выключен');
  });

  it('пока работает любой агент Jira - одна строка и сброс всех задач Jira', () => {
    render({ ...JIRA, steps: { cert: 'legacy', password: 'done', token: 'done' } });
    working('jira-repack');
    expect(button('Перепаковать через агента')).toBeUndefined();
    expect(button('Через агента')).toBeUndefined();
    expect(host.textContent?.split('Агент работает в терминале…').length).toBe(2);
    button('Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['jira-repack', 'jira-fix', 'jira-connect']);
  });

  it('a broken Jira shows the reason, the steps and the agent to fix it', () => {
    render({ ...JIRA, state: 'error', detail: 'Jira: токен не подходит', fix: 'создай новый токен', steps: { cert: 'done', password: 'done', token: 'done' } });
    expect(host.textContent).toContain('Jira: токен не подходит');
    expect(host.querySelector('.jc__steps')).not.toBeNull();
    button('Починить через агента')?.click();
    expect(store.start).toHaveBeenCalledWith('jira-fix');
  });

  it('a connected Jira can be switched off and its token replaced', () => {
    render({ ...JIRA, state: 'on', detail: 'отвечает, пользователь jdoe', steps: { cert: 'done', password: 'done', token: 'done' } });
    expect(host.textContent).toContain('отвечает, пользователь jdoe');
    button('Заменить токен')?.click();
    fixture.detectChanges();
    expect(host.querySelector('input[aria-label="Токен Jira"]')).not.toBeNull();
    button('Отключить')?.click();
    expect(store.set).toHaveBeenCalledWith('jira', 'off');
  });
});

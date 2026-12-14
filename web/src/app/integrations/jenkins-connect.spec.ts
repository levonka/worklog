import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { JenkinsLine, Platform } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';
import { JenkinsConnect } from './jenkins-connect';

const OFF: JenkinsLine = { host: 'ci.example.com', user: null, tokenPageUrl: 'https://ci.example.com/me/security/', state: 'none', detail: 'нет токена' };
const ON: JenkinsLine = { host: 'ci-us.example.com', user: 'dev', tokenPageUrl: 'https://ci-us.example.com/me/security/', state: 'on', detail: 'вход как dev' };

describe('JenkinsConnect', () => {
  let fixture: ComponentFixture<JenkinsConnect>;
  let host: HTMLElement;
  let saveJenkins: ReturnType<typeof vi.fn>;

  function render(lines: JenkinsLine[], saved = true, platform: Platform = 'mac'): void {
    saveJenkins = vi.fn(async () => saved);
    TestBed.configureTestingModule({ providers: [{ provide: IntegrationsStore, useValue: { saveJenkins } }] });
    fixture = TestBed.createComponent(JenkinsConnect);
    fixture.componentRef.setInput('jenkins', lines);
    fixture.componentRef.setInput('platform', platform);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function field(label: string): HTMLInputElement | null {
    const found = host.querySelector(`[aria-label="${label}"]`);
    return found instanceof HTMLInputElement ? found : null;
  }

  function button(text: string): HTMLButtonElement | undefined {
    return [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text));
  }

  function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
  }

  afterEach(() => TestBed.resetTestingModule());

  it('хост без токена: форма с логином другого хоста и ссылкой на выпуск токена', async () => {
    render([OFF, ON]);
    expect(host.querySelector('.jkc__dot')?.textContent).toContain('Не подключено');
    expect(field('Логин ci.example.com')?.value).toBe('dev');
    expect(field('Токен ci-us.example.com')).toBeNull();
    expect(host.querySelector('a.jkc__link')?.getAttribute('href')).toBe('https://ci.example.com/me/security/');

    const token = field('Токен ci.example.com');
    if (token === null) throw new Error('нет поля токена');
    token.value = ' abc ';
    button('Сохранить')?.click();
    await settle();
    fixture.detectChanges();
    expect(saveJenkins).toHaveBeenCalledWith('ci.example.com', 'dev', 'abc');
    expect(token.value).toBe('');
  });

  it('подключённый хост меняет токен по кнопке; отказ оставляет токен в поле', async () => {
    render([ON], false);
    expect(host.querySelector('.jkc__dot')?.textContent).toContain('Подключено');
    button('Сменить токен')?.click();
    fixture.detectChanges();
    const token = field('Токен ci-us.example.com');
    if (token === null) throw new Error('нет поля токена');
    token.value = 'abc';
    button('Сохранить')?.click();
    await settle();
    fixture.detectChanges();
    expect(token.value).toBe('abc');
  });

  it('токен уходит в хранилище секретов своей системы', () => {
    render([OFF]);
    expect(host.textContent).toContain('Он уходит только в связку ключей и только на свой Jenkins');
    TestBed.resetTestingModule();
    render([OFF], true, 'win');
    expect(host.textContent).toContain('Он уходит только в Диспетчер учётных данных Windows и только на свой Jenkins');
  });

  it('ошибка одного хоста — ошибка всей строки', () => {
    render([ON, { ...OFF, user: 'dev', state: 'error', detail: 'ci.example.com не принял токен' }]);
    expect(host.querySelector('.jkc__dot')?.textContent).toContain('Ошибка');
    expect(host.textContent).toContain('ci.example.com не принял токен');
  });
});

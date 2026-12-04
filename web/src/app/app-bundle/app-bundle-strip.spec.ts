import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { AppBundleState } from '@worklog/model';
import { AppBundleStrip } from './app-bundle-strip';

const GET = { method: 'GET', url: '/api/app' };
const OPEN = { method: 'POST', url: '/api/app/open' };

describe('AppBundleStrip', () => {
  let fixture: ComponentFixture<AppBundleStrip>;
  let http: HttpTestingController;
  let host: HTMLElement;

  function create(): void {
    TestBed.configureTestingModule({ imports: [AppBundleStrip], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AppBundleStrip);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function load(state: AppBundleState): Promise<void> {
    create();
    http.expectOne(GET).flush({ state });
    await settle();
  }

  const text = (): string => host.querySelector('.abs__text')?.textContent?.trim() ?? '';
  const button = (): HTMLButtonElement | null => host.querySelector('.abs__btn');

  it('в приложении не показывается и не спрашивает сервер', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 AppleWebKit/605.1.15 WorklogApp');
    create();
    await settle();
    http.expectNone(GET);
    expect(host.querySelector('.abs')).toBeNull();
  });

  it('собранное приложение — «Перейти в приложение»', async () => {
    await load('ours');
    expect(text()).toBe('Worklog теперь отдельное приложение');
    expect(button()?.textContent?.trim()).toBe('Перейти в приложение');
  });

  it('без приложения — «Установить и перейти», пока ставится — «Устанавливаю…», потом подсказка закрыть окно', async () => {
    vi.spyOn(window, 'close').mockImplementation(() => undefined);
    await load('missing');
    expect(button()?.textContent?.trim()).toBe('Установить и перейти');

    button()?.click();
    fixture.detectChanges();
    expect(button()?.textContent?.trim()).toBe('Устанавливаю…');
    expect(button()?.disabled).toBe(true);

    http.expectOne(OPEN).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(text()).toBe('Worklog открыт в приложении — это окно можно закрыть');
    expect(button()).toBeNull();
  });

  it('после открытия приложения окно Chrome закрывается само', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    await load('ours');
    button()?.click();
    http.expectOne(OPEN).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(close).toHaveBeenCalledOnce();
  });

  it('сбой открытия окно не закрывает', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    await load('ours');
    button()?.click();
    http.expectOne(OPEN).flush({ error: 'Не открылась программа Worklog' }, { status: 500, statusText: 'Server Error' });
    await settle();
    expect(close).not.toHaveBeenCalled();
  });

  it('сбой установки — текст сервера в строке, кнопка снова доступна', async () => {
    await load('missing');
    button()?.click();
    http.expectOne(OPEN).flush({ error: 'error: сборка упала' }, { status: 500, statusText: 'Server Error' });
    await settle();
    expect(text()).toBe('error: сборка упала');
    expect(button()?.disabled).toBe(false);
  });

  it('без swiftc — подсказка без кнопки', async () => {
    await load('no-swiftc');
    expect(text()).toBe('Для приложения нужны инструменты разработчика: xcode-select --install');
    expect(button()).toBeNull();
  });

  it('приложение другой папки — строки нет', async () => {
    await load('other');
    expect(host.querySelector('.abs')).toBeNull();
  });
});

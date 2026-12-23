import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { EMPTY_STATE } from '@worklog/model';
import { App } from './app';
import { IntegrationsStore } from './integrations/integrations-store';
import { LiveUpdates } from './core/live-updates';
import { TabsStore } from './core/tabs-store';
import { WorklogStore } from './core/worklog-store';
import { Tour } from './onboarding/tour';
import { UpdateStore } from './update/update-store';
import { RELEASES } from '@worklog/whats-new';

const STATE_REQUEST = { method: 'GET', url: '/api/state' };
const UPDATE_REQUEST = { method: 'GET', url: '/api/update' };

function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve));
}

describe('App', () => {
  const start = vi.fn();
  const connected = signal(true);
  let fixture: ComponentFixture<App>;
  let http: HttpTestingController;

  beforeEach(async () => {
    start.mockReset();
    connected.set(true);
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: LiveUpdates, useValue: { start, connected } }],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    http.expectOne({ method: 'GET', url: '/api/profile' }).flush({ profile: null });
    http.expectOne(UPDATE_REQUEST).flush({ check: 'none', version: null, run: null });
    http.expectOne({ method: 'GET', url: '/api/app' }).flush({ state: 'other' });
    http.expectOne({ method: 'GET', url: '/api/migration' }).flush({ mode: 'clone', clone: null, remind: false });
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  function strip(): HTMLElement | null {
    return fixture.nativeElement.querySelector('.rt__problem');
  }

  function closeButton(): HTMLButtonElement | null {
    return fixture.nativeElement.querySelector('.rt__problem-close');
  }

  it('loads the state and starts live updates on start', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    await fixture.whenStable();

    expect(start).toHaveBeenCalledOnce();
    expect(strip()).toBeNull();
  });

  it('puts the draggable edge beside the sidebar and takes both away together', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('wl-sidebar + wl-sidebar-edge')).not.toBeNull();

    TestBed.inject(TabsStore).toggleSidebar();
    await fixture.whenStable();
    expect(host.querySelector('wl-sidebar')).toBeNull();
    expect(host.querySelector('wl-sidebar-edge')).toBeNull();
  });

  it('верхняя полоса на месте при скрытой панели и в режиме значков', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    const host: HTMLElement = fixture.nativeElement;
    const tabs = TestBed.inject(TabsStore);
    const labels = (): (string | null)[] => ['Интеграции', 'Справка', 'Настройки'].filter(label => host.querySelector(`wl-top-bar button[aria-label="${label}"]`) !== null);
    tabs.setSidebarWidth(40);
    await fixture.whenStable();
    expect(labels()).toEqual(['Интеграции', 'Справка', 'Настройки']);
    tabs.toggleSidebar();
    await fixture.whenStable();
    expect(labels()).toEqual(['Интеграции', 'Справка', 'Настройки']);
  });

  it('keeps the first steps out of the tour and leaves room in the corner while shown', async () => {
    const left = { ...EMPTY_STATE, directions: [], onboarding: { tourClosedAt: '2026-11-13T09:00:00.000Z' } };
    http.expectOne(STATE_REQUEST).flush(left);
    await settle();
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.rt__main .fs__pill')).not.toBeNull();
    expect(host.querySelector('.rt__main')?.classList.contains('rt__main_corner')).toBe(true);

    const tour = TestBed.inject(Tour);
    tour.show('welcome');
    await fixture.whenStable();
    expect(host.querySelector('.fs__pill')).toBeNull();
    expect(host.querySelector('.rt__main')?.classList.contains('rt__main_corner')).toBe(false);
    tour.close();
    await fixture.whenStable();
    expect(host.querySelector('.fs__pill')).not.toBeNull();

    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne(STATE_REQUEST).flush({ ...left, onboarding: { ...left.onboarding, stepsDoneAt: '2026-11-13T09:00:00.000Z' } });
    await loading;
    await fixture.whenStable();
    expect(host.querySelector('.fs__pill')).toBeNull();
    expect(host.querySelector('.rt__main')?.classList.contains('rt__main_corner')).toBe(false);
  });

  it('the strip shows why the state could not be loaded', async () => {
    http.expectOne(STATE_REQUEST).flush({ error: 'Повреждён файл данных: /d/todos.json' }, { status: 500, statusText: 'Internal Server Error' });
    await settle();
    await fixture.whenStable();

    expect(strip()?.getAttribute('role')).toBe('alert');
    expect(strip()?.textContent?.trim()).toBe('Повреждён файл данных: /d/todos.json');
    expect(closeButton()).toBeNull();
  });

  it('the strip says there is no connection while the live stream is down', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    connected.set(false);
    await fixture.whenStable();

    expect(strip()?.textContent?.trim()).toBe('Нет связи с сервером Worklog');
    expect(closeButton()).toBeNull();

    connected.set(true);
    await fixture.whenStable();
    expect(strip()).toBeNull();
  });

  it('while the server restarts for a new setting the strip says so, not that the connection is lost', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    const integrations = TestBed.inject(IntegrationsStore);
    const setting = integrations.set('editor', 'none');
    http.expectOne({ method: 'PUT', url: '/api/integrations/editor' }).flush({ restarting: true }, { status: 202, statusText: 'Accepted' });
    await setting;
    connected.set(false);
    await fixture.whenStable();
    expect(strip()?.textContent?.trim()).toBe('Worklog перезапускается с новыми настройками…');
    expect(strip()?.classList.contains('rt__problem_quiet')).toBe(true);
  });

  it('only a failed change gets ✕, and a lost connection takes precedence over it', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    const deleting = TestBed.inject(WorklogStore).deleteTodo('t1');
    const failed = expect(deleting).rejects.toMatchObject({ status: 404 });
    http.expectOne({ method: 'DELETE', url: '/api/todos/t1' }).flush({ error: 'Дело не найдено: t1' }, { status: 404, statusText: 'Not Found' });
    await settle();
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    await failed;
    await fixture.whenStable();

    expect(strip()?.textContent).toContain('Дело не найдено: t1');
    expect(closeButton()).not.toBeNull();

    connected.set(false);
    await fixture.whenStable();
    expect(strip()?.textContent?.trim()).toBe('Нет связи с сервером Worklog');
    expect(closeButton()).toBeNull();

    connected.set(true);
    await fixture.whenStable();
    closeButton()?.click();
    await fixture.whenStable();
    expect(strip()).toBeNull();
  });

  it('a failed update shows in the strip, and its ✕ clears the run', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    const loading = TestBed.inject(UpdateStore).load();
    http.expectOne(UPDATE_REQUEST).flush({ check: 'available', version: 'aaa111', run: { phase: 'failed', startedAt: '2026-11-13T09:00:00.000Z', error: 'новая версия не запустилась' } });
    await loading;
    await fixture.whenStable();

    expect(strip()?.querySelector('.rt__problem-text')?.textContent).toBe('Не удалось обновить Worklog: новая версия не запустилась. Осталась прежняя версия, данные не тронуты.');

    closeButton()?.click();
    http.expectOne({ method: 'DELETE', url: '/api/update/run' }).flush(null, { status: 204, statusText: 'No Content' });
    await fixture.whenStable();
    expect(strip()).toBeNull();
  });

  it('⌘W anywhere in the window closes the focused tab instead of the window', async () => {
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    await fixture.whenStable();
    const close = new KeyboardEvent('keydown', { code: 'KeyW', metaKey: true, bubbles: true, cancelable: true });

    document.body.dispatchEvent(close);

    expect(close.defaultPrevented).toBe(true);
    expect(TestBed.inject(TabsStore).layout().tabs).toEqual(['todos']);
  });

  it('окно закрывается ради новой программы — в нём уже ничего не набрать, и видно почему', async () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 AppleWebKit/605.1.15 WorklogApp');
    try {
      http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
      http.match({ method: 'PATCH', url: '/api/onboarding' });
      const loading = TestBed.inject(UpdateStore).load();
      http.expectOne(UPDATE_REQUEST).flush({ check: 'shell', version: 'aaa111', run: { phase: 'running', startedAt: new Date().toISOString(), shell: true }, page: null });
      await loading;
      await fixture.whenStable();
      expect(strip()?.textContent).toContain('Ставлю новую программу');
      for (const part of ['wl-sidebar', 'wl-top-bar', '.rt__main']) expect(fixture.nativeElement.querySelector(part)?.hasAttribute('inert')).toBe(true);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true }));
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('wl-palette')).toBeNull();
    } finally {
      agent.mockRestore();
    }
  });

  it('starts the tour once the state has loaded', async () => {
    http.expectOne(STATE_REQUEST).flush({ ...EMPTY_STATE, directions: [] });
    await new Promise(resolve => setTimeout(resolve));
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.tu__title')?.textContent).toBe('Это Worklog');
    // the dim lies over the top bar: the mac window is still dragged by it
    expect(fixture.nativeElement.querySelector('.tu__layer[data-window-drag] .tu__dim[data-window-drag]')).not.toBeNull();
    // a new install learns from the tour: «Что нового» marks its releases seen without a window
    const seen = http.expectOne({ method: 'PATCH', url: '/api/onboarding' });
    expect(seen.request.body).toStrictEqual({ whatsNewSeen: RELEASES[0].id });
    seen.flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.match(STATE_REQUEST).forEach(request => request.flush({ ...EMPTY_STATE, directions: [], onboarding: { whatsNewSeen: RELEASES[0].id } }));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('wl-whats-new')).toBeNull();
    // keyboard focus stays in the bubble: the window under the dim takes no Tab or Space
    expect(fixture.nativeElement.querySelector('wl-sidebar')?.hasAttribute('inert')).toBe(true);
    expect(fixture.nativeElement.querySelector('wl-top-bar')?.hasAttribute('inert')).toBe(true);
    expect(fixture.nativeElement.querySelector('.rt__main')?.hasAttribute('inert')).toBe(true);
  });

  it('does not start the tour after it was closed', async () => {
    http.expectOne(STATE_REQUEST).flush({ ...EMPTY_STATE, onboarding: { tourClosedAt: '2026-11-13T09:00:00.000Z' } });
    await new Promise(resolve => setTimeout(resolve));
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.tu__bubble')).toBeNull();
    // someone who closed the tour before is shown what is new, and the window under it takes no keys
    expect(fixture.nativeElement.querySelector('wl-whats-new .wn__heading')?.textContent).toBe('Что нового');
    expect(fixture.nativeElement.querySelector('.wn__backdrop[data-window-drag]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('wl-sidebar')?.hasAttribute('inert')).toBe(true);
    expect(fixture.nativeElement.querySelector('wl-top-bar')?.hasAttribute('inert')).toBe(true);
    expect(fixture.nativeElement.querySelector('.rt__main')?.hasAttribute('inert')).toBe(true);
  });

  it('own work without a closed tour: the tour goes first, «Что нового» after its end', async () => {
    const own = { id: 'd1', title: 'Своё', status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: '2026-11-13T09:00:00.000Z', updatedAt: '2026-11-13T09:00:00.000Z' };
    http.expectOne(STATE_REQUEST).flush({ ...EMPTY_STATE, directions: [own] });
    await new Promise(resolve => setTimeout(resolve));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.tu__title')?.textContent).toBe('Это Worklog');
    expect(fixture.nativeElement.querySelector('wl-whats-new')).toBeNull();

    TestBed.inject(Tour).close();
    http.expectOne({ method: 'PATCH', url: '/api/onboarding' }).flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.match(STATE_REQUEST).forEach(request => request.flush({ ...EMPTY_STATE, directions: [own], onboarding: { tourClosedAt: '2026-11-30T09:00:00.000Z' } }));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('wl-whats-new .wn__heading')?.textContent).toBe('Что нового');
  });
});

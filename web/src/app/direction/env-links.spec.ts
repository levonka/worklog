import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { BuildCell, Ticket } from '@worklog/model';
import { envUrl, standsCopyText, storybookLinks, ticketFromKey } from '@worklog/model';
import { TEST_PROFILE } from '@worklog/test-profile';
import { ProfileStore } from '../core/profile-store';
import { BUILDS_IDLE_MS, BUILDS_RUNNING_MS, EnvLinks } from './env-links';

const B = 'feature/APP-7301_WEB-4410';

function ticket(key: string, segments?: string[]): Ticket {
  const base = ticketFromKey(key, TEST_PROFILE);
  return segments === undefined ? base : { ...base, jira: { status: 'Open', segments, at: '2026-11-06T09:00:00.000Z' } };
}

function url(platform: string, row: 'stand' | 'build', segment: string): string | null {
  return envUrl(platform, row, segment, B, TEST_PROFILE);
}

describe('EnvLinks', () => {
  let fixture: ComponentFixture<EnvLinks>;
  let host: HTMLElement;
  let writeText: ReturnType<typeof vi.fn>;

  async function setup(tickets: Ticket[]): Promise<void> {
    const http = TestBed.inject(HttpTestingController);
    const profile = TestBed.inject(ProfileStore).load();
    http.expectOne({ method: 'GET', url: '/api/profile' }).flush({ profile: TEST_PROFILE });
    await profile;
    fixture = TestBed.createComponent(EnvLinks);
    fixture.componentRef.setInput('tickets', tickets);
    fixture.componentRef.setInput('branch', B);
    host = fixture.nativeElement;
    await fixture.whenStable();
  }

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function columns(): string[] {
    return Array.from(host.querySelectorAll('.el__col')).map(text);
  }

  function cells(): HTMLAnchorElement[] {
    return Array.from(host.querySelectorAll('a.el__cell')).filter(cell => cell instanceof HTMLAnchorElement);
  }

  function button(label: string): HTMLButtonElement {
    const found = Array.from(host.querySelectorAll('button')).find(candidate => text(candidate) === label);
    if (!(found instanceof HTMLButtonElement)) throw new Error(`button "${label}" not found`);
    return found;
  }

  function headingCopy(): HTMLButtonElement {
    const found = host.querySelector('.el__heading-copy');
    if (!(found instanceof HTMLButtonElement)) throw new Error('⧉ у заголовка не найдена');
    return found;
  }

  async function click(target: HTMLElement): Promise<void> {
    target.click();
    await vi.advanceTimersByTimeAsync(0);
    await fixture.whenStable();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    TestBed.configureTestingModule({ imports: [EnvLinks], providers: [provideHttpClient(), provideHttpClientTesting()] });
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('shows only Segment columns', async () => {
    await setup([ticket('APP-7301', ['EU']), ticket('WEB-4410', ['EU'])]);

    expect(columns()).toEqual(['EU']);
    expect(cells().map(cell => cell.getAttribute('href'))).toEqual([url('App', 'stand', 'EU'), url('App', 'build', 'EU'), url('Web', 'stand', 'EU')]);
    for (const cell of cells()) {
      expect(cell.title).toBe(cell.getAttribute('href'));
      expect(cell.target).toBe('_blank');
      expect(cell.rel).toBe('noopener');
    }
    expect(button('＋ US')).toBeTruthy();
  });

  it('expands to every profile segment and collapses back', async () => {
    await setup([ticket('APP-7301', ['EU']), ticket('WEB-4410', ['EU'])]);

    await click(button('＋ US'));
    expect(columns()).toEqual(['EU', 'US']);
    expect(cells().length).toBe(6);
    const off = cells().filter(cell => cell.classList.contains('el__cell_off'));
    expect(off.length).toBe(3);
    expect(off.every(cell => cell.classList.contains('el__cell'))).toBe(true);

    await click(button('− свернуть'));
    expect(cells().length).toBe(3);
  });

  it('an empty cell where the group has no such segment', async () => {
    await setup([ticket('APP-7301', ['EU', 'US']), ticket('WEB-4410', ['EU'])]);

    expect(columns()).toEqual(['EU', 'US']);
    expect(cells().map(cell => cell.getAttribute('href'))).toEqual([
      url('App', 'stand', 'EU'),
      url('App', 'stand', 'US'),
      url('App', 'build', 'EU'),
      url('App', 'build', 'US'),
      url('Web', 'stand', 'EU'),
    ]);
  });

  it('a segment outside the profile only means nothing visible', async () => {
    await setup([ticket('APP-9251', ['ZZ'])]);

    expect(columns()).toEqual([]);
    expect(cells()).toEqual([]);
    expect(Array.from(host.querySelectorAll('.el__group')).map(text)).toEqual(['App ⧉']);
    expect(button('＋ EU, US')).toBeTruthy();
  });

  it('no statuses yet means every profile segment', async () => {
    await setup([ticket('APP-7301'), ticket('WEB-4410')]);

    expect(columns()).toEqual(['EU', 'US']);
    expect(cells().length).toBe(6);
    expect(host.querySelector('.el__heading-copy')?.getAttribute('title')).toBe('Скопировать стенды App + Web видимых сегментов');
    expect(host.querySelector('.el__more')).toBeNull();
  });

  it('only platforms with tickets', async () => {
    await setup([ticket('APP-7301', ['EU']), ticket('SHOP-5233')]);

    expect(Array.from(host.querySelectorAll('.el__group')).map(text)).toEqual(['App ⧉']);
    expect(cells().length).toBe(2);
  });

  it('a platform without build templates has no build row', async () => {
    await setup([ticket('WEB-4410', ['EU'])]);

    expect(Array.from(host.querySelectorAll('.el__row')).map(text)).toEqual(['Стенд']);
  });

  it('заголовок платформы копирует только её стенды видимых сегментов, без сборок', async () => {
    await setup([ticket('APP-7301', ['EU']), ticket('WEB-4410', ['EU'])]);
    const header = button('App ⧉');
    expect(text(header)).not.toContain('скопировать');

    await click(header);
    expect(writeText).toHaveBeenCalledWith(standsCopyText([{ platform: 'App', segments: ['EU'] }], B, TEST_PROFILE));
    expect(writeText.mock.lastCall?.[0]).not.toContain('Сборки');
    expect(text(host.querySelector('.el__copied'))).toBe('Скопировано: стенды App, 1 ссылка');

    await click(button('＋ US'));
    await click(button('App ⧉'));
    expect(writeText).toHaveBeenLastCalledWith(standsCopyText([{ platform: 'App', segments: ['EU', 'US'] }], B, TEST_PROFILE));
    expect(text(host.querySelector('.el__copied'))).toBe('Скопировано: стенды App, 2 ссылки');

    await vi.advanceTimersByTimeAsync(2000);
    await fixture.whenStable();
    expect(host.querySelector('.el__copied')).toBeNull();
  });

  it('⧉ у заголовка копирует только стенды видимых сегментов обеих платформ', async () => {
    await setup([ticket('APP-7301', ['EU']), ticket('WEB-4410', ['EU'])]);

    await click(headingCopy());
    expect(writeText).toHaveBeenLastCalledWith(
      standsCopyText(
        [
          { platform: 'App', segments: ['EU'] },
          { platform: 'Web', segments: ['EU'] },
        ],
        B,
        TEST_PROFILE,
      ),
    );
    expect(text(host.querySelector('.el__copied'))).toBe('Скопировано: стенды, 2 ссылки');

    await click(button('＋ US'));
    await click(headingCopy());
    expect(writeText).toHaveBeenLastCalledWith(
      standsCopyText(
        [
          { platform: 'App', segments: ['EU', 'US'] },
          { platform: 'Web', segments: ['EU', 'US'] },
        ],
        B,
        TEST_PROFILE,
      ),
    );
    expect(text(host.querySelector('.el__copied'))).toBe('Скопировано: стенды, 4 ссылки');
  });

  describe('сборки', () => {
    let http: HttpTestingController;

    function build(segment: string, state: BuildCell['state'], extra: Partial<BuildCell> = {}): BuildCell {
      return { platform: 'App', segment, state, ...extra };
    }

    async function flushBuilds(cells: BuildCell[]): Promise<void> {
      const request = http.expectOne(req => req.method === 'GET' && req.url === '/api/builds');
      expect(request.request.params.get('branch')).toBe(B);
      expect(request.request.params.getAll('platform')).toEqual(['App']);
      request.flush({ cells });
      await vi.advanceTimersByTimeAsync(0);
      await fixture.whenStable();
    }

    function runs(): HTMLButtonElement[] {
      return Array.from(host.querySelectorAll('button.el__run')).filter(item => item instanceof HTMLButtonElement);
    }

    function dots(): string[] {
      return Array.from(host.querySelectorAll('.el__dot')).map(dot => Array.from(dot.classList).filter(name => name !== 'el__dot').sort().join(' '));
    }

    beforeEach(() => {
      http = TestBed.inject(HttpTestingController);
    });

    it('статус последней сборки в ячейке и ссылка на неё', async () => {
      await setup([ticket('APP-7301', ['EU', 'US'])]);
      await flushBuilds([build('EU', 'success', { number: 7, url: 'https://ci.example.com/7/' }), build('US', 'building', { number: 3 })]);

      expect(dots()).toEqual(['el__dot_success', 'el__dot_building el__dot_running']);
      const eu = cells().find(cell => cell.getAttribute('href') === 'https://ci.example.com/7/');
      expect(eu?.title).toBe('Сборка #7: собрана');
      expect(runs().map(item => item.getAttribute('aria-label'))).toEqual(['Запустить сборку App EU']);
    });

    it('без Jenkins — ни точек, ни кнопок, и больше не спрашивает', async () => {
      await setup([ticket('APP-7301', ['EU'])]);
      await flushBuilds([build('EU', 'off'), build('US', 'off')]);

      expect(runs()).toEqual([]);
      expect(host.querySelector('.el__grid_builds')).toBeNull();
      expect(Array.from(host.querySelectorAll('button')).some(item => text(item) === '▶ Собрать все')).toBe(false);
      await vi.advanceTimersByTimeAsync(BUILDS_IDLE_MS * 2);
      http.expectNone('/api/builds');
    });

    it('▶ запускает одну сборку и показывает итог', async () => {
      await setup([ticket('APP-7301', ['EU', 'US'])]);
      await flushBuilds([build('EU', 'failure'), build('US', 'success')]);

      await click(runs()[0]);
      const post = http.expectOne({ method: 'POST', url: '/api/builds' });
      expect(post.request.body).toEqual({ branch: B, cells: [build('EU', 'failure')] });
      post.flush({ cells: [build('EU', 'queued')] });
      await vi.advanceTimersByTimeAsync(0);
      await fixture.whenStable();

      expect(text(host.querySelector('.el__copied'))).toBe('Запущено: 1 сборка');
      expect(dots()[0]).toBe('el__dot_queued el__dot_running');
      expect(runs().map(item => item.getAttribute('aria-label'))).toEqual(['Запустить сборку App US']);

      await vi.advanceTimersByTimeAsync(BUILDS_RUNNING_MS);
      await flushBuilds([build('EU', 'building'), build('US', 'success')]);
    });

    it('«Собрать все» запускает видимые сегменты, кроме идущих и стоящих в очереди', async () => {
      await setup([ticket('APP-7301', ['EU', 'US'])]);
      await flushBuilds([build('EU', 'success'), build('US', 'building')]);

      await click(button('▶ Собрать все'));
      expect(http.expectOne({ method: 'POST', url: '/api/builds' }).request.body).toEqual({ branch: B, cells: [{ platform: 'App', segment: 'EU' }] });
    });

    it('пока все сборки идут, «Собрать все» нет', async () => {
      await setup([ticket('APP-7301', ['EU'])]);
      await flushBuilds([build('EU', 'building'), build('US', 'queued')]);

      expect(runs()).toEqual([]);
      expect(Array.from(host.querySelectorAll('button')).some(item => text(item) === '▶ Собрать все')).toBe(false);
    });

    it('отказ Jenkins виден в сообщении', async () => {
      await setup([ticket('APP-7301', ['EU'])]);
      await flushBuilds([build('EU', 'success')]);

      await click(runs()[0]);
      http.expectOne({ method: 'POST', url: '/api/builds' }).flush({ cells: [build('EU', 'error', { detail: 'не запустилась: ci.example.com ответил 500' })] });
      await vi.advanceTimersByTimeAsync(0);
      await fixture.whenStable();

      expect(host.querySelector('.el__copied')?.classList.contains('el__copied_failed')).toBe(true);
      expect(text(host.querySelector('.el__copied'))).toBe('App EU: не запустилась: ci.example.com ответил 500');
    });

    it('пока сборка идёт, спрашивает чаще', async () => {
      await setup([ticket('APP-7301', ['EU'])]);
      await flushBuilds([build('EU', 'building'), build('US', 'success')]);

      await vi.advanceTimersByTimeAsync(BUILDS_RUNNING_MS);
      await flushBuilds([build('EU', 'success'), build('US', 'success')]);
      await vi.advanceTimersByTimeAsync(BUILDS_RUNNING_MS);
      http.expectNone('/api/builds');
      await vi.advanceTimersByTimeAsync(BUILDS_IDLE_MS - BUILDS_RUNNING_MS);
      await flushBuilds([build('EU', 'success'), build('US', 'success')]);
    });
  });

  it('storybook links under the table', async () => {
    await setup([ticket('APP-7301', ['EU'])]);

    const links = Array.from(host.querySelectorAll('.el__storybook a')).filter(link => link instanceof HTMLAnchorElement);
    expect(links.map(link => ({ title: text(link), url: link.getAttribute('href') }))).toEqual(storybookLinks(B, TEST_PROFILE));
  });
});

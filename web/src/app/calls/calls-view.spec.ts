import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { Call, Colleague } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { CallNav } from '../core/call-nav';
import { WorklogStore } from '../core/worklog-store';
import { CallsView, SEARCH_DELAY_MS } from './calls-view';
import { testCall } from './call.fixture';

const AT = '2026-11-01T09:00:00.000Z';
const OLEG: Colleague = { id: 'a2', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };

const OLD = testCall({ id: 'old', title: 'Старая планёрка', startedAt: new Date(2026, 9, 20, 10, 0).toISOString(), guests: ['Пётр'] });
const NOV = testCall({ id: 'nov', startedAt: new Date(2026, 10, 10, 10, 0).toISOString(), participantIds: ['a2'], topics: [{ title: 'Склад', text: 'остатки' }] });
const UNREAD = testCall({ id: 'unread', title: 'Платформа', startedAt: new Date(2026, 9, 1, 10, 0).toISOString(), guests: ['Пётр'], attended: false, transcript: '', transcriptChars: 10 });
const PROMISED = testCall({ id: 'promised', title: 'Обещания', startedAt: new Date(2026, 10, 12, 10, 0).toISOString(), guests: ['Пётр'], promises: [{ id: 'p1', guest: 'Пётр', text: 'макет' }] });

describe('CallsView', () => {
  let http: HttpTestingController;

  async function render(calls: Call[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG], calls });
    await loading;
    const fixture = TestBed.createComponent(CallsView);
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  function rows(host: HTMLElement): string[] {
    return [...host.querySelectorAll('.csv__row .csv__name')].map(n => n.textContent?.trim() ?? '');
  }

  function groups(host: HTMLElement): string[] {
    return [...host.querySelectorAll('.csv__group')].map(g => g.textContent?.trim() ?? '');
  }

  function search(host: HTMLElement, text: string): void {
    const box = host.querySelector<HTMLInputElement>('.csv__search');
    if (box === null) throw new Error('no search');
    box.value = text;
    box.dispatchEvent(new Event('input'));
    TestBed.tick();
  }

  function pause(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, SEARCH_DELAY_MS + 20));
  }

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('непрочитанные сверху, дальше месяцы, новое сверху; без названия — участники', async () => {
    const host = await render([OLD, NOV, UNREAD, PROMISED]);
    expect(groups(host)).toEqual(['Не прочитано', 'Ноябрь 2026', 'Октябрь 2026']);
    expect(rows(host)).toEqual(['Платформа', 'Обещания', 'Олег Смирнов', 'Старая планёрка']);
    expect(host.querySelector('.csv__row_unread')).not.toBeNull();
    expect([...host.querySelectorAll('[role="group"]')].map(g => g.getAttribute('aria-label'))).toEqual(['Не прочитано', 'Ноябрь 2026', 'Октябрь 2026']);
    expect(host.querySelector('.csv__dot')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('фильтры «Не прочитано» и «Ждём обещанного»', async () => {
    const host = await render([OLD, NOV, UNREAD, PROMISED]);
    [...host.querySelectorAll<HTMLButtonElement>('.csv__filter')].find(b => b.textContent?.includes('Не прочитано'))?.click();
    TestBed.tick();
    expect(rows(host)).toEqual(['Платформа']);
    [...host.querySelectorAll<HTMLButtonElement>('.csv__filter')].find(b => b.textContent?.includes('Ждём обещанного'))?.click();
    TestBed.tick();
    expect(rows(host)).toEqual(['Обещания']);
  });

  it('поиск по теме и по расшифровке — с фрагментом', async () => {
    const withTalk = testCall({ id: 'talk', title: 'Разговор', guests: ['Пётр'], transcriptChars: 50 });
    const host = await render([NOV, withTalk]);
    const answer = async (q: string, hits: { id: string; snippet: string }[]): Promise<void> => {
      await pause();
      http.expectOne(r => r.url === '/api/call-search' && r.params.get('q') === q).flush(hits);
      await new Promise(resolve => setTimeout(resolve));
      TestBed.tick();
    };
    search(host, 'остатки');
    await answer('остатки', []);
    expect(rows(host)).toEqual(['Олег Смирнов']);
    search(host, 'гирлянды');
    await answer('гирлянды', [{ id: 'talk', snippet: '…про новогодние ёлки и гирлянды' }]);
    expect(rows(host)).toEqual(['Разговор']);
    expect(host.querySelector('.csv__snippet')?.textContent).toContain('гирлянды');
    search(host, 'нет такого');
    await answer('нет такого', []);
    expect(host.querySelector('.csv__empty')?.textContent).toContain('Ничего не нашёл');
  });

  it('выбор строки показывает её карточку; выбор из CallNav', async () => {
    const host = await render([OLD, NOV]);
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Олег Смирнов');
    [...host.querySelectorAll<HTMLButtonElement>('.csv__row')].find(b => b.textContent?.includes('Старая'))?.click();
    TestBed.tick();
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Старая планёрка');
    TestBed.inject(CallNav).select('nov');
    TestBed.tick();
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Олег Смирнов');
  });

  it('пусто: подсказка, как записать созвон', async () => {
    const host = await render([]);
    expect(host.querySelector('.csv__empty')?.textContent).toContain('разбери созвон');
  });

  it('переход к созвону, скрытому фильтром, всё равно показывает его карточку', async () => {
    const host = await render([OLD, NOV, UNREAD]);
    [...host.querySelectorAll<HTMLButtonElement>('.csv__filter')].find(b => b.textContent?.includes('Не прочитано'))?.click();
    TestBed.tick();
    TestBed.inject(CallNav).select('old');
    TestBed.tick();
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Старая планёрка');
  });

  it('поиск по расшифровкам: один запрос после паузы, старые фрагменты сразу уходят, ошибка видна', async () => {
    const withTalk = testCall({ id: 'talk', title: 'Разговор', guests: ['Пётр'], transcriptChars: 50 });
    const host = await render([NOV, withTalk]);
    search(host, 'гир');
    await pause();
    http.expectOne(r => r.url === '/api/call-search' && r.params.get('q') === 'гир').flush([{ id: 'talk', snippet: '…и гирлянды' }]);
    await new Promise(resolve => setTimeout(resolve));
    TestBed.tick();
    expect(host.querySelector('.csv__snippet')).not.toBeNull();
    search(host, 'с');
    search(host, 'ск');
    search(host, 'скл');
    expect(host.querySelector('.csv__snippet')).toBeNull();
    expect(rows(host)).toContain('Разговор');
    await pause();
    http.expectNone(r => r.url === '/api/call-search' && r.params.get('q') !== 'скл');
    http.expectOne(r => r.url === '/api/call-search' && r.params.get('q') === 'скл').flush({ error: 'нет связи' }, { status: 500, statusText: 'Server Error' });
    await new Promise(resolve => setTimeout(resolve));
    TestBed.tick();
    expect(host.querySelector('.csv__search-error')?.textContent).toContain('Не удалось поискать в расшифровках');
    expect(rows(host)).toEqual(['Олег Смирнов']);
  });

  it('без выбранного созвона карточка не перескакивает, пока список меняется', async () => {
    const host = await render([OLD, NOV]);
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Олег Смирнов');
    search(host, 'старая');
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Олег Смирнов');
  });

  it('посреди правки другой созвон не открывается', async () => {
    const host = await render([OLD, NOV]);
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Править'))?.click();
    TestBed.tick();
    [...host.querySelectorAll<HTMLButtonElement>('.csv__row')].find(b => b.textContent?.includes('Старая'))?.click();
    TestBed.tick();
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Олег Смирнов');
    expect(host.querySelector('[aria-label="Название"]')).not.toBeNull();
    expect(host.querySelector('.csv__row[aria-disabled="true"]')).not.toBeNull();
  });

  it('посреди правки созвон открыли из другого места: набранное цело, новый откроется после правки', async () => {
    const host = await render([OLD, NOV]);
    const click = (text: string): void => {
      [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes(text))?.click();
      TestBed.tick();
    };
    click('Править');
    const title = host.querySelector<HTMLInputElement>('[aria-label="Название"]');
    if (title === null) throw new Error('нет поля');
    title.value = 'Набранное';
    TestBed.inject(CallNav).open('old');
    TestBed.tick();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Название"]')?.value).toBe('Набранное');
    expect(host.querySelector('.csv__next')?.textContent).toContain('Старая планёрка');
    click('Отмена');
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Старая планёрка');
    expect(host.querySelector('.csv__next')).toBeNull();
    expect(host.querySelector('.csv__row[aria-disabled="true"]')).toBeNull();
  });

  it('обновление того же созвона во время правки не снимает блокировку строк', async () => {
    const host = await render([OLD, NOV]);
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Править'))?.click();
    TestBed.tick();
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG], calls: [OLD, { ...NOV, summary: 'свежее' }] });
    await loading;
    TestBed.tick();
    expect(host.querySelector('.csv__row[aria-disabled="true"]')).not.toBeNull();
  });
});


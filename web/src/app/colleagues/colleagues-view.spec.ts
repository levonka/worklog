import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { Agreement, Colleague, WorklogState } from '@worklog/model';
import { EMPTY_STATE, localDate } from '@worklog/model';
import { ColleagueNav } from '../core/colleague-nav';
import { WorklogStore } from '../core/worklog-store';
import { ChatDirectsStore } from '../core/chat-directs';
import { ColleaguesView } from './colleagues-view';

const AT = '2026-11-01T09:00:00.000Z';
const now = new Date();
const TODAY = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

function colleague(id: string, name: string, fields: Partial<Colleague> = {}): Colleague {
  return { id, name, areas: [], createdAt: AT, updatedAt: AT, ...fields };
}

const OLEG = colleague('a2', 'Олег Смирнов', { position: 'Бэкенд-разработчик', areas: ['бэк: платежи'] });
const MARINA = colleague('a3', 'Марина Соколова', { position: 'QA', birthday: TODAY });
const IGOR = colleague('a4', 'Игорь Лебедев', { position: 'Тимлид', birthday: TODAY, archivedAt: AT });
const AGREEMENT: Agreement = { id: 'g1', date: '2026-11-28', text: '409 показываем как «повторите позже»', participantIds: ['a2'], createdAt: AT };

describe('ColleaguesView', () => {
  let fixture: ComponentFixture<ColleaguesView>;
  let http: HttpTestingController;
  let host: HTMLElement;

  async function render(state: Partial<WorklogState> = {}): Promise<void> {
    TestBed.configureTestingModule({ imports: [ColleaguesView], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG, MARINA, IGOR], agreements: [AGREEMENT], ...state });
    await loading;
    fixture = TestBed.createComponent(ColleaguesView);
    host = fixture.nativeElement;
    await fixture.whenStable();
  }

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function names(): string[] {
    return [...host.querySelectorAll('.cv__name')].map(el => el.textContent?.trim() ?? '');
  }

  function input(selector: string): HTMLInputElement {
    const el = host.querySelector(selector);
    if (!(el instanceof HTMLInputElement)) throw new Error(`${selector} not found`);
    return el;
  }

  it('день рождения — первым и с 🎂, архивный — внизу без 🎂', async () => {
    await render();
    expect(names()).toEqual(['Марина Соколова 🎂', 'Олег Смирнов', 'Игорь Лебедев']);
    const rows = host.querySelectorAll('.cv__row');
    expect(rows[0].classList.contains('cv__row_birthday')).toBe(true);
    expect(rows[2].classList.contains('cv__row_archived')).toBe(true);
    expect(rows[2].classList.contains('cv__row_birthday')).toBe(false);
  });

  it('у коллеги с новыми сообщениями в чате — метка', async () => {
    const origin = 'https://chat.example.com';
    await render({ colleagues: [{ ...OLEG, chat: `${origin}/direct/olegs`, chatReadAt: AT }, MARINA] });
    const loading = TestBed.inject(ChatDirectsStore).load();
    http.expectOne('/api/chat/directs').flush({ origin, directs: [{ roomId: 'r1', login: 'olegs', messages: 2, lastAt: '2026-11-02T09:00:00.000Z' }], checkedAt: AT, error: null });
    await loading;
    await fixture.whenStable();
    const marked = [...host.querySelectorAll('.cv__row')].filter(row => row.querySelector('.cv__chat-new') !== null).map(row => row.querySelector('.cv__name')?.textContent?.trim());
    expect(marked).toEqual(['Олег Смирнов']);
  });

  it('зоны в списке — одной строкой через «·», полный список в подсказке', async () => {
    await render({ colleagues: [{ ...OLEG, areas: ['бэк: платежи', 'бэк: профиль'] }, MARINA] });
    const areasOf = (name: string) => [...host.querySelectorAll('.cv__row')].find(row => row.textContent?.includes(name))?.querySelector('.cv__areas');
    expect(areasOf('Олег')?.textContent?.trim()).toBe('бэк: платежи · бэк: профиль');
    expect(areasOf('Олег')?.getAttribute('title')).toBe('бэк: платежи · бэк: профиль');
    expect(areasOf('Марина')).toBeNull();
  });

  it('поиск по зоне оставляет одного', async () => {
    await render();
    const search = input('.cv__search');
    search.value = 'бэк';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(names()).toEqual(['Олег Смирнов']);
  });

  it('правка должности и архив уходят на сервер', async () => {
    await render();
    host.querySelectorAll<HTMLButtonElement>('.cv__row')[1].click();
    await fixture.whenStable();
    const position = host.querySelectorAll<HTMLInputElement>('.cc__field')[0];
    position.value = 'Ведущий бэкенд-разработчик';
    position.dispatchEvent(new Event('blur'));
    const patch = http.expectOne({ method: 'PATCH', url: '/api/colleagues/a2' });
    expect(patch.request.body).toEqual({ position: 'Ведущий бэкенд-разработчик' });
    patch.flush(OLEG);
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG, MARINA, IGOR] });
    await fixture.whenStable();
    host.querySelector<HTMLButtonElement>('.cc__archive')?.click();
    expect(http.expectOne({ method: 'PATCH', url: '/api/colleagues/a2' }).request.body).toEqual({ archived: true });
  });

  it('должность, команда, зоны и контакт — многострочные поля: Enter сохраняет, перенос строки в зонах — как запятая', async () => {
    await render();
    host.querySelectorAll<HTMLButtonElement>('.cv__row')[1].click();
    await fixture.whenStable();
    const wrapped = [...host.querySelectorAll<HTMLTextAreaElement>('textarea.cc__field')];
    expect(wrapped.length).toBe(4);
    const areas = wrapped[2];
    areas.focus();
    areas.value = 'бэк: платежи\nвозвраты';
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    areas.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    const patch = http.expectOne({ method: 'PATCH', url: '/api/colleagues/a2' });
    expect(patch.request.body).toEqual({ areas: ['бэк: платежи', 'возвраты'] });
    patch.flush(OLEG);
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG, MARINA, IGOR] });
  });

  it('заметка свёрнута; фокус для правки разворачивает её, другой коллега — снова свёрнута', async () => {
    await render();
    const rows = () => host.querySelectorAll<HTMLButtonElement>('.cv__row');
    rows()[1].click();
    await fixture.whenStable();
    const note = () => host.querySelector<HTMLTextAreaElement>('textarea.cc__note');
    expect(note()?.classList.contains('cc__note_folded')).toBe(true);
    note()?.dispatchEvent(new Event('focus'));
    await fixture.whenStable();
    expect(note()?.classList.contains('cc__note_folded')).toBe(false);
    rows()[0].click();
    await fixture.whenStable();
    expect(note()?.classList.contains('cc__note_folded')).toBe(true);
  });

  it('созвон без направления — в истории участника, раскрывается там же', async () => {
    const call = { id: 'k1', startedAt: '2026-12-01T12:00:00.000Z', participantIds: ['a2'], guests: [], directionIds: [], attended: true, forMe: [], topics: [], promises: [], open: [], next: [], frames: [], summary: 'один на один', outcomes: ['созвон по пятницам'], transcript: '', createdAt: AT, updatedAt: AT };
    await render({ calls: [call] });
    host.querySelectorAll<HTMLButtonElement>('.cv__row')[1].click();
    await fixture.whenStable();
    const item = host.querySelector('.cc__entry_call .wl-call-item');
    expect(item?.textContent).toContain('один на один');
    item?.querySelector<HTMLElement>('.ci__head')?.click();
    await fixture.whenStable();
    expect(item?.querySelector('.ccd__list')?.textContent).toContain('созвон по пятницам');
  });

  it('фильтр «обещания»: обещание с флажком и созвоном', async () => {
    const call = { id: 'k1', title: 'Планёрка', startedAt: '2026-12-01T12:00:00.000Z', participantIds: [], guests: ['Пётр'], directionIds: [], attended: true, forMe: [], topics: [], promises: [{ id: 'p1', colleagueId: 'a2', text: 'прислать схему' }], open: [], next: [], frames: [], summary: '', outcomes: [], transcript: '', createdAt: AT, updatedAt: AT };
    await render({ calls: [call] });
    host.querySelectorAll<HTMLButtonElement>('.cv__row')[1].click();
    await fixture.whenStable();
    [...host.querySelectorAll<HTMLButtonElement>('.cc__filter')].find(b => b.textContent === 'обещания')?.click();
    await fixture.whenStable();
    const entry = host.querySelector('.cc__entry_promise');
    expect(entry?.textContent).toContain('прислать схему');
    expect(entry?.textContent).toContain('Планёрка');
    expect(entry?.querySelector('input[type="checkbox"]')?.getAttribute('aria-label')).toBe('Выполнено: прислать схему');
    entry?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    expect(http.expectOne({ method: 'POST', url: '/api/calls/k1/promises/p1' }).request.body).toEqual({ done: true });
  });

  it('фильтр «договорённости» и новая договорённость с этим коллегой', async () => {
    await render({ todos: [{ id: 't1', text: 'спросить @[Олег Смирнов](a2)', done: false, createdAt: AT }] });
    host.querySelectorAll<HTMLButtonElement>('.cv__row')[1].click();
    await fixture.whenStable();
    expect(host.querySelectorAll('.cc__entry')).toHaveLength(2);
    const agreements = [...host.querySelectorAll<HTMLButtonElement>('.cc__filter')].find(b => b.textContent === 'договорённости');
    agreements?.click();
    await fixture.whenStable();
    expect(host.querySelectorAll('.cc__entry')).toHaveLength(1);
    const field = input('.cc__agreement');
    field.value = 'релиз в четверг';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const post = http.expectOne({ method: 'POST', url: '/api/agreements' });
    expect(post.request.body).toEqual({ text: 'релиз в четверг', participantIds: ['a2'], date: localDate(new Date()) });
  });

  describe('переписка и день рождения месяцем', () => {
    const CHAT = 'https://chat.example.com/direct/oleg';

    async function openOleg(fields: Partial<Colleague> = {}): Promise<void> {
      await render({ colleagues: [{ ...OLEG, ...fields }] });
      host.querySelectorAll<HTMLButtonElement>('.cv__row')[0].click();
      await fixture.whenStable();
    }

    it('ссылка «Переписка» есть только при chat и открывается в новой вкладке', async () => {
      await openOleg();
      expect(host.querySelector('.cc__chat')).toBeNull();
      TestBed.resetTestingModule();
      await openOleg({ chat: CHAT });
      const link = host.querySelector<HTMLAnchorElement>('a.cc__chat');
      expect(link?.getAttribute('href')).toBe(CHAT);
      expect(link?.target).toBe('_blank');
      expect(link?.rel).toBe('noopener');
      expect(input('[aria-label="Переписка"]').value).toBe(CHAT);
    });

    it('поле «Переписка»: ссылка уходит на сервер, пустое — убирает', async () => {
      await openOleg({ chat: CHAT });
      const field = input('[aria-label="Переписка"]');
      field.value = 'https://chat.example.com/direct/other';
      field.dispatchEvent(new Event('blur'));
      expect(http.expectOne({ method: 'PATCH', url: '/api/colleagues/a2' }).request.body).toEqual({ chat: 'https://chat.example.com/direct/other' });
      field.value = '';
      field.dispatchEvent(new Event('blur'));
      expect(http.expectOne({ method: 'PATCH', url: '/api/colleagues/a2' }).request.body).toEqual({ chat: null });
    });

    it('не https-ссылка не уходит на сервер, поле возвращается', async () => {
      await openOleg({ chat: CHAT });
      const field = input('[aria-label="Переписка"]');
      field.value = 'http://chat.example.com/direct/oleg';
      field.dispatchEvent(new Event('blur'));
      http.expectNone({ method: 'PATCH', url: '/api/colleagues/a2' });
      expect(field.value).toBe(CHAT);
    });

    it('месяц рождения: строка в шапке, в поле — «в октябре», ввод номера уходит как есть', async () => {
      await openOleg({ birthday: '10' });
      expect(host.querySelector('.cc__birthday')?.textContent?.trim()).toBe('🎂 День рождения в октябре');
      const field = input('[aria-label="День рождения"]');
      expect(field.value).toBe('в октябре');
      field.value = '11';
      field.dispatchEvent(new Event('blur'));
      expect(http.expectOne({ method: 'PATCH', url: '/api/colleagues/a2' }).request.body).toEqual({ birthday: '11' });
    });
  });

  it('коллега, открытый из другого места, виден и при набранном здесь поиске', async () => {
    await render();
    const search = input('.cv__search');
    search.value = 'олег';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(names()).toEqual(['Олег Смирнов']);
    TestBed.inject(ColleagueNav).open('a3');
    await fixture.whenStable();
    expect(search.value).toBe('');
    expect(host.querySelector('.cv__row_on .cv__name')?.textContent).toContain('Марина Соколова');
  });
});

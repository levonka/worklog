import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { BranchesState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { TEST_PROFILE } from '@worklog/test-profile';
import { BranchesStore } from '../core/branches-store';
import { ProfileStore } from '../core/profile-store';
import { BranchLine } from './branch-line';

const B = 'feature/APP-7301_WEB-4410';
const DIR = 'd1';
const STATE: BranchesState = {
  enabled: true,
  current: `${B}_aliases`,
  directions: { [DIR]: [{ name: B, mr: 3015 }, { name: `${B}_aliases`, mr: 3016 }, { name: `${B}_imports`, mr: null }] },
  candidates: {},
};

describe('BranchLine', () => {
  let fixture: ComponentFixture<BranchLine>;
  let host: HTMLElement;
  let http: HttpTestingController;
  let writeText: ReturnType<typeof vi.fn>;

  async function setup(state: BranchesState | null): Promise<void> {
    http = TestBed.inject(HttpTestingController);
    const profile = TestBed.inject(ProfileStore).load();
    http.expectOne({ method: 'GET', url: '/api/profile' }).flush({ profile: TEST_PROFILE });
    await profile;
    if (state !== null) {
      const branches = TestBed.inject(BranchesStore).load();
      http.expectOne({ method: 'GET', url: '/api/branches' }).flush(state);
      await branches;
    }
    fixture = TestBed.createComponent(BranchLine);
    fixture.componentRef.setInput('branch', B);
    fixture.componentRef.setInput('directionId', DIR);
    host = fixture.nativeElement;
    await fixture.whenStable();
  }

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function rows(): HTMLElement[] {
    return Array.from(host.querySelectorAll<HTMLElement>('.bl__row'));
  }

  function buttonIn(row: HTMLElement, label: string): HTMLButtonElement | null {
    return Array.from(row.querySelectorAll('button')).find(button => text(button) === label) ?? null;
  }

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    TestBed.configureTestingModule({ imports: [BranchLine], providers: [provideHttpClient(), provideHttpClientTesting()] });
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it('показывает основную ветку полностью, дочерние хвостом, MR и «сейчас здесь»', async () => {
    await setup(STATE);

    expect(rows().map(row => text(row.querySelector('.bl__name')))).toEqual([B, '└ _aliases', '└ _imports']);
    const links = rows().map(row => row.querySelector<HTMLAnchorElement>('a.bl__mr'));
    expect(links.map(link => link?.getAttribute('href') ?? null)).toEqual([
      'https://git.example.com/team/app/-/merge_requests/3015',
      'https://git.example.com/team/app/-/merge_requests/3016',
      null,
    ]);
    expect(links[0]?.target).toBe('_blank');
    expect(links[0]?.rel).toBe('noopener');
    expect(text(rows()[1].querySelector('.bl__here'))).toBe('сейчас здесь');
    expect(buttonIn(rows()[1], 'Перейти')).toBeNull();
    expect(buttonIn(rows()[0], 'Перейти')).not.toBeNull();
    expect(buttonIn(rows()[2], 'Перейти')).not.toBeNull();
  });

  it('без ответа сервера — одна основная ветка без перехода', async () => {
    await setup(null);

    expect(rows().length).toBe(1);
    expect(text(rows()[0].querySelector('.bl__name'))).toBe(B);
    expect(buttonIn(rows()[0], 'Перейти')).toBeNull();
  });

  it('копирует полное имя дочерней ветки', async () => {
    await setup(STATE);

    rows()[2].querySelector<HTMLButtonElement>('.bl__copy')?.click();

    expect(writeText).toHaveBeenCalledWith(`${B}_imports`);
  });

  it('переход отправляет ветку и переносит «сейчас здесь»', async () => {
    await setup(STATE);

    buttonIn(rows()[2], 'Перейти')?.click();
    const request = http.expectOne({ method: 'POST', url: '/api/branches/checkout' });
    expect(request.request.body).toEqual({ branch: `${B}_imports` });
    request.flush({ ...STATE, current: `${B}_imports` });
    await fixture.whenStable();

    expect(text(rows()[2].querySelector('.bl__here'))).toBe('сейчас здесь');
    expect(buttonIn(rows()[1], 'Перейти')).not.toBeNull();
  });

  it('отказ перехода виден под своей веткой', async () => {
    await setup(STATE);

    buttonIn(rows()[2], 'Перейти')?.click();
    http.expectOne({ method: 'POST', url: '/api/branches/checkout' }).flush({ error: 'Есть правки в: f.txt' }, { status: 409, statusText: 'Conflict' });
    await fixture.whenStable();

    expect(text(rows()[2].querySelector('.bl__error'))).toBe('Есть правки в: f.txt');
    expect(rows()[0].querySelector('.bl__error')).toBeNull();
  });
  it('ветки прежней основной после смены тикетов не показываются', async () => {
    await setup({ enabled: true, current: 'dev', directions: { [DIR]: [{ name: 'feature/APP-1', mr: 7 }, { name: 'feature/APP-1_x', mr: null }] }, candidates: {} });

    expect(rows().map(row => text(row.querySelector('.bl__name')))).toEqual([B]);
    expect(buttonIn(rows()[0], 'Перейти')).toBeNull();
  });

  it('новый список с сервера снимает прежний отказ', async () => {
    await setup(STATE);
    buttonIn(rows()[2], 'Перейти')?.click();
    http.expectOne({ method: 'POST', url: '/api/branches/checkout' }).flush({ error: 'Есть правки в: f.txt' }, { status: 409, statusText: 'Conflict' });
    await fixture.whenStable();

    const reload = TestBed.inject(BranchesStore).load();
    http.expectOne({ method: 'GET', url: '/api/branches' }).flush(STATE);
    await reload;
    await fixture.whenStable();

    expect(host.querySelector('.bl__error')).toBeNull();
  });
  it('ветка с именем, на которое нельзя перейти, только копируется', async () => {
    await setup({ enabled: true, current: 'dev', directions: { [DIR]: [{ name: B, mr: null }, { name: `${B}_фикс`, mr: null }] }, candidates: {} });

    expect(rows().map(row => text(row.querySelector('.bl__name')))).toEqual([B, '└ _фикс']);
    expect(buttonIn(rows()[1], 'Перейти')).toBeNull();
    expect(rows()[1].querySelector('.bl__copy')).not.toBeNull();
  });
  it('отметка агента, запущенного не сегодня, бледная, с подсказкой снять её', async () => {
    await setup(STATE);
    const started = new Date();
    started.setDate(started.getDate() - 3);
    fixture.componentRef.setInput('run', { id: 'r1', template: 'execute', directionId: DIR, branch: `${B}_imports`, title: 'x', startedAt: started.toISOString() });
    await fixture.whenStable();

    const agent = rows()[2].querySelector('.bl__agent');
    expect(agent?.classList).toContain('wl-stale');
    expect(agent?.getAttribute('title')).toContain('Снимите отметку');
  });
  it('у ссылки на MR — иконка GitLab, пока она грузится или если её нет — 🔀', async () => {
    await setup(STATE);

    const mr = rows()[0].querySelector('a.bl__mr');
    expect(mr?.querySelector('img.fv__img')?.getAttribute('src')).toBe(`/api/favicon?url=${encodeURIComponent('https://git.example.com/team/app/-/merge_requests/3015')}`);
    expect(text(mr)).toBe('🔀MR !3015');
  });

  function rename(value: string, key: 'Enter' | 'Escape'): void {
    host.querySelector<HTMLButtonElement>('.bl__rename-button')?.click();
    fixture.detectChanges();
    const field = host.querySelector<HTMLInputElement>('.bl__rename');
    if (field === null) throw new Error('нет поля переименования');
    field.value = value;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key }));
    fixture.detectChanges();
  }

  async function answer(body: unknown): Promise<void> {
    const request = http.expectOne({ method: 'PATCH', url: `/api/directions/${DIR}` });
    expect(request.request.body).toEqual(body);
    request.flush({});
    await fixture.whenStable();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(EMPTY_STATE);
    await fixture.whenStable();
  }

  it('переименование отправляет новое имя ветки', async () => {
    await setup(STATE);
    rename('WEB-4410_APP-7301', 'Enter');
    await answer({ branch: 'WEB-4410_APP-7301' });
  });

  it('пустое имя — сброс к поиску и шаблону', async () => {
    await setup(STATE);
    rename('  ', 'Enter');
    await answer({ branch: null });
  });

  it('Esc и некорректное имя ничего не отправляют', async () => {
    await setup(STATE);
    rename('WEB-4410', 'Escape');
    expect(host.querySelector('.bl__rename')).toBeNull();
    rename('a b', 'Enter');
    expect(host.querySelector('.bl__rename')?.classList).toContain('bl__rename_invalid');
  });

  it('несколько найденных веток — плашки, нажатие записывает выбранную', async () => {
    await setup({ ...STATE, candidates: { [DIR]: ['APP-7301', 'release/APP-7301'] } });
    expect(text(host.querySelector('.bl__picks'))).toContain('Нашлось несколько веток:');
    const picks = Array.from(host.querySelectorAll<HTMLButtonElement>('.bl__pick'));
    expect(picks.map(pick => text(pick))).toEqual(['APP-7301', 'release/APP-7301']);
    picks[1].click();
    await answer({ branch: 'release/APP-7301' });
  });

  it('без кандидатов плашек нет', async () => {
    await setup(STATE);
    expect(host.querySelector('.bl__picks')).toBeNull();
  });
});

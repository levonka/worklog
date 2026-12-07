import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { Direction } from '@worklog/model';
import { DropHint } from '../core/drop-hint';
import { DirectionCard } from './direction-card';

const AT = '2026-11-01T09:00:00.000Z';

function direction(fields: Partial<Direction> = {}): Direction {
  return { id: 'seo', title: 'SEO-текст', status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT, ...fields };
}

describe('DirectionCard', () => {
  let fixture: ComponentFixture<DirectionCard>;
  let host: HTMLElement;

  async function render(value: Direction): Promise<void> {
    fixture = TestBed.createComponent(DirectionCard);
    fixture.componentRef.setInput('direction', value);
    host = fixture.nativeElement;
    await fixture.whenStable();
  }

  afterEach(() => TestBed.resetTestingModule());

  it('a marked card shows its stage', async () => {
    await render(direction({ status: 'waiting', waitingFor: 'девопсы', stage: 'testing' }));
    expect(host.querySelector('.dc__stage')?.textContent?.trim()).toBe('Тестирование');
    await render(direction({ status: 'testing', stage: 'testing' }));
    expect(host.querySelector('.dc__stage')).toBeNull();
  });

  it('a direction from an old file shows its status as the stage', async () => {
    await render(direction({ status: 'parked' }));
    expect(host.querySelector('.dc__stage')?.textContent?.trim()).toBe('В работе');
  });

  it('is marked while a todo is dragged over it', async () => {
    await render(direction());
    const hint = TestBed.inject(DropHint);
    hint.show({ kind: 'direction', directionId: 'seo' });
    await fixture.whenStable();
    expect(host.classList.contains('wl-direction-card_target')).toBe(true);
    hint.show({ kind: 'direction', directionId: 'other' });
    await fixture.whenStable();
    expect(host.classList.contains('wl-direction-card_target')).toBe(false);
  });

  it('shows the links as a row of site icons that open the link, not the direction', async () => {
    await render(
      direction({
        links: [
          { title: 'Описание', url: 'https://wiki.example.com/pages/viewpage.action?pageId=1', kind: 'confluence' },
          { title: 'MR', url: 'https://git.example.com/x/-/merge_requests/1', kind: 'mr' },
        ],
      }),
    );
    const opened = vi.fn();
    host.addEventListener('click', opened);
    host.addEventListener('keydown', opened);

    const links = Array.from(host.querySelectorAll('a.dc__link'));
    expect(links.map(link => [link.getAttribute('href'), link.getAttribute('aria-label'), link.getAttribute('target'), link.getAttribute('rel')])).toEqual([
      ['https://wiki.example.com/pages/viewpage.action?pageId=1', 'Описание', '_blank', 'noopener'],
      ['https://git.example.com/x/-/merge_requests/1', 'MR', '_blank', 'noopener'],
    ]);
    expect(links.map(link => link.querySelector('img.fv__img')?.getAttribute('src'))).toEqual([
      '/api/favicon?url=https%3A%2F%2Fwiki.example.com%2Fpages%2Fviewpage.action%3FpageId%3D1',
      '/api/favicon?url=https%3A%2F%2Fgit.example.com%2Fx%2F-%2Fmerge_requests%2F1',
    ]);
    expect(links.map(link => link.textContent?.trim())).toEqual(['📄', '🔀']);

    links[0].addEventListener('click', event => event.preventDefault());
    links[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    links[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(opened).not.toHaveBeenCalled();
  });

  it('names a link in a tooltip instead of the slow native title', async () => {
    await render(direction({ links: [{ title: 'Макет', url: 'https://design.example.com/file/1', kind: 'figma' }] }));
    const link = host.querySelector('a.dc__link');
    expect(link?.hasAttribute('title')).toBe(false);

    link?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(document.body.querySelector('.wl-tooltip')?.textContent).toBe('Макет');
    link?.dispatchEvent(new MouseEvent('mouseleave'));
    expect(document.body.querySelector('.wl-tooltip')).toBeNull();
  });

  it('marks the example card', async () => {
    await render(direction({ example: true }));
    expect(host.querySelector('.dc__example')?.textContent).toBe('пример');
    await render(direction());
    expect(host.querySelector('.dc__example')).toBeNull();
  });

  it('has no icon row without links', async () => {
    await render(direction());
    expect(host.querySelector('.dc__links')).toBeNull();
  });

  it('is a button that reports opened on click and Enter', async () => {
    await render(direction());
    const opened = vi.fn();
    fixture.componentInstance.opened.subscribe(opened);
    expect(host.getAttribute('tabindex')).toBe('0');
    expect(host.getAttribute('role')).toBe('button');

    host.click();
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('shows each ticket key as its own element', async () => {
    await render(direction({ tickets: [{ key: 'APP-1', platform: 'App', url: 'https://jr.test/APP-1' }, { key: 'WEB-2', platform: 'Web', url: 'https://jr.test/WEB-2' }] }));
    expect(Array.from(host.querySelectorAll('.dc__meta .dc__key')).map(key => key.textContent)).toEqual(['APP-1', 'WEB-2']);
    expect(host.querySelector('.dc__meta')?.textContent?.replace(/\s/g, '')).toBe('APP-1WEB-2');
  });

  it('opens a ticket from its key, not the direction', async () => {
    await render(
      direction({
        tickets: [
          { key: 'APP-1', platform: 'App', url: 'https://jira.example.com/browse/APP-1' },
          { key: 'EX-1', platform: 'other', url: '' },
        ],
      }),
    );
    const opened = vi.fn();
    host.addEventListener('click', opened);
    host.addEventListener('keydown', opened);

    const links = Array.from(host.querySelectorAll('a.dc__key-link'));
    expect(links.map(link => [link.textContent, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel'), link.getAttribute('draggable')])).toEqual([
      ['APP-1', 'https://jira.example.com/browse/APP-1', '_blank', 'noopener', 'false'],
    ]);
    expect(Array.from(host.querySelectorAll('.dc__key')).map(key => key.textContent)).toEqual(['APP-1', 'EX-1']);

    links[0].addEventListener('click', event => event.preventDefault());
    links[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    links[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(opened).not.toHaveBeenCalled();
  });

  it('shows that something of the direction runs in the background', async () => {
    fixture = TestBed.createComponent(DirectionCard);
    fixture.componentRef.setInput('direction', direction());
    fixture.componentRef.setInput('stats', { count: 2, requesters: [], background: 1 });
    host = fixture.nativeElement;
    await fixture.whenStable();
    expect(host.querySelector('.dc__bg')?.textContent?.trim()).toBe('⟳ на фоне');

    fixture.componentRef.setInput('stats', { count: 2, requesters: [], background: 0 });
    await fixture.whenStable();
    expect(host.querySelector('.dc__bg')).toBeNull();
  });

  it('shows the running agent with its start time', async () => {
    fixture = TestBed.createComponent(DirectionCard);
    fixture.componentRef.setInput('direction', direction());
    fixture.componentRef.setInput('run', { id: 'r', template: 'execute', directionId: 'seo', branch: 'dev', title: 'x', startedAt: new Date().toISOString() });
    host = fixture.nativeElement;
    await fixture.whenStable();
    expect(host.querySelector('.dc__agent')?.textContent?.trim()).toMatch(/^✦ агент работает · с \d{2}:\d{2}$/);
  });
  function daysAgo(days: number): string {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString();
  }

  it('агент, запущенный не сегодня, бледный: скорее всего, он уже закончил', async () => {
    fixture = TestBed.createComponent(DirectionCard);
    fixture.componentRef.setInput('direction', direction());
    fixture.componentRef.setInput('run', { id: 'r', template: 'execute', directionId: 'seo', branch: 'dev', title: 'x', startedAt: daysAgo(3) });
    host = fixture.nativeElement;
    await fixture.whenStable();

    const agent = host.querySelector('.dc__agent');
    expect(agent?.textContent?.trim()).toMatch(/^✦ агент запущен · с \d+ \S+ \d{2}:\d{2}$/);
    expect(agent?.classList).toContain('wl-stale');
    expect(agent?.getAttribute('title')).toContain('Снимите отметку');
  });

  it('в «Жду» считает дни ожидания, с недели — красным', async () => {
    const waitingEvent = (at: string) => ({ id: 'e', at, text: 'Статус: Жду · бэк', source: 'system' as const, kind: 'status' as const });
    await render(direction({ status: 'waiting', waitingFor: 'бэк', events: [waitingEvent(daysAgo(10))] }));
    const wait = host.querySelector('.dc__wait');
    expect(wait?.textContent?.replace(/\s+/g, ' ').trim()).toBe('жду 10 дней: бэк');
    expect(wait?.classList).toContain('dc__wait_long');

    await render(direction({ status: 'waiting', events: [waitingEvent(daysAgo(2))] }));
    expect(host.querySelector('.dc__wait')?.textContent?.trim()).toBe('жду 2 дня');
    expect(host.querySelector('.dc__wait')?.classList).not.toContain('dc__wait_long');

    await render(direction({ status: 'waiting', events: [waitingEvent(daysAgo(0))] }));
    expect(host.querySelector('.dc__wait')).toBeNull();
  });
});

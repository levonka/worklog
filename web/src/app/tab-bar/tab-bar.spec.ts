import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { TabsStore } from '../core/tabs-store';
import { TabBar } from './tab-bar';

describe('TabBar', () => {
  let fixture: ComponentFixture<TabBar>;
  let host: HTMLElement;

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [TabBar], providers: [provideHttpClient(), provideHttpClientTesting()] });
    fixture = TestBed.createComponent(TabBar);
    fixture.componentRef.setInput('contentArea', document.createElement('div'));
    host = fixture.nativeElement;
    await fixture.whenStable();
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function tabTitles(): string[] {
    return Array.from(host.querySelectorAll('.tb__title')).map(title => title.textContent?.trim() ?? '');
  }

  it.each(['Delete', 'Backspace'])('%s on a focused tab closes it', async key => {
    const [board] = Array.from(host.querySelectorAll<HTMLElement>('.tb__tab'));
    board.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await fixture.whenStable();

    expect(TestBed.inject(TabsStore).layout().tabs).toEqual(['todos']);
    expect(tabTitles()).toEqual(['Дела']);
  });

  it('the ✕ is for the mouse only', () => {
    const close = host.querySelector('.tb__close');
    expect(close?.getAttribute('tabindex')).toBe('-1');
    expect(close?.getAttribute('aria-hidden')).toBe('true');
  });

  describe('перемотка', () => {
    let list: HTMLElement;
    let shown: string[];
    const original = Element.prototype.scrollIntoView;

    beforeEach(async () => {
      list = tabList();
      shown = [];
      Element.prototype.scrollIntoView = function (this: Element) {
        shown.push(this.querySelector('.tb__title')?.textContent?.trim() ?? '');
      };
      const scrollBy = (options?: ScrollToOptions | number): void => {
        if (typeof options === 'object') list.scrollLeft += options.left ?? 0;
        list.dispatchEvent(new Event('scroll'));
      };
      Object.defineProperties(list, {
        clientWidth: { value: 400, configurable: true },
        scrollWidth: { value: 1000, configurable: true },
        scrollBy: { value: scrollBy, configurable: true },
      });
      list.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
    });

    afterEach(() => {
      Element.prototype.scrollIntoView = original;
    });

    function tabList(): HTMLElement {
      const element = host.querySelector('.tb__tabs');
      if (!(element instanceof HTMLElement)) throw new Error('no tab list');
      return element;
    }

    function arrows(): string[] {
      return Array.from(host.querySelectorAll('.tb__arrow')).map(arrow => (arrow.classList.contains('tb__arrow_left') ? 'left' : 'right'));
    }

    it('стрелка видна только с той стороны, где есть скрытые вкладки, и листает', async () => {
      expect(arrows()).toEqual(['right']);
      host.querySelector<HTMLButtonElement>('.tb__arrow_right')?.click();
      await fixture.whenStable();
      expect(list.scrollLeft).toBe(280);
      expect(arrows()).toEqual(['left', 'right']);
    });

    it('колесо листает полосу, а когда всё поместилось — не перехватывается', () => {
      const wheel = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
      list.dispatchEvent(wheel);
      expect(list.scrollLeft).toBe(50);
      expect(wheel.defaultPrevented).toBe(true);

      Object.defineProperty(list, 'scrollWidth', { value: 400, configurable: true });
      const idle = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
      list.dispatchEvent(idle);
      expect(idle.defaultPrevented).toBe(false);
    });

    it('выбранная вкладка прокручивается в видимую часть, закрытие чужой полосу не двигает', async () => {
      const tabs = TestBed.inject(TabsStore);
      tabs.openTab('history');
      await fixture.whenStable();
      expect(shown).toEqual(['История']);

      tabs.closeTab('board');
      await fixture.whenStable();
      expect(shown).toEqual(['История']);
    });
  });
});

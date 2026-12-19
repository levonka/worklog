import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { TabsStore } from '../core/tabs-store';
import { SidebarEdge } from './sidebar-edge';

describe('SidebarEdge', () => {
  let fixture: ComponentFixture<SidebarEdge>;
  let tabs: TabsStore;
  let grip: HTMLElement;

  beforeEach(async () => {
    localStorage.clear();
    HTMLElement.prototype.setPointerCapture = vi.fn();
    fixture = TestBed.createComponent(SidebarEdge);
    tabs = TestBed.inject(TabsStore);
    await fixture.whenStable();
    grip = fixture.nativeElement.querySelector('.se__grip');
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function pointer(type: string, clientX: number, init: MouseEventInit = {}): void {
    grip.dispatchEvent(new MouseEvent(type, { clientX, button: 0, bubbles: true, ...init }));
  }

  it('is a vertical separator that tells the width', async () => {
    expect(grip.getAttribute('role')).toBe('separator');
    expect(grip.getAttribute('aria-orientation')).toBe('vertical');
    expect(grip.getAttribute('aria-label')).toBe('Ширина боковой панели');
    expect(grip.getAttribute('aria-valuenow')).toBe('210');

    tabs.setSidebarWidth(260);
    await fixture.whenStable();
    expect(grip.getAttribute('aria-valuenow')).toBe('260');
  });

  it('dragging follows the pointer from where it was grabbed', () => {
    pointer('pointerdown', 210);
    pointer('pointermove', 250);
    expect(tabs.sidebarWidth()).toBe(250);

    pointer('pointermove', 600);
    expect(tabs.sidebarWidth()).toBe(320);

    pointer('pointermove', 100);
    expect(tabs.sidebarCompact()).toBe(true);
  });

  it('moves nothing when the pointer is not pressed or has been released', () => {
    pointer('pointermove', 300);
    expect(tabs.sidebarWidth()).toBe(210);

    pointer('pointerdown', 210);
    pointer('pointerup', 210);
    pointer('pointermove', 300);
    expect(tabs.sidebarWidth()).toBe(210);
  });

  it('only the main button drags', () => {
    pointer('pointerdown', 210, { button: 2 });
    pointer('pointermove', 300);
    expect(tabs.sidebarWidth()).toBe(210);
  });

  it('a drag that starts on icons widens them to the minimum width once far enough', () => {
    tabs.setSidebarWidth(40);
    pointer('pointerdown', 52);
    pointer('pointermove', 80);
    expect(tabs.sidebarCompact()).toBe(true);
    pointer('pointermove', 140);
    expect(tabs.sidebarWidth()).toBe(160);
  });

  it('a double click puts the usual width back', () => {
    tabs.setSidebarWidth(300);
    grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(tabs.sidebarWidth()).toBe(210);
  });

  it('arrow keys change the width, down to icons and back', () => {
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(tabs.sidebarWidth()).toBe(226);

    tabs.setSidebarWidth(160);
    const left = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
    grip.dispatchEvent(left);
    expect(tabs.sidebarCompact()).toBe(true);
    expect(left.defaultPrevented).toBe(true);

    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(tabs.sidebarWidth()).toBe(160);
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationTask } from '@worklog/model';
import { AgentAction } from './agent-action';
import { IntegrationsStore } from './integrations-store';

function fakeIntegrations() {
  return {
    running: signal<ReadonlySet<IntegrationTask>>(new Set()),
    failures: signal<ReadonlyMap<IntegrationTask, string>>(new Map()),
    start: vi.fn(async () => undefined),
    reset: vi.fn(async () => undefined),
  };
}

describe('AgentAction', () => {
  let fixture: ComponentFixture<AgentAction>;
  let host: HTMLElement;
  let store: ReturnType<typeof fakeIntegrations>;

  function render(): void {
    store = fakeIntegrations();
    TestBed.configureTestingModule({ providers: [{ provide: IntegrationsStore, useValue: store }] });
    fixture = TestBed.createComponent(AgentAction);
    fixture.componentRef.setInput('task', 'talk-connect');
    fixture.componentRef.setInput('hint', 'Агент подскажет, где выпустить ключ');
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function button(text: string): HTMLButtonElement | undefined {
    return Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === text);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('«Через агента» запускает задачу и показывает подсказку', () => {
    render();
    expect(host.textContent).toContain('Агент подскажет, где выпустить ключ');
    button('Через агента')?.click();
    expect(store.start).toHaveBeenCalledWith('talk-connect');
  });

  it('пока агент работает - нет кнопки, есть «Сбросить»', () => {
    render();
    store.running.set(new Set(['talk-connect']));
    fixture.detectChanges();
    expect(host.textContent).toContain('Агент работает в терминале…');
    expect(button('Через агента')).toBeUndefined();
    button('Сбросить')?.click();
    expect(store.reset).toHaveBeenCalledWith(['talk-connect']);
  });

  it('неудача видна под кнопкой', () => {
    render();
    store.failures.set(new Map([['talk-connect', 'нет VPN']]));
    fixture.detectChanges();
    expect(host.textContent).toContain('Не получилось: нет VPN');
  });
});

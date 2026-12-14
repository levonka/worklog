import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationsView, Platform } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';
import { TalkConnect } from './talk-connect';

type Talk = IntegrationsView['talk'];

describe('TalkConnect', () => {
  let fixture: ComponentFixture<TalkConnect>;
  let host: HTMLElement;
  let saveTalk: ReturnType<typeof vi.fn>;

  function render(talk: Talk, saved = true, platform: Platform = 'mac'): void {
    saveTalk = vi.fn(async () => saved);
    TestBed.configureTestingModule({ providers: [{ provide: IntegrationsStore, useValue: { saveTalk } }] });
    fixture = TestBed.createComponent(TalkConnect);
    fixture.componentRef.setInput('talk', talk);
    fixture.componentRef.setInput('platform', platform);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function field(label: string): HTMLInputElement {
    const found = host.querySelector(`[aria-label="${label}"]`);
    if (!(found instanceof HTMLInputElement)) throw new Error(`${label} not found`);
    return found;
  }

  function button(text: string): HTMLButtonElement | undefined {
    return [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text));
  }

  function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
  }

  afterEach(() => TestBed.resetTestingModule());

  it('не подключён: адрес и ключ уходят одним сохранением, ключ после этого стирается', async () => {
    render({ state: 'none', detail: 'нет адреса пространства и ключа', url: null });
    expect(host.textContent).toContain('Настройки → API ключи');
    field('Адрес пространства Толка').value = 'https://talk.example.com';
    field('Персональный ключ Толка').value = ' talkusr.secret ';
    button('Сохранить')?.click();
    await settle();
    fixture.detectChanges();
    expect(saveTalk).toHaveBeenCalledWith('https://talk.example.com', 'talkusr.secret');
    expect(field('Персональный ключ Толка').value).toBe('');
  });

  it('ключ уходит в хранилище секретов своей системы', () => {
    render({ state: 'none', detail: 'нет ключа', url: null });
    expect(host.querySelector('.tlc__note')?.textContent).toBe('Ключ уходит только в связку ключей и только на этот адрес');
    TestBed.resetTestingModule();
    render({ state: 'none', detail: 'нет ключа', url: null }, true, 'win');
    expect(host.querySelector('.tlc__note')?.textContent).toBe('Ключ уходит только в Диспетчер учётных данных Windows и только на этот адрес');
  });

  it('подключён: формы нет, «Сменить ключ» открывает её с адресом', () => {
    render({ state: 'on', detail: 'ключ в связке ключей', url: 'https://talk.example.com' });
    expect(host.querySelector('[aria-label="Персональный ключ Толка"]')).toBeNull();
    button('Сменить')?.click();
    fixture.detectChanges();
    expect(field('Адрес пространства Толка').value).toBe('https://talk.example.com');
  });

  it('отказ сервера оставляет ключ в поле', async () => {
    render({ state: 'none', detail: 'нет ключа', url: 'https://talk.example.com' }, false);
    field('Персональный ключ Толка').value = 'talkusr.secret';
    button('Сохранить')?.click();
    await settle();
    fixture.detectChanges();
    expect(field('Персональный ключ Толка').value).toBe('talkusr.secret');
  });
});

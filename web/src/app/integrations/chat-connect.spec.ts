import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationsView, Platform } from '@worklog/model';
import { ChatConnect } from './chat-connect';
import { IntegrationsStore } from './integrations-store';

type Chat = IntegrationsView['chat'];

describe('ChatConnect', () => {
  let fixture: ComponentFixture<ChatConnect>;
  let host: HTMLElement;
  let saveChat: ReturnType<typeof vi.fn>;

  function render(chat: Chat, saved = true, platform: Platform = 'mac'): void {
    saveChat = vi.fn(async () => saved);
    TestBed.configureTestingModule({ providers: [{ provide: IntegrationsStore, useValue: { saveChat } }] });
    fixture = TestBed.createComponent(ChatConnect);
    fixture.componentRef.setInput('chat', chat);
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

  it('не подключён: адрес, user id и токен уходят одним сохранением, токен после этого стирается', async () => {
    render({ state: 'none', detail: 'нет адреса, нет user id, нет токена', url: null, userId: null });
    expect(host.textContent).toContain('Rocket.Chat');
    expect(host.textContent).toContain('Токены для личного доступа');
    field('Адрес чата').value = 'https://chat.example.com';
    field('User id').value = ' abc123 ';
    field('Токен').value = ' chat-secret ';
    button('Сохранить')?.click();
    await settle();
    fixture.detectChanges();
    expect(saveChat).toHaveBeenCalledWith('https://chat.example.com', 'abc123', 'chat-secret');
    expect(field('Токен').value).toBe('');
  });

  it('токен уходит в хранилище секретов своей системы', () => {
    render({ state: 'none', detail: 'нет токена', url: null, userId: null });
    expect(host.querySelector('.chc__note')?.textContent).toBe('Токен уходит только в связку ключей и только на этот адрес');
    TestBed.resetTestingModule();
    render({ state: 'none', detail: 'нет токена', url: null, userId: null }, true, 'win');
    expect(host.querySelector('.chc__note')?.textContent).toBe('Токен уходит только в Диспетчер учётных данных Windows и только на этот адрес');
  });

  it('подключён: формы нет, «Сменить» открывает её с адресом и user id', () => {
    render({ state: 'on', detail: 'токен в связке ключей', url: 'https://chat.example.com', userId: 'abc123' });
    expect(host.querySelector('[aria-label="Токен"]')).toBeNull();
    expect(host.textContent).toContain('https://chat.example.com');
    button('Сменить')?.click();
    fixture.detectChanges();
    expect(field('Адрес чата').value).toBe('https://chat.example.com');
    expect(field('User id').value).toBe('abc123');
  });

  it('отказ сервера оставляет токен в поле', async () => {
    render({ state: 'none', detail: 'нет токена', url: 'https://chat.example.com', userId: 'abc123' }, false);
    field('Токен').value = 'chat-secret';
    button('Сохранить')?.click();
    await settle();
    fixture.detectChanges();
    expect(field('Токен').value).toBe('chat-secret');
  });
});

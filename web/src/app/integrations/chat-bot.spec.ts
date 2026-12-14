import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { BotEntry, BotView } from '@worklog/model';
import { BOT_DEFAULTS } from '@worklog/model';
import { BotStore } from '../bot/bot-store';
import { ChatBot } from './chat-bot';

const ENTRY: BotEntry = { id: 'm1', at: new Date(2026, 11, 14, 10, 5).toISOString(), login: 'ivanov_aa', question: 'где экран входа?', link: 'https://chat.example.com/direct/r?msg=m1', branch: null };

function view(over: Partial<BotView> = {}): BotView {
  return {
    settings: { on: false, people: ['ivanov_aa'], trigger: BOT_DEFAULTS.trigger, model: BOT_DEFAULTS.model, limit: BOT_DEFAULTS.limit, prefix: BOT_DEFAULTS.prefix },
    state: { status: 'off', error: null, queue: 0, busy: false },
    entries: [],
    style: 'со строчной буквы',
    ready: { chat: true, claude: true, code: true },
    ...over,
  };
}

describe('ChatBot', () => {
  let fixture: ComponentFixture<ChatBot>;
  let host: HTMLElement;
  let setOn: ReturnType<typeof vi.fn>;
  let saveSettings: ReturnType<typeof vi.fn>;
  let saveStyle: ReturnType<typeof vi.fn>;

  function render(current: BotView, failure: string | null = null): void {
    setOn = vi.fn(async () => {});
    saveSettings = vi.fn(async () => true);
    saveStyle = vi.fn(async () => true);
    TestBed.configureTestingModule({ providers: [{ provide: BotStore, useValue: { view: signal(current), failure: signal(failure), setOn, saveSettings, saveStyle } }] });
    fixture = TestBed.createComponent(ChatBot);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function text(): string {
    return (host.textContent ?? '').replace(/\s+/g, ' ');
  }

  function field(label: string): HTMLInputElement {
    const found = host.querySelector(`[aria-label="${label}"]`);
    if (!(found instanceof HTMLInputElement)) throw new Error(`${label} not found`);
    return found;
  }

  function button(label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
    if (found === undefined) throw new Error(`${label} not found`);
    return found;
  }

  afterEach(() => TestBed.resetTestingModule());

  it('чего не хватает — переключатель недоступен, причины под ним', () => {
    render(view({ ready: { chat: false, claude: false, code: false } }));
    expect(button('Включить').disabled).toBe(true);
    expect(text()).toContain('Сначала подключите Rocket.Chat');
    expect(text()).toContain('Нужен Claude Code');
    expect(text()).toContain('Нужны папка проекта и ветка в профиле');
  });

  it('без собеседников включить нельзя', () => {
    render(view({ settings: { ...view().settings, people: [] } }));
    expect(button('Включить').disabled).toBe(true);
  });

  it('состояния словами', () => {
    const cases: [BotView['state'], string][] = [
      [{ status: 'off', error: null, queue: 0, busy: false }, 'Выключен'],
      [{ status: 'connecting', error: null, queue: 0, busy: false }, 'Подключается…'],
      [{ status: 'live', error: null, queue: 0, busy: false }, 'Включён — слушает чат'],
      [{ status: 'down', error: 'Чат не принял токен', queue: 0, busy: false }, 'Нет связи: Чат не принял токен'],
    ];
    for (const [state, words] of cases) {
      render(view({ state }));
      expect(text()).toContain(words);
      TestBed.resetTestingModule();
    }
  });

  it('включить и выключить', () => {
    render(view());
    button('Включить').click();
    expect(setOn).toHaveBeenCalledWith(true);
    TestBed.resetTestingModule();
    render(view({ settings: { ...view().settings, on: true }, state: { status: 'live', error: null, queue: 0, busy: false } }));
    button('Выключить').click();
    expect(setOn).toHaveBeenCalledWith(false);
  });

  it('настройки: логины чипами с ✕, добавление, сохранение всех полей', async () => {
    render(view());
    expect(text()).toContain('ivanov_aa');
    field('Логин чата').value = ' petrova_bb ';
    button('Добавить').click();
    fixture.detectChanges();
    button('Убрать ivanov_aa').click();
    fixture.detectChanges();
    field('Слово вызова').value = 'робот';
    field('Модель').value = 'sonnet';
    field('Вопросов в день на человека').value = '5';
    field('Пометка ответа').value = '🤖 Ответ:';
    button('Сохранить').click();
    expect(saveSettings).toHaveBeenCalledWith({ people: ['petrova_bb'], trigger: 'робот', model: 'sonnet', limit: 5, prefix: '🤖 Ответ:' });
    expect(saveStyle).not.toHaveBeenCalled();
  });

  it('манера ответа: поле с текущей манерой; изменённая сохраняется вместе с настройками', async () => {
    render(view());
    const area = host.querySelector('textarea[aria-label="Манера ответа"]');
    if (!(area instanceof HTMLTextAreaElement)) throw new Error('нет поля манеры');
    expect(area.value).toBe('со строчной буквы');
    area.value = 'со строчной буквы\n- списком';
    button('Сохранить').click();
    await fixture.whenStable();
    expect(saveSettings).toHaveBeenCalled();
    expect(saveStyle).toHaveBeenCalledWith('со строчной буквы\n- списком');
  });

  it('отказ сервера — под формой', () => {
    render(view(), 'Вопросов в день: от 1 до 1000');
    expect(text()).toContain('Вопросов в день: от 1 до 1000');
  });

  it('журнал: время, логин, вопрос, ответ или фраза сбоя, ветка и ссылка в чат', () => {
    render(view({ entries: [{ ...ENTRY, answer: 'на /login', answeredAt: ENTRY.at, branch: 'feature/APP-2_x' }, { ...ENTRY, id: 'm2', failure: 'timeout' }] }));
    const rows = host.querySelectorAll('.cb__entry');
    expect(rows.length).toBe(2);
    expect(rows[0]?.textContent).toContain('10:05');
    expect(rows[0]?.textContent).toContain('ivanov_aa');
    expect(rows[0]?.textContent).toContain('где экран входа?');
    expect(rows[0]?.textContent).toContain('на /login');
    expect(rows[0]?.textContent).toContain('feature/APP-2_x');
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe(ENTRY.link);
    expect(rows[0]?.querySelector('a')?.getAttribute('rel')).toBe('noopener');
    expect(rows[1]?.textContent).toContain('Не успел найти ответ за 5 минут');
  });

  it('журнал: ответ, который чат не принял, виден с пометкой', () => {
    render(view({ entries: [{ ...ENTRY, answer: 'на /login', unsent: true }] }));
    const row = host.querySelector('.cb__entry');
    expect(row?.textContent).toContain('Не отправилось в чат');
    expect(row?.textContent).toContain('на /login');
  });
});

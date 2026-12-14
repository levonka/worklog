import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { IntegrationsView as View } from '@worklog/model';
import { TEST_PROFILE } from '@worklog/test-profile';
import { IntegrationsStore } from '../integrations/integrations-store';
import { ProfileStore } from '../core/profile-store';
import { SettingsView } from './settings-view';

const BRANCH: NonNullable<View['branch']> = { template: null, separator: null, profile: { prefix: 'feature/', separator: '_' } };

const VIEW: View = {
  jira: null,
  transcribe: { state: 'none', detail: '' },
  secondAgent: null,
  terminal: { value: 'terminal', installed: ['warp', 'terminal'] },
  editor: { value: null, installed: ['vscode'] },
  talk: { state: 'none', detail: '', url: null },
  chat: { state: 'none', detail: '', url: null, userId: null },
  jenkins: [],
  platform: 'mac',
  branch: BRANCH,
};

function fakeIntegrations(view: View | null) {
  return {
    view: signal<View | null>(view),
    loading: signal(false),
    restarting: signal(false),
    failure: signal<string | null>(null),
    load: vi.fn(async () => undefined),
    set: vi.fn(async (): Promise<boolean> => true),
  };
}

describe('SettingsView', () => {
  let fixture: ComponentFixture<SettingsView>;
  let host: HTMLElement;
  let store: ReturnType<typeof fakeIntegrations>;

  function render(view: View | null): void {
    store = fakeIntegrations(view);
    TestBed.configureTestingModule({
      providers: [
        { provide: IntegrationsStore, useValue: store },
        { provide: ProfileStore, useValue: { profile: signal(TEST_PROFILE) } },
      ],
    });
    fixture = TestBed.createComponent(SettingsView);
    host = fixture.nativeElement;
    fixture.detectChanges();
  }

  function input(label: string): HTMLInputElement {
    const found = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (found === null) throw new Error(`нет поля ${label}`);
    return found;
  }

  function type(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function example(): string {
    return host.querySelector('.sv__example')?.textContent?.trim() ?? '';
  }

  function groups(): string[] {
    return Array.from(host.querySelectorAll('.sv__group')).map(group => group.getAttribute('aria-label') ?? '');
  }

  it('показывает ветки и терминал с редактором', () => {
    render(VIEW);
    expect(groups()).toEqual(['Ветки', 'Терминал и редактор']);
  });

  it('без ветки в профиле блока «Ветки» нет', () => {
    render({ ...VIEW, branch: null });
    expect(groups()).toEqual(['Терминал и редактор']);
  });

  it('пример ветки меняется при наборе', () => {
    render(VIEW);
    expect(input('Шаблон ветки').placeholder).toBe('feature/{keys}');
    expect(example()).toBe('feature/APP-1234_WEB-1234');
    type(input('Шаблон ветки'), '{keys}');
    type(input('Разделитель'), '-');
    expect(example()).toBe('APP-1234-WEB-1234');
  });

  it('шаблон отправляется по change, некорректный — нет', () => {
    render(VIEW);
    const field = input('Шаблон ветки');
    type(field, '{keys}/x');
    field.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(store.set).not.toHaveBeenCalled();
    expect(field.classList).toContain('sv__input_invalid');
    type(field, '{keys}');
    field.dispatchEvent(new Event('change'));
    expect(store.set).toHaveBeenCalledWith('branch-template', '{keys}');
  });

  it('«Сбросить» очищает обе настройки', async () => {
    render({ ...VIEW, branch: { ...BRANCH, template: '{keys}' } });
    expect(input('Шаблон ветки').value).toBe('{keys}');
    expect(host.textContent).toContain('Из профиля: feature/{keys}, «_»');
    Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === 'Сбросить')?.click();
    await new Promise(resolve => setTimeout(resolve));
    expect(store.set).toHaveBeenCalledWith('branch-template', '');
    expect(store.set).toHaveBeenCalledWith('branch-separator', '');
  });

  it('отказ возвращает в поле сохранённое значение', async () => {
    render(VIEW);
    store.set.mockResolvedValueOnce(false);
    const field = input('Разделитель');
    type(field, '-');
    field.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();
    expect(field.value).toBe('');
  });

  it('терминал отправляется только при смене', () => {
    render(VIEW);
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Warp', 'Терминал']);
    terminal?.dispatchEvent(new Event('change'));
    expect(store.set).not.toHaveBeenCalled();
    if (terminal !== null) terminal.value = 'warp';
    terminal?.dispatchEvent(new Event('change'));
    expect(store.set).toHaveBeenCalledWith('terminal', 'warp');
  });

  it('на Windows в списке только терминалы Windows', () => {
    render({ ...VIEW, platform: 'win', terminal: { value: 'windows-terminal', installed: ['warp', 'windows-terminal', 'powershell'] } });
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Windows Terminal', 'PowerShell']);
    expect(terminal?.value).toBe('windows-terminal');
  });

  it('на маке терминалы Windows не предлагаются', () => {
    render({ ...VIEW, terminal: { value: 'terminal', installed: ['warp', 'terminal', 'powershell'] } });
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    expect(Array.from(terminal?.options ?? []).map(option => option.textContent)).toEqual(['Warp', 'Терминал']);
  });

  it('отказ возвращает список терминалов к сохранённому', async () => {
    render(VIEW);
    store.set.mockResolvedValueOnce(false);
    const terminal = host.querySelector<HTMLSelectElement>('select[aria-label="Терминал"]');
    if (terminal !== null) terminal.value = 'warp';
    terminal?.dispatchEvent(new Event('change'));
    await new Promise(resolve => setTimeout(resolve));
    expect(terminal?.value).toBe('terminal');
  });

  it('редактор, которого больше нет, остаётся в списке', () => {
    render({ ...VIEW, editor: { value: 'cursor', installed: ['vscode'] } });
    const editor = host.querySelector<HTMLSelectElement>('select[aria-label="Редактор"]');
    expect(Array.from(editor?.options ?? []).map(option => option.textContent)).toEqual(['Cursor — не найден', 'VS Code', 'Нет']);
  });
});

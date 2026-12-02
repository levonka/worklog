import { DOCUMENT } from '@angular/common';
import { DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { FocusChange } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { FocusStore } from './focus-store';

type Permission = NotificationPermission | 'unsupported';

// two soft rising tones
const TONES = [
  { hz: 660, at: 0 },
  { hz: 880, at: 0.18 },
] as const;
const TONE_S = 0.16;
const VOLUME = 0.18;

/** The sound and the system notification at the end of a pomodoro or a break */
@Injectable({ providedIn: 'root' })
export class FocusSignal {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly focus = inject(FocusStore);
  private readonly worklog = inject(WorklogStore);

  private audio: AudioContext | null = null;
  readonly permission = signal<Permission>(this.currentPermission());

  constructor() {
    effect(() => {
      const change = this.focus.change();
      if (change !== null) untracked(() => this.signal(change));
    });
    // a reload in the middle of a pomodoro leaves no click on ▶ behind: any first gesture lets the end sound
    const forget = (): void => {
      this.document.removeEventListener('pointerdown', unlock, true);
      this.document.removeEventListener('keydown', unlock, true);
    };
    const unlock = (): void => {
      this.unlockSound();
      forget();
    };
    this.document.addEventListener('pointerdown', unlock, true);
    this.document.addEventListener('keydown', unlock, true);
    inject(DestroyRef).onDestroy(forget);
  }

  /** On the click that starts a pomodoro: Chrome lets sound and the permission question come only from a user's gesture */
  prepare(): void {
    this.unlockSound();
    const notification = this.window?.Notification;
    if (notification === undefined || notification.permission !== 'default') return;
    void notification.requestPermission().then(permission => this.permission.set(permission));
  }

  private signal(change: FocusChange): void {
    this.chime();
    const notification = this.window?.Notification;
    if (notification === undefined || notification.permission !== 'granted') return;
    const todo = this.worklog.state().todos.find(t => t.id === change.todoId);
    const title = change.kind === 'focus-end' ? `Помидор закончен. Перерыв ${change.longBreak ? 15 : 5} минут` : 'Перерыв закончился';
    const shown = new notification(title, { body: this.worklog.plain(todo?.text ?? ''), tag: 'worklog-focus' });
    shown.onclick = () => {
      this.window?.focus();
      shown.close();
    };
  }

  private unlockSound(): void {
    const AudioContextType = this.window?.AudioContext;
    if (AudioContextType === undefined) return;
    this.audio ??= new AudioContextType();
    if (this.audio.state === 'suspended') void this.audio.resume();
  }

  private chime(): void {
    const audio = this.audio;
    if (audio === null) return;
    if (audio.state === 'suspended') void audio.resume();
    const start = audio.currentTime;
    for (const tone of TONES) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = tone.hz;
      gain.gain.setValueAtTime(0, start + tone.at);
      gain.gain.linearRampToValueAtTime(VOLUME, start + tone.at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + tone.at + TONE_S);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start + tone.at);
      oscillator.stop(start + tone.at + TONE_S + 0.02);
    }
  }

  private currentPermission(): Permission {
    return this.window?.Notification?.permission ?? 'unsupported';
  }
}

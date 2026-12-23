/** What the mac shell (launcher/Worklog.swift) takes: the page has a bar for the title's place, drag the window, the title's double click */
type TitleBarMessage = { kind: 'bar' | 'drag' | 'zoom' };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { titleBar?: { postMessage(message: TitleBarMessage): void } } };
  }
}

function toMac(window: Window, kind: TitleBarMessage['kind']): void {
  window.webkit?.messageHandlers?.titleBar?.postMessage({ kind });
}

/** The shell hides its title only after this; before the app starts, so it comes before the end of the page's load */
export function announceTopBar(window: Window): void {
  toMac(window, 'bar');
}

/** On the bar itself or its empty stretch only: the pills' bubbles and their full-window backdrops lie inside the bar too */
export function pressTopBar(window: Window, event: MouseEvent): void {
  const { target, currentTarget, button, detail } = event;
  if (button !== 0 || !(target instanceof Element)) return;
  if (target !== currentTarget && !target.hasAttribute('data-window-drag')) return;
  toMac(window, detail === 2 ? 'zoom' : 'drag');
}

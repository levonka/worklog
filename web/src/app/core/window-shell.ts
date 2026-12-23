/** What the mac shell (launcher/Worklog.swift) takes: the page has a bar for the title's place, drag the window, the title's double click */
type TitleBarMessage = { kind: 'bar' | 'drag' | 'zoom' };

/** What the Windows shell (launcher-win/Core/TitleBarMessage.cs) takes: strings only */
interface TitleColorMessage {
  type: 'titleBar';
  color: string;
  dark: 'true' | 'false';
}

declare global {
  interface Window {
    chrome?: { webview?: { postMessage(message: TitleColorMessage): void } };
    webkit?: { messageHandlers?: { titleBar?: { postMessage(message: TitleBarMessage): void } } };
  }
}

function toMac(window: Window, kind: TitleBarMessage['kind']): void {
  window.webkit?.messageHandlers?.titleBar?.postMessage({ kind });
}

/** The shell hides its title only after this; before the app starts, so it comes before the end of the page's load */
export function announceTopBar(window: Window): void {
  toMac(window, 'bar');
  colorWindowsTitle(window);
}

/** The Windows title stays and takes the bar's colour, once the styles are there and with every change of the theme */
function colorWindowsTitle(window: Window): void {
  const webview = window.chrome?.webview;
  if (webview === undefined) return;
  const darkTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const send = (): void => {
    const color = window.getComputedStyle(window.document.documentElement).getPropertyValue('--wl-sidebar').trim();
    webview.postMessage({ type: 'titleBar', color, dark: darkTheme.matches ? 'true' : 'false' });
  };
  window.addEventListener('load', send, { once: true });
  darkTheme.addEventListener('change', send);
}

/** On the bar itself or its empty stretch only: the pills' bubbles and their full-window backdrops lie inside the bar too */
export function pressTopBar(window: Window, event: MouseEvent): void {
  const { target, currentTarget, button, detail } = event;
  if (button !== 0 || !(target instanceof Element)) return;
  if (target !== currentTarget && !target.hasAttribute('data-window-drag')) return;
  toMac(window, detail === 2 ? 'zoom' : 'drag');
}

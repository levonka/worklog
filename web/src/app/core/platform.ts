/** the window runs on Windows: its shortcuts are on Ctrl, not ⌘ */
export function isWindows(): boolean {
  return navigator.platform.startsWith('Win');
}

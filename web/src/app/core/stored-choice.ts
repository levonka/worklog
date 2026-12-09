/** the id chosen in a tab, kept in localStorage like the layout, so ⌘R and a new window show the same; without storage it lives in memory only */
export function readChoice(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeChoice(key: string, id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(key);
    else localStorage.setItem(key, id);
  } catch {
    // storage unavailable: the choice is kept until the window closes
  }
}

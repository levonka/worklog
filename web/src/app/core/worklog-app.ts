/** the page runs inside Worklog.app: the app adds this to the user agent */
export function inWorklogApp(window: Window | null): boolean {
  return window?.navigator.userAgent.includes('WorklogApp') === true;
}

/** tests of the Mac's tools (sh scripts, mode bits, symlinks, zsh) that mean nothing on a real Windows runner */
export const WIN_SKIP = process.platform === 'win32';

/** tests that touch the real Windows (Credential Manager, registry, .exe runs): only on Windows and only on request */
export const REAL_WINDOWS = process.platform === 'win32' && process.env.WORKLOG_REAL_WINDOWS === '1';
export const NOT_REAL_WINDOWS = 'трогает настоящий Windows: только на Windows с WORKLOG_REAL_WINDOWS=1';

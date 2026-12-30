/**
 * Pure, vscode-free security helpers. Kept dependency-free so they can be unit-tested
 * directly with `node` + `assert`. See docs/security-assessment-*.md for context.
 */
import * as fs from 'fs';

/**
 * Escape text for safe interpolation into HTML/SVG text nodes and double-quoted attributes.
 * Defense-in-depth behind the webview CSP — never rely on this alone.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escape a string so it can be interpolated into a RegExp source as a literal,
 * neutralizing catastrophic-backtracking payloads (CWE-1333).
 */
export function escapeRegExp(value: unknown): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when `p` exists and is a symbolic link (does not follow it). Used to refuse
 * writing/reading through a planted link (CWE-59). Any stat error → treated as "not a link".
 */
export function isSymlinkSync(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

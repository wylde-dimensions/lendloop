/**
 * Idle sign-out for admins, the logic only (components/board/admin-idle-sign-out.tsx
 * wires it to the page). Admins can see data about everyone, so an admin session
 * left open on an unattended screen ends after `limitMs` without activity. The
 * last `warnMs` of that shows a warning with a button to stay (WCAG 2.2.1 asks
 * for a warning and at least 20 seconds to extend with one simple action).
 *
 * Time is always measured from timestamps, never by counting ticks: browsers
 * slow timers in background tabs and stop them while the computer sleeps.
 */

export const ADMIN_IDLE = { limitMs: 15 * 60_000, warnMs: 60_000 } as const;

/** localStorage key that shares the latest activity between this browser's tabs. */
export const ACTIVITY_STORAGE_KEY = "lendloop:admin-last-activity";

export type IdlePhase = "active" | "warning" | "expired";

export function idlePhase(
  lastActivity: number,
  now: number,
  { limitMs, warnMs }: { limitMs: number; warnMs: number },
): { phase: IdlePhase; remainingMs: number } {
  const remainingMs = Math.max(0, lastActivity + limitMs - now);
  return {
    phase: remainingMs === 0 ? "expired" : remainingMs <= warnMs ? "warning" : "active",
    remainingMs,
  };
}

/**
 * Another tab's activity timestamp, read back from localStorage. Anything that
 * isn't a plain time from the past (or a second ahead, for rounding) is ignored,
 * so a bad or far-future value can't keep a session alive.
 */
export function parseStoredActivity(raw: string | null, now: number): number | null {
  if (raw === null || !/^\d{1,15}$/.test(raw)) return null;
  const at = Number(raw);
  return at <= now + 1000 ? at : null;
}

/**
 * Whether a tab should write its latest activity for the other tabs now: only
 * when it has newer activity than it last wrote, and at most once per `everyMs`.
 * Tabs ask on every activity event and every tick, so the last activity before
 * going idle is always shared (within `everyMs` and a tick), and every tab warns
 * and signs out at the same moment.
 */
export function shouldShareActivity(
  {
    lastActivity,
    sharedActivity,
    sharedAt,
  }: { lastActivity: number; sharedActivity: number; sharedAt: number },
  now: number,
  everyMs: number,
): boolean {
  return lastActivity > sharedActivity && now - sharedAt >= everyMs;
}

/** "0:42" */
export function formatCountdown(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

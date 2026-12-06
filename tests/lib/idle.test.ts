import { describe, expect, test } from "vitest";
import {
  ADMIN_IDLE,
  formatCountdown,
  idlePhase,
  parseStoredActivity,
  shouldShareActivity,
} from "../../lib/idle";

const MINUTE = 60_000;

describe("admin idle sign-out", () => {
  test("active for 14 minutes, a one-minute warning, then signed out at 15", () => {
    const start = 1_000_000;
    expect(idlePhase(start, start + 14 * MINUTE - 1, ADMIN_IDLE).phase).toBe("active");
    expect(idlePhase(start, start + 14 * MINUTE, ADMIN_IDLE)).toEqual({
      phase: "warning",
      remainingMs: MINUTE,
    });
    expect(idlePhase(start, start + 15 * MINUTE - 1, ADMIN_IDLE).phase).toBe("warning");
    expect(idlePhase(start, start + 15 * MINUTE, ADMIN_IDLE)).toEqual({ phase: "expired", remainingMs: 0 });
  });

  test("measures elapsed time, so a laptop waking after an hour signs out at once", () => {
    expect(idlePhase(0, 60 * MINUTE, ADMIN_IDLE).phase).toBe("expired");
  });

  test("accepts another tab's timestamp only if it's a plain time, not from the future", () => {
    const now = 5_000_000;
    expect(parseStoredActivity(String(now - 10_000), now)).toBe(now - 10_000);
    expect(parseStoredActivity(String(now + 500), now)).toBe(now + 500);
    expect(parseStoredActivity(String(now + 60 * MINUTE), now)).toBeNull();
    for (const bad of [null, "", "abc", "-5", "1e20", "12.5", " 123", "Infinity"]) {
      expect(parseStoredActivity(bad, now)).toBeNull();
    }
  });

  test("shares activity with other tabs at most every 5 seconds, but always shares the last of it", () => {
    const every = 5_000;
    // Activity at 0 went out at 0. More activity at 3 s waits out the 5 s gap...
    const state = { lastActivity: 3_000, sharedActivity: 0, sharedAt: 0 };
    expect(shouldShareActivity(state, 3_000, every)).toBe(false);
    expect(shouldShareActivity(state, 4_999, every)).toBe(false);
    // ...and goes out on the first tick after it, even though the mouse has stopped.
    expect(shouldShareActivity(state, 5_000, every)).toBe(true);
    // Nothing newer than what's in storage (from this tab or another): nothing to write.
    expect(
      shouldShareActivity({ lastActivity: 3_000, sharedActivity: 3_000, sharedAt: 0 }, 60_000, every),
    ).toBe(false);
  });

  test("formats the countdown in minutes and seconds, rounding up", () => {
    expect(formatCountdown(60_000)).toBe("1:00");
    expect(formatCountdown(42_001)).toBe("0:43");
    expect(formatCountdown(1)).toBe("0:01");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});

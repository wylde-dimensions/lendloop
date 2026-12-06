"use client";

import { useEffect, useRef, useState } from "react";
import { useClerk } from "@clerk/nextjs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  ACTIVITY_STORAGE_KEY,
  ADMIN_IDLE,
  formatCountdown,
  idlePhase,
  parseStoredActivity,
  shouldShareActivity,
  type IdlePhase,
} from "@/lib/idle";

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;
/** How often one tab tells the others it's still in use. */
const SHARE_EVERY_MS = 5_000;

/**
 * Signs an admin out after 15 minutes without activity in any of this browser's
 * LendLoop tabs, with a one-minute warning first. Mounted for admins only (see
 * BoardShell). Clerk's own session settings cover a closed browser; this covers
 * an open one left unattended. See lib/idle.ts for the timing rules.
 */
export function AdminIdleSignOut({ limits = ADMIN_IDLE }: { limits?: { limitMs: number; warnMs: number } }) {
  const clerk = useClerk();
  const { limitMs, warnMs } = limits;
  const minutes = limitMs / 60_000;
  const [status, setStatus] = useState<{ phase: IdlePhase; remainingMs: number }>({
    phase: "active",
    remainingMs: limitMs,
  });
  // Set by the effect, which owns the timer state; called from the dialog.
  const stay = useRef(() => {});
  const signOutNow = useRef(() => {});

  useEffect(() => {
    let lastActivity = Date.now();
    // The activity time last written to storage (by this tab or read from another), and when this tab wrote.
    let sharedActivity = 0;
    let sharedAt = -Infinity;
    let warning = false;
    let signingOut = false;

    const share = (force = false) => {
      const now = Date.now();
      if (!force && !shouldShareActivity({ lastActivity, sharedActivity, sharedAt }, now, SHARE_EVERY_MS))
        return;
      sharedActivity = lastActivity;
      sharedAt = now;
      try {
        localStorage.setItem(ACTIVITY_STORAGE_KEY, String(lastActivity));
      } catch {
        // Storage blocked: this tab still times out on its own.
      }
    };

    const endSession = (redirectUrl: string) => {
      if (signingOut) return;
      signingOut = true;
      clerk
        .signOut({ redirectUrl })
        // Then load the page fresh, whatever Clerk did. Its sign-out doesn't navigate when the
        // session already ended (another tab timed out first), and a full load also drops the
        // admin data this page still holds in memory.
        .then(() => window.location.replace(redirectUrl))
        // On failure (offline), the next tick tries again; the page stays covered meanwhile.
        .catch(() => {
          signingOut = false;
        });
    };

    const tick = () => {
      if (signingOut) return;
      share(); // the last activity before a pause, if it hasn't gone out yet
      const next = idlePhase(lastActivity, Date.now(), { limitMs, warnMs });
      warning = next.phase === "warning";
      // Re-render only when the phase changes, or each second of the countdown.
      setStatus((prev) =>
        prev.phase === next.phase &&
        (next.phase !== "warning" ||
          Math.ceil(prev.remainingMs / 1000) === Math.ceil(next.remainingMs / 1000))
          ? prev
          : next,
      );
      if (next.phase === "expired") endSession("/sign-in?reason=idle");
    };

    const onActivity = () => {
      // During the warning only the dialog counts, so a nudged mouse can't dismiss it unseen.
      if (warning || signingOut) return;
      lastActivity = Date.now();
      share();
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== ACTIVITY_STORAGE_KEY) return;
      const at = parseStoredActivity(event.newValue, Date.now());
      if (at !== null && at > lastActivity) {
        lastActivity = at;
        sharedActivity = Math.max(sharedActivity, at); // already in storage: don't write it back
      }
      tick(); // closes this tab's warning when another tab is in use
    };

    stay.current = () => {
      // The dialog also fires this as it closes after another tab's activity, or on sign-out.
      if (!warning || signingOut) return;
      warning = false;
      lastActivity = Date.now();
      share(true);
      tick();
    };
    signOutNow.current = () => endSession("/sign-in");

    share(true);
    const interval = window.setInterval(tick, 1000);
    for (const name of ACTIVITY_EVENTS) {
      window.addEventListener(name, onActivity, { capture: true, passive: true });
    }
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      for (const name of ACTIVITY_EVENTS) {
        window.removeEventListener(name, onActivity, { capture: true });
      }
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [clerk, limitMs, warnMs]);

  if (status.phase === "expired") {
    // Cover the page at once: the sign-out request can take a moment, or fail offline.
    return (
      <div
        role="alert"
        className="fixed inset-0 z-50 flex items-center justify-center bg-paper p-6 text-center text-sm"
      >
        Signed out after {minutes} minutes without activity.
      </div>
    );
  }

  return (
    <Dialog
      open={status.phase === "warning"}
      onClose={() => stay.current()}
      title="Still there?"
      description={`Admins are signed out after ${minutes} minutes without activity, so an unattended screen doesn't keep showing neighbors' data.`}
    >
      <p className="text-sm">
        Signing out in{" "}
        <span role="timer" className="font-semibold tabular-nums">
          {formatCountdown(status.remainingMs)}
        </span>
        .
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={() => signOutNow.current()}>
          Sign out now
        </Button>
        <Button onClick={() => stay.current()}>Stay signed in</Button>
      </div>
    </Dialog>
  );
}

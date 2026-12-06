"use client";

import { useSearchParams } from "next/navigation";
import { ADMIN_IDLE } from "@/lib/idle";

/** On the sign-in page after an idle sign-out (components/board/admin-idle-sign-out.tsx). */
export function IdleSignOutNotice() {
  const reason = useSearchParams().get("reason");
  if (reason !== "idle") return null;
  return (
    <p role="status" className="w-full max-w-sm rounded-2xl border border-line bg-surface p-4 text-sm">
      You were signed out after {ADMIN_IDLE.limitMs / 60_000} minutes without activity. Sign in again to
      continue.
    </p>
  );
}

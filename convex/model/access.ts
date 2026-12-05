import type { Doc } from "../_generated/dataModel";

/**
 * Read-access logging: who looked at other people's data.
 *
 * Admins are the only ones who see data about people other than themselves and
 * their loan partners. Convex queries can't write, so an admin read can't add a
 * row to the audit log. Instead every admin query logs one structured line,
 * which Convex log streaming carries to the log store in production (see
 * PRODUCTION.md). A repeat of the same read that Convex answers from its query
 * cache may not run the function again, so it may not log again.
 *
 * The one contact detail admins can see, an email address, is masked in lists
 * and revealed only through a mutation, which records the view in the
 * hash-chained audit log (admin.revealEmail).
 */
export function logAdminRead(viewer: Doc<"users">, view: string, rows: number): void {
  console.info(JSON.stringify({ event: "admin.read", view, actorId: viewer._id, rows }));
}

/** "a•••@example.com": enough to tell two people apart, not enough to contact them. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "•••";
  return `${email[0]}•••${email.slice(at)}`;
}

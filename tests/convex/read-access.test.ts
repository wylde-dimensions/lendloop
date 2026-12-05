import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { maskEmail } from "../../convex/model/access";
import { ADMIN, ALICE, BOB, expectAppError, freezeTime, makeAdmin, setup, signIn, type T } from "./setup";

beforeEach(() => freezeTime());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function withAdmin(t: T) {
  const alice = await signIn(t, ALICE);
  await signIn(t, BOB);
  const admin = await signIn(t, ADMIN);
  await makeAdmin(t, ADMIN.email);
  const idOf = (email: string) =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query("users")
          .withIndex("by_email", (q) => q.eq("email", email))
          .unique())!._id,
    );
  return { alice, admin, aliceId: await idOf(ALICE.email), bobId: await idOf(BOB.email) };
}

const auditEntries = (t: T) =>
  t.run(async (ctx) => await ctx.db.query("auditLog").withIndex("by_seq").collect());

describe("admin read access", () => {
  test("masks emails: a first letter and the domain, never the rest", () => {
    expect(maskEmail("alice@example.com")).toBe("a•••@example.com");
    expect(maskEmail("a+tag@sub.example.org")).toBe("a•••@sub.example.org");
    expect(maskEmail("not-an-email")).toBe("•••");
    expect(maskEmail("@example.com")).toBe("•••");
  });

  test("the People list carries only masked emails", async () => {
    const t = setup();
    const { admin } = await withAdmin(t);
    const people = await admin.query(api.admin.users, {});
    expect(people.map((p) => p.maskedEmail).sort()).toEqual([
      "a•••@example.com",
      "a•••@example.com",
      "b•••@example.com",
    ]);
    expect(JSON.stringify(people)).not.toMatch(/alice@|bob@|admin@/);
  });

  test("revealing an email returns it and records who looked at whose address", async () => {
    const t = setup();
    const { admin, aliceId } = await withAdmin(t);
    const before = (await auditEntries(t)).length;

    expect(await admin.mutation(api.admin.revealEmail, { userId: aliceId })).toBe(ALICE.email);

    const entries = await auditEntries(t);
    expect(entries).toHaveLength(before + 1);
    const entry = entries[entries.length - 1];
    expect(entry).toMatchObject({ action: "user.email_viewed", targetId: aliceId });
    const adminId = await t.run(
      async (ctx) =>
        (await ctx.db
          .query("users")
          .withIndex("by_email", (q) => q.eq("email", ADMIN.email))
          .unique())!._id,
    );
    expect(entry.actorId).toBe(adminId);
    // The entry itself holds ids only, never the address that was shown.
    expect(JSON.stringify(entry)).not.toContain(ALICE.email);
    // It joins the hash chain like every other entry.
    expect(await admin.query(api.admin.auditIntegrity, {})).toMatchObject({ intact: true });
  });

  test("only admins can reveal an email", async () => {
    const t = setup();
    const { alice, bobId } = await withAdmin(t);
    await expectAppError(alice.mutation(api.admin.revealEmail, { userId: bobId }), "FORBIDDEN");
  });

  test("revealing emails is rate limited per admin", async () => {
    const t = setup();
    const { admin, aliceId } = await withAdmin(t);
    for (let i = 0; i < 20; i++) await admin.mutation(api.admin.revealEmail, { userId: aliceId });
    await expect(admin.mutation(api.admin.revealEmail, { userId: aliceId })).rejects.toMatchObject({
      data: { kind: "RateLimited", name: "revealEmail" },
    });
  });

  test("every admin view logs who read it, and nothing personal", async () => {
    const t = setup();
    const { admin } = await withAdmin(t);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await admin.query(api.admin.listings, {});
    await admin.query(api.admin.loans, { paginationOpts: { numItems: 10, cursor: null } });
    await admin.query(api.admin.users, {});
    await admin.query(api.admin.automationHealth, {});
    await admin.query(api.admin.auditLog, {});
    await admin.query(api.admin.auditIntegrity, {});

    const reads = info.mock.calls
      .map(([line]) => JSON.parse(String(line)) as { event: string; view: string; actorId: Id<"users"> })
      .filter((line) => line.event === "admin.read");
    expect(reads.map((r) => r.view)).toEqual([
      "admin.listings",
      "admin.loans",
      "admin.users",
      "admin.automationHealth",
      "admin.auditLog",
      "admin.auditIntegrity",
    ]);
    expect(new Set(reads.map((r) => r.actorId)).size).toBe(1);
    expect(info.mock.calls.join("\n")).not.toMatch(/@example\.com/);
  });
});

# Running LendLoop in production

What I'd change before real neighbors' data goes in, with the reasoning. It assumes AWS, since that's where the rest of a B2B stack would usually live. [PRODUCTION-BRIEF.md](PRODUCTION-BRIEF.md) is the one-page version.

## Hosting

- **Convex:** Convex Cloud, a production deployment, deployed from CI with `npx convex deploy`. The typed env in `convex.config.ts` refuses a deploy that's missing a variable. If data residency or policy requires self-hosting, run the backend on **ECS Fargate** with **RDS Postgres** (`POSTGRES_URL`) and **S3** for storage, behind an ALB.
- **Next.js:** Vercel, or AWS (Amplify, or OpenNext on Lambda + CloudFront). It's stateless and holds only the Clerk keys.
- **n8n:** **ECS Fargate in queue mode**:
  - Main plus webhook processors plus workers, on **RDS Postgres** and **ElastiCache Redis**, instead of one container on SQLite.
  - Task runners stay external (sidecars), as they are here.
  - Pin the image version and upgrade deliberately; n8n 3.0 removes internal runner mode, which this setup already avoids.
- **Email:** **Amazon SES** with SPF, DKIM and DMARC on a sending subdomain. Bounce and complaint events go back into Convex so a dead address stops getting mail. Mailpit is local only.

## Network and access

- **Only the webhook path is public.** Expose just `/webhook/lendloop/*` through ALB/CloudFront with **WAF** rate rules.
- **The n8n editor is private** (VPN or SSO, never public), with n8n SSO/RBAC for operators.
- **Convex → n8n can stay on private networking** when both are self-hosted. With Convex Cloud, the HMAC signature and timestamp window are the gate.
- **Production Clerk instance** on your own domain, with MFA available. Use **Clerk Organizations** for B2B tenancy and roles. Today's single global `admin` would become per-organization roles, still enforced in Convex.
- **Admins must use a second factor:**
  - Set `LENDLOOP_ADMIN_REQUIRE_MFA=true` on the Convex deployment, turn on an authenticator app in Clerk, and add the `two_factor_enabled` claim to the session token (see README).
  - Have each admin turn on two-step verification before giving them the role. The check is per account, so whoever enrolls first owns the second factor.
  - For a fresh second factor before the riskiest actions (role changes), add Clerk's reverification as a step-up. Convex drops Clerk's per-session `fva` claim, so the check would call Clerk's API from a Convex action.
  - The app already signs admins out after 15 idle minutes in an open browser. Also set Clerk's session lifetime and inactivity timeout, which cover a closed one. They apply to everyone, so they can be longer.
- **Break-glass access** follows [EMERGENCY-ACCESS.md](EMERGENCY-ACCESS.md). The deploy key sits in Secrets Manager behind a two-person IAM role, every read alerts through CloudTrail, and it's rotated after each use.

## Secrets

- **AWS Secrets Manager** (or SSM Parameter Store) is the source. ECS injects secrets into containers at start; nothing is in images or files.
- **n8n credentials:** use n8n's external-secrets integration with Secrets Manager. Otherwise CI provisions them through the n8n API, as `n8n/bootstrap` does locally.
- **Rotation:** rotate the two signing secrets on a schedule using the `*_PREVIOUS` overlap the code already supports. Rotate `N8N_ENCRYPTION_KEY` only with a re-encrypt plan.

## Supply chain

- **Keep the local defaults:** images pinned by digest, actions by SHA, `npm ci` with install scripts off, and a one-week cooldown on Dependabot's npm and Actions updates.
- **Pull images through a private registry (ECR)** with pull-through caching and scanning (Inspector), so production never depends on Docker Hub or GHCR at deploy time.
- **Lock down outbound traffic from n8n.** Allow only SES and the Convex deployment from its security group. The task runners get no outbound access at all, as in the local compose file.
- **Generate an SBOM per release** and keep it with the build, so a newly announced vulnerability can be checked against what's actually deployed.

## Reliability

- **Close the notification dedupe window.** Move it into Convex: n8n claims an `eventId` before sending, like reminders. Or use a shared store (Redis or n8n Data Tables) with an atomic insert.
- **Alert on dead letters.** A failed notification or an open incident should page someone. Wire them to Slack or PagerDuty instead of the ops inbox alone, and alert when the outbox is backed up.
- **Paginate the overdue batch** (`hasMore` is already returned), and add an index on reminders if volume grows.
- **Backups and drills.** Convex Cloud's scheduled backups, or with self-hosted Convex, RDS automated backups with point-in-time recovery plus scheduled `npx convex export`s to an encrypted, versioned S3 bucket. Exports hold emails, so give them a retention period. CI already restores a fresh export into an empty backend on every push and checks every table and the audit chain (`npm run backup:drill`). Run the same drill against a real backup on a schedule, and time it against the recovery-time target.

## Observability

- **Datadog** for logs, metrics and alerts. Convex log streaming ships the structured JSON logs the functions already emit (`notification.delivered`, `notification.dead_lettered`, `automation.request_rejected`, `admin.read`…). Keep the `admin.read` lines as long as the audit log, since they are the record of which admin looked at what. Alert on an admin reading far more than usual. n8n logs and metrics (`N8N_METRICS=true`) go there too, through the Datadog agent on ECS.
- **Sentry** on the Next.js client and server, scrubbed of personal data.
- **CloudTrail** for every AWS API call (secret reads, IAM changes), alongside the app's own audit log.
- **Anchor the audit chain outside Convex.** The hash chain shows whether entries were edited or removed. On a schedule, write the newest entry's `seq` and `hash` to an **S3 bucket with Object Lock** (write-once), and run `admin:verifyAuditChain` against those anchors. Then even someone holding the deploy key can't rewrite or truncate the log without it showing.

## Privacy and compliance

- **Data retention:**
  - Keep n8n's error-execution retention short.
  - Purge `outbox` and `reminders` rows after a set period; keep the audit log longer, since it holds ids only.
  - Handle account deletion through Clerk's `user.deleted` webhook (verified with Svix) → erase or anonymize that user in Convex.
- **Vendor agreements:** a DPA with each processor (Clerk, Convex, AWS, Datadog, Sentry). For regulated data such as health, confirm a BAA (or equivalent) with each vendor before any of it flows. LendLoop holds none.
- **Before launch:** a security review, dependency and image scanning in CI (Dependabot, Trivy), and a penetration test of the public webhook and auth flows.

## Product polish I'd add next

- **In-app notifications and preferences:** email on or off per event, and quiet hours.
- **Pickup coordination:** a message thread per loan instead of sharing phone numbers.
- **Accessibility:** an audit (axe in CI) and Playwright end-to-end tests with Clerk testing tokens.

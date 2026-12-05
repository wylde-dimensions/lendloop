# Production brief

The short version of [PRODUCTION.md](PRODUCTION.md): what I'd change before real neighbors' data goes in, assuming an AWS-based stack. The full note has the reasoning and the details.

1. **Hosting.** Convex Cloud, or self-hosted Convex on ECS Fargate with RDS and S3 if data residency requires it. Next.js on Vercel or AWS. n8n on ECS Fargate in queue mode, with RDS Postgres and Redis. Email through Amazon SES with SPF, DKIM and DMARC.
2. **Exposure.** Only n8n's `/webhook/lendloop/*` path is public, behind WAF rate rules. The n8n editor stays behind a VPN or SSO.
3. **Identity.** A production Clerk instance on your own domain, and Clerk Organizations for per-tenant roles, still enforced in Convex. Admins must use two-step verification (`LENDLOOP_ADMIN_REQUIRE_MFA=true`), with Clerk's reverification before role changes and short admin sessions.
4. **Secrets.** AWS Secrets Manager, injected when containers start; n8n credentials through its external-secrets integration. Both signing secrets rotate on a schedule, using the overlap the code already supports.
5. **Supply chain.** Keep the pins: images by digest, actions by SHA, no install scripts. Pull images through ECR with scanning. n8n may reach only SES and Convex, and its code runners nothing at all. An SBOM for every release.
6. **Reliability.** Move the notification dedupe into Convex (n8n claims the event id before sending, as reminders already do). Page someone on dead letters and incidents. Paginate the overdue batch. Back up, and test the restores.
7. **Observability.** Datadog for the functions' structured logs (including the `admin.read` access log, kept as long as the audit log) and n8n's metrics, Sentry on Next.js (scrubbed of personal data), and CloudTrail for AWS calls. Anchor the audit log's hash chain in an S3 Object Lock bucket, so even the deploy key can't quietly rewrite its history.
8. **Privacy and compliance.** Short retention for n8n errors, the outbox and reminders. Account deletion through Clerk's signed `user.deleted` webhook. A DPA with every processor, and a BAA before any health data flows. A security review and a penetration test of the webhook and sign-in flows before launch.

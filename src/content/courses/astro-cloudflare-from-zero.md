---
title: "Astro + Cloudflare Workers From Zero (Dummy Course)"
description: "A 1-hour dummy starter course covering edge SSR, Cloudflare D1 with Drizzle, and GitHub-first authentication."
status: "published"
publishedAt: 2027-01-01T00:00:00.000Z
contentVersion: 1
media:
  coverImage: "/favicon.svg"
  teaserVideoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
pricing:
  amountIdr: 24404
  unlockSalesTarget: 69
  freeAfterDays: 90
syllabus:
  - id: "01-project-bootstrap"
    title: "Bootstrapping Astro SSR with Cloudflare cf CLI"
    timestamp: "00:00"
    durationSec: 480
    summary: "Project layout, cloudflare.config.ts bindings, and local workerd development."
    addedInVersion: 1
    videoRef: "dummy-stream-01-bootstrap"
  - id: "02-d1-drizzle-migrations"
    title: "Cloudflare D1 Schema & Drizzle Migrations"
    timestamp: "08:00"
    durationSec: 630
    summary: "Designing SQLite tables, running drizzle-kit generate, and applying migrations with cf."
    addedInVersion: 1
    videoRef: "dummy-stream-02-d1-drizzle"
  - id: "03-better-auth-github"
    title: "GitHub-Only Registration & Better Auth Sessions"
    timestamp: "18:30"
    durationSec: 750
    summary: "Per-request Worker auth factories, middleware session hydration, and secondary bindings."
    addedInVersion: 1
    videoRef: "dummy-stream-03-better-auth"
  - id: "04-handles-and-badges"
    title: "Public /@username Profiles, Flex IDs & Badges"
    timestamp: "31:00"
    durationSec: 780
    summary: "Monotonic SQLite sequences, case-preserving handles, and idempotent badge grants."
    addedInVersion: 1
    videoRef: "dummy-stream-04-handles-badges"
  - id: "05-vitest-d1-testing"
    title: "Pragmatic Vitest Integration Testing for D1"
    timestamp: "44:00"
    durationSec: 540
    summary: "Fast in-memory SQLite migration harnesses that catch schema drift in milliseconds."
    addedInVersion: 1
    videoRef: "dummy-stream-05-vitest-d1"
  - id: "06-production-deploy"
    title: "Zero-Downtime Deployments & Worker Secrets"
    timestamp: "53:00"
    durationSec: 420
    summary: "Remote D1 migrations, Resend domain authentication, and cf deploy."
    addedInVersion: 1
    videoRef: "dummy-stream-06-production-deploy"
---

## About This Dummy Course

This is a **1-hour (`60m 00s`)** placeholder curriculum created to test the **fesnuk** course catalog, timestamped syllabus, community unlock counter (`Rp24.404` · free for everyone at **69 sales** or after **90 days**), progress tracking, and lifetime patchable certificates.

### What You Can Edit Here

Add or update courses by creating Markdown files in `src/content/courses/<slug>.md`:

- Keep each lesson `id` stable once published so member progress stays attached.
- When you add new lessons later, bump `contentVersion` (e.g. `2`) and set `addedInVersion: 2` on the new lessons so existing certificate holders get a prompt to watch the new material and patch their certificate.

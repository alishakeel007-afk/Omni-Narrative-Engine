# Project instructions

Read `docs/PROJECT_HANDOVER.md` before implementing roadmap work. Preserve existing uncommitted work, legacy data and the four-stage studio; do not reset, stash, clean, commit or push without authorization. Do not modify secrets or run paid generation, production database mutations or deployments without authorization.

Production scope is English-only; preserve historical workspaces. Extend existing identity, queue and editor infrastructure. Initial automated quality evaluation is limited to face identity and shot-specific wardrobe; uncertain/unavailable evidence must not trigger automatic rejection or regeneration. Model integration must be replaceable and unavailable honestly, and creative regeneration requires user approval by default. Do not implement roadmap phases without the user's phase-specific instruction.

## Quality and preservation

Optimize unnecessary work, never essential functionality, security, reliability, maintainability, testing or generation quality. Do not ship placeholders, fabricate results, suppress meaningful errors, or make temporary hacks permanent. Do not lower resolution or important model parameters without explicit approval. Inspect each module and its callers before changing it; preserve supported behavior or replace it with an equivalent or better implementation without competing paths.

Preserve authentication and authorization, dashboard and guest workflows, scripts, character references and locking, AI direction, provider integrations, native English audio, durable queues, idempotency, concurrency, take history, continuity (reconciled with the evaluation policy), timeline editing, audio, captions, MP4 export, data, media and legacy workspace compatibility. Avoid destructive database changes or silent loss of edits.

Use strong typing, modular responsibilities, centralized configuration, validated inputs, secure boundaries, actionable errors, predictable state, concurrency protection, meaningful logs, maintainable naming and testable interfaces. Keep implementation proportional to the project's scale. User-facing packages must provide complete, responsive, accessible interactions consistent with the existing design, including useful loading, progress, empty and error states.

Keep the partner model behind a versioned, replaceable adapter; the app remains usable when it is unavailable and the partner can train independently. Verify replacement through contract tests. Control cost by reusing assets, appropriate reference selection, storyboard approval, representative sampling, caching, batching where supported, idempotency and targeted user-approved regeneration; do not trade away quality.

## Verification and completion

For every implementation package run relevant focused and affected regression tests, TypeScript compilation, and Git diff validation. Run broader build, integration, browser or worker checks when the change warrants them. Use mocked providers for routine testing; real paid generation requires authorization. Distinguish source-verified, mock-tested, locally tested, live-provider-verified and unverified behavior. Recommend reviewed Git checkpoints after substantial successful packages.

A package is complete only when essential functionality and required UI/backend integration work, existing behavior and data integrity are preserved, relevant edge cases and security are handled, required tests and TypeScript pass, no known blocking regression remains, the model boundary stays compatible, and remaining limitations are documented. Compilation alone is insufficient. Report any efficiency trade-off that affects product quality.

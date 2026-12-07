# Admin dashboard

The operational dashboard is available at `/admin`. It is read-only: loading or refreshing it does not enqueue generation, call a provider, alter a workspace, or retry a failed request.

## Access

Authorize administrators server-side with either immutable Supabase user IDs or email addresses:

```dotenv
STUDIO_ADMIN_USER_IDS=uuid-one,uuid-two
STUDIO_ADMIN_EMAILS=admin@example.com
```

A signed JWT `app_metadata.role` (or `app_metadata.roles`) containing `admin` is also accepted. Self-editable `user_metadata` is deliberately ignored. Restart the web process after changing server environment values. Authorized users see **Admin** in the authenticated header; direct navigation to `/admin` is also supported.

## Data and interpretation

The dashboard reads the existing `FilmWorkspace` and `FilmSceneJob` records. It reports:

- queue status, kind, target, phase, provider, attempts, end-to-end latency, failures and uncertain outcomes;
- stored storyboards, independent videos, selections, evaluations and exports;
- separate face-identity and shot-specific wardrobe verdicts, score coverage, model/policy versions and evaluation latency;
- failed shot evaluations, story reviews and render operations in the operation log;
- provider-reported cost, credits, token usage and execution time when those fields exist in durable records.

Similarity is not labelled as accuracy. Unavailable, uncertain and not-applicable evidence is not converted to a mismatch. Success rate excludes cancelled and stale requests; uncertain provider submissions remain failure/attention outcomes until reconciled.

Provider balances and unreported charges cannot be derived from existing jobs. The dashboard says **Unavailable** rather than treating absent billing metadata as zero. Connecting a provider billing endpoint requires a separate server-side adapter and authorization appropriate to that provider.

The most recent 2,000 generation jobs are loaded for request-level inspection. The dashboard displays the database total and visibly labels the detail view when this cap truncates history. Workspace/evaluation/media totals are computed from all loaded workspaces.


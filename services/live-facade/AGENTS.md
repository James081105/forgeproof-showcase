# ForgeProof Agent Rules

## Truth boundary

- Never turn a planning assumption into an implementation claim.
- Never label Fixture data as live or recorded actual data.
- Never generate user feedback, timestamps, costs, model IDs or pass results.
- EvoForge owns runtime facts; BPP owns compiled evidence; ForgeProof projects but does not invent.

## Write ownership

- Work in an isolated branch and worktree for every Writer task.
- A task may edit only its declared `writeScope`.
- Root configuration, shared schemas, route registration and lockfiles belong to the Integration Owner.
- Do not push directly to `main`.
- Do not rebase, squash, rewrite authorship or force-push source histories.

## Agent limits

- A Codex node may create at most three direct child agents.
- The global scheduler may create at most 500 logical tasks.
- Codex tasks use the configured `gpt-5.6-sol` model.
- Claude CLI tasks use only a capability-probed private `step-explore` profile.
- Do not claim 500 simultaneous model requests without a valid overlap report.

## Required task output

Every task records its base SHA, provider, reported model, files read, files changed, commands, test results, evidence paths, risks, timestamps and output hash.

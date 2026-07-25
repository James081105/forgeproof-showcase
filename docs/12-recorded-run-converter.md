# Recorded actual run converter

`RecordedActualRunSource` consumes immutable bundles. The production converter is the
only repository path that writes such a bundle from EvoForge evidence:

```powershell
node --import tsx packages/evo-adapter/src/recorded-bundle-cli.ts `
  --evo-run-root E:\path\to\evoforge-run `
  --output-root E:\path\to\forgeproof-recorded-bundle `
  --evoforge-revision 40_CHAR_COMPLETION_SHA `
  --forgeproof-revision 40_CHAR_FORGEPROOF_SHA `
  --requirement-title "EXACT SOURCE CARD TITLE LINE" `
  --style-reference "REAL SOURCE STYLE REFERENCE"
```

The EvoForge run root must contain all of the following before conversion starts:

- `completion-result.json`, `completion/events.jsonl`, its external commitment, and
  every byte-backed completion artifact;
- `inputs/requirement-card.txt`, preserved in full without truncation and committed by
  `completion/artifacts/source-lock.json`. When it exceeds 100 Unicode code points,
  `--requirement-title` is required and must exactly match a non-empty line in that
  committed card;
- a 1..200 Unicode-code-point style reference. The preferred source is
  `inputs/style-reference.txt` committed by `source-lock.style_reference`. If EvoForge
  did not capture one, conversion remains fail-closed unless the operator supplies a
  real, named source value through `--style-reference`. This value is recorded as
  `EXPLICIT_CONVERTER_INPUT`; it does not claim that EvoForge consumed it at runtime;
- a terminal, sealed long-run directory with metadata, raw events, raw metrics,
  checkpoint, and report. Production `ACTUAL` input must span at least 60 minutes;
- for `ACCEPT`, a TerminalRecord whose final HTML, final render, final verification,
  final round checkpoint candidate, and final regression evaluator candidate all
  resolve to the same bytes and SHA-256.

The converter recalculates the EvoForge completion event chain, long-run event and
metric chains, seals, report totals, requirement hash, budget ledger entries, artifact
hashes, normalized ForgeProof event chain, Schema validation, semantic validation,
causal validation, Manifest SHA, and bundle SHA. It does not trust `allPass`,
`computed_pass`, or a terminal reference without the underlying files.

Output is written to a staging directory and renamed only after every Gate passes.
An existing output path is never overwritten. `TEST_FIXTURE` input is rejected by the
CLI; the library exposes a test-only opt-in and permanently labels its bundle
`TEST_FIXTURE`.

Consumer configuration uses the exact values printed by the CLI:

```powershell
$env:FORGEPROOF_RUN_SOURCE='recorded'
$env:FORGEPROOF_RECORDED_BUNDLE_ROOT='E:\path\to\forgeproof-recorded-bundle'
$env:FORGEPROOF_RECORDED_BUNDLE_SHA256='64_CHAR_SHA256_FROM_CLI'
```

The complete card bytes, style bytes, EvoForge source lock, and a projection record are
copied into the run and committed as Manifest artifacts/events. The short Manifest
card is therefore display metadata, while the complete source remains independently
hash-verifiable. Candidate HTML or screenshots are never accepted as style provenance.

The converter deliberately rejects a run when source evidence or explicit inputs
cannot populate the frozen ForgeProof contract. It never truncates a requirement,
silently invents a style, fills missing cost/recovery facts, promotes fixture data, or
treats a stale final HTML reference as the repaired candidate.

# NON_COMPETITION_E2E_EVIDENCE

The PNG files in `non-competition/` are Playwright UI regression evidence for the Phase A
`OFFLINE_FIXTURE` composition only. They are not live EvoForge output, recorded actual-run
evidence, user feedback, or competition evidence.

Standard CI writes successful-run screenshots only as ignored Playwright attachments. It never
overwrites these tracked files. Set `FORGEPROOF_E2E_UPDATE_EVIDENCE=1` explicitly to refresh the
same named desktop and mobile references. Functional assertions remain the pass/fail source.

---
description: Show how AxioRank is governing this Grok session.
---

Summarize the AxioRank governance state for this workspace.

1. Confirm the guard is active: this plugin's `hooks/hooks.json` runs the AxioRank guard on
   every `PreToolUse`. Local blocking runs offline with no account.
2. Report whether central reporting is on: it is when `AXIORANK_API_KEY` is set. If set,
   sessions appear at https://www.axiorank.com/coding-sessions and are sealed at the end. If
   not set, the guard still blocks locally; only the central audit and the seal are off.
3. If a seal file exists under `.axiorank/`, read its `toolCallCount`, `blockedCount`, and
   `signalCategories` and report them. Offer to run `/axiorank:verify-seal`.
4. Briefly state what the guard blocks: destructive commands, secret exfiltration,
   prompt-injected tool results, and risky egress. Local blocking is free; the signed Coding
   Session Seal is a Team-plan feature.

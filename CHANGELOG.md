# Changelog

## 0.1.0

Initial release of the AxioRank plugin for Grok Build.

- Governs Grok through lifecycle hooks (`PreToolUse`, `PostToolUse`, `Stop`).
- Blocks destructive commands, secret exfiltration, and prompt-injected tool results
  locally and offline, with no account or API key.
- Bundles `@axiorank/coding-guard` as a vendored zero-dependency binary at
  `bin/guard.mjs`, driven with `--agent grok`.
- Registers AxioRank's remote MCP server in `.mcp.json` (public discovery keyless; full
  governance tools with `AXIORANK_API_KEY`).
- Ships a `coding-guard` skill and the `/axiorank:governance` and `/axiorank:verify-seal`
  commands.
- Reports sessions centrally and mints a signed Coding Session Seal when
  `AXIORANK_API_KEY` is set.

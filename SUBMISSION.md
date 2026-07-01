# Publishing to the Grok Build Plugin Marketplace

This plugin is distributed through the open catalog at
[`xai-org/plugin-marketplace`](https://github.com/xai-org/plugin-marketplace) as a remote
source pinned to a commit SHA of this repository.

## Steps

1. Push this repository to `https://github.com/AxioRank/grok-plugin` and note the commit
   SHA to pin:

   ```bash
   git ls-remote https://github.com/AxioRank/grok-plugin.git HEAD
   ```

2. Fork `xai-org/plugin-marketplace` and add one entry to `.grok-plugin/marketplace.json`:

   ```json
   {
     "name": "axiorank",
     "description": "Zero-Trust security for your Grok coding agent. Block destructive commands, secret exfiltration, and prompt-injected tool results locally and offline, then govern outbound tool calls through the AxioRank MCP server.",
     "category": "security",
     "source": {
       "source": "url",
       "url": "https://github.com/AxioRank/grok-plugin.git",
       "sha": "<full 40-char commit sha>"
     },
     "homepage": "https://www.axiorank.com/coding-agent-security",
     "keywords": ["axiorank", "security", "guardrails", "prompt injection", "secret scanning", "agent security", "mcp"],
     "domains": ["axiorank.com"]
   }
   ```

3. Regenerate the component index and validate, exactly as CI does:

   ```bash
   python3 scripts/generate-plugin-index.py
   python3 scripts/validate-catalog.py
   python3 scripts/generate-plugin-index.py --check
   ```

4. Commit the regenerated `.grok-plugin/plugin-index.json` and open a pull request.

## Self-install (no marketplace PR needed)

Users can also add this repository directly as a marketplace, since it ships its own
`.grok-plugin/marketplace.json`:

```bash
grok plugin marketplace add AxioRank/grok-plugin
grok plugin install axiorank --trust
```

## Security posture (for reviewers)

- Local blocking runs offline with no account. The vendored `bin/guard.mjs` is a single
  self-contained ESM file built from `@axiorank/coding-guard`; there is no `postinstall`,
  no `curl | bash`, and no remote code download or execution.
- The guard inspects the tool call the agent is about to run so it can block a leak. It
  does not read `~/.ssh`, `.env`, tokens, or environment variables for exfiltration, and it
  redacts secret material before recording anything.
- Network egress: none unless `AXIORANK_API_KEY` is set, in which case redacted call
  metadata is sent to the workspace's AxioRank endpoint (`app.axiorank.com`) for the audit
  trail and seal. The registered MCP server is opt-in and reached only when Grok invokes it.

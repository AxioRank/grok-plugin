#!/usr/bin/env sh
# AxioRank coding-guard shim for the Grok Build plugin.
#
# Grok invokes this on each tool-call lifecycle event (PreToolUse / PostToolUse /
# Stop) and pipes the event JSON on stdin. Grok reads the Claude Code plugin and hook
# format, so CLAUDE_PLUGIN_ROOT points at the installed plugin root; we fall back to
# PLUGIN_ROOT and finally to the script's own location so the guard finds its vendored
# binary no matter how the host sets the root.
#
# We hand the event to the AxioRank guard with --agent grok; the guard scores the action
# with the bundled zero-dependency detection engine and writes the verdict on stdout in a
# shape Grok honors (a { "decision": "deny" } plus the Claude Code hookSpecificOutput
# shape Grok also reads). Prefer the vendored binary (offline, zero deps, just needs
# node); fall back to the published npm package. Fail-open: any error exits 0 so a hiccup
# never wedges Grok.
DIR="${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}}"
if [ -f "$DIR/bin/guard.mjs" ]; then
  exec node "$DIR/bin/guard.mjs" --agent grok
fi
exec npx -y @axiorank/coding-guard --agent grok

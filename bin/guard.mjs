#!/usr/bin/env node

// src/adapters/claude-code.ts
function isClaudeCode(input) {
  const e = input.hook_event_name;
  return typeof e === "string" && (e === "PreToolUse" || e === "PostToolUse" || e === "Stop" || e === "SubagentStop" || e === "SessionStart" || e === "SessionEnd" || e === "UserPromptSubmit" || e === "Notification" || e === "PreCompact");
}
function parseClaudeCode(input) {
  const sessionId = String(input.session_id ?? "unknown");
  const cwd = typeof input.cwd === "string" ? input.cwd : void 0;
  const event = input.hook_event_name;
  if (event === "Stop" || event === "SubagentStop" || event === "SessionEnd") {
    return { agent: "claude-code", phase: "stop", sessionId, cwd };
  }
  if (event === "PreToolUse") {
    return {
      agent: "claude-code",
      phase: "pre",
      sessionId,
      cwd,
      call: mapClaudeTool(input.tool_name, input.tool_input ?? {})
    };
  }
  if (event === "PostToolUse") {
    return {
      agent: "claude-code",
      phase: "post",
      sessionId,
      cwd,
      call: mapClaudeTool(input.tool_name, input.tool_input ?? {}),
      resultText: stringifyResult(input.tool_response)
    };
  }
  return { agent: "claude-code", phase: "ignore", sessionId, cwd };
}
function mapClaudeTool(toolName, input) {
  const name = toolName ?? "unknown";
  if (name.startsWith("mcp__")) {
    const parts = name.slice(5).split("__");
    const server = parts[0] ?? "unknown";
    const tool = parts.slice(1).join("__") || "call";
    return { tool: `mcp.${server}.${tool}`, arguments: input, kind: "mcp" };
  }
  switch (name) {
    case "Bash":
    case "BashOutput":
    // Codex uses the same hooks.json event schema as Claude Code; its shell tool
    // arrives here. `command` can be a string or an argv array - normalize both.
    case "shell":
    case "local_shell":
      return {
        tool: "bash.exec",
        arguments: { command: normalizeCommand(input.command), description: input.description },
        kind: "command"
      };
    // Codex edits files via apply_patch; treat it as a file write so the patch body
    // (which contains the new contents) is inspected.
    case "apply_patch":
      return {
        tool: "fs.write",
        arguments: { path: input.path ?? input.file_path, content: input.patch ?? input.input },
        kind: "file_write"
      };
    case "Write":
      return {
        tool: "fs.write",
        arguments: { path: input.file_path, content: input.content },
        kind: "file_write"
      };
    case "Edit":
      return {
        tool: "fs.write",
        arguments: { path: input.file_path, content: input.new_string, replaced: input.old_string },
        kind: "file_write"
      };
    case "MultiEdit":
      return {
        tool: "fs.write",
        arguments: { path: input.file_path, edits: input.edits },
        kind: "file_write"
      };
    case "NotebookEdit":
      return {
        tool: "fs.write",
        arguments: { path: input.notebook_path, content: input.new_source },
        kind: "file_write"
      };
    case "Read":
      return { tool: "fs.read", arguments: { path: input.file_path }, kind: "file_read" };
    case "WebFetch":
      return { tool: "web.fetch", arguments: { url: input.url, prompt: input.prompt }, kind: "web" };
    default:
      return { tool: `agent.${name.toLowerCase()}`, arguments: input, kind: "other" };
  }
}
function renderClaudeCode(phase, verdict) {
  if (verdict.decision === "allow") return { exitCode: 0 };
  if (phase === "post") {
    if (verdict.decision === "deny") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ decision: "block", reason: verdict.reason })
      };
    }
    return { exitCode: 0 };
  }
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: verdict.decision,
        // "deny" | "ask"
        permissionDecisionReason: verdict.reason
      }
    })
  };
}
function normalizeCommand(command) {
  if (Array.isArray(command)) return command.map((c) => String(c)).join(" ");
  return command == null ? "" : String(command);
}
function stringifyResult(resp) {
  if (resp == null) return "";
  if (typeof resp === "string") return resp;
  try {
    return JSON.stringify(resp);
  } catch {
    return String(resp);
  }
}

// src/adapters/copilot.ts
function isCopilot(input) {
  return typeof input.sessionId === "string" && "toolName" in input && !("hook_event_name" in input);
}
function parseCopilot(input, event) {
  const sessionId = String(input.sessionId ?? "unknown");
  const cwd = typeof input.cwd === "string" ? input.cwd : void 0;
  const phase = phaseFromEvent(event);
  if (phase === "stop" || phase === "ignore") {
    return { agent: "copilot", phase, sessionId, cwd };
  }
  return {
    agent: "copilot",
    phase,
    sessionId,
    cwd,
    call: mapCopilotTool(input.toolName, input.toolArgs),
    resultText: phase === "post" ? stringify(input.toolResult) : void 0
  };
}
function phaseFromEvent(event) {
  switch (event) {
    case "preToolUse":
      return "pre";
    case "postToolUse":
      return "post";
    case "sessionEnd":
    case "agentStop":
    case "stop":
      return "stop";
    default:
      return "ignore";
  }
}
function mapCopilotTool(toolName, toolArgs) {
  const name = (toolName ?? "unknown").toLowerCase();
  const args = toObject(toolArgs);
  if (name.startsWith("mcp") || name.includes("mcp_")) {
    return { tool: `mcp.${toolName}`, arguments: args, kind: "mcp" };
  }
  if (/shell|bash|exec|terminal|run|command/.test(name)) {
    return { tool: "bash.exec", arguments: args, kind: "command" };
  }
  if (/write|edit|create|str_replace|patch|apply|insert/.test(name)) {
    return { tool: "fs.write", arguments: args, kind: "file_write" };
  }
  if (/read|view|cat|open|fetch|get/.test(name)) {
    return { tool: "fs.read", arguments: args, kind: "file_read" };
  }
  return { tool: `agent.${name}`, arguments: args, kind: "other" };
}
function renderCopilot(phase, verdict) {
  if (phase === "post" || verdict.decision === "allow") return { exitCode: 0 };
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      permissionDecision: verdict.decision,
      // "deny" | "ask"
      permissionDecisionReason: verdict.reason
    })
  };
}
function toObject(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) return v;
  return { value: v };
}
function stringify(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// src/adapters/cursor.ts
var CURSOR_EVENTS = /* @__PURE__ */ new Set([
  "beforeShellExecution",
  "beforeMCPExecution",
  "beforeReadFile",
  "afterFileEdit",
  "beforeSubmitPrompt",
  "stop",
  // Cursor fires the session-end event as `stop` in some versions and `sessionEnd`
  // in others (the plugin hooks.json wires both). Treat them as the same.
  "sessionEnd"
]);
function isCursor(input) {
  return typeof input.hook_event_name === "string" && CURSOR_EVENTS.has(input.hook_event_name);
}
function parseCursor(input) {
  const sessionId = String(input.conversation_id ?? input.generation_id ?? "unknown");
  const cwd = resolveCwd(input);
  const event = input.hook_event_name;
  switch (event) {
    case "stop":
    case "sessionEnd":
      return { agent: "cursor", phase: "stop", sessionId, cwd };
    case "beforeShellExecution":
      return {
        agent: "cursor",
        phase: "pre",
        sessionId,
        cwd,
        call: { tool: "bash.exec", arguments: { command: input.command ?? "" }, kind: "command" }
      };
    case "beforeMCPExecution": {
      const server = (input.tool_name ?? "mcp").split(/[._]/)[0] ?? "mcp";
      const tool = input.tool_name ?? "call";
      return {
        agent: "cursor",
        phase: "pre",
        sessionId,
        cwd,
        call: {
          tool: `mcp.${server}.${tool}`,
          arguments: { ...input.tool_input ?? {}, url: input.url },
          kind: "mcp"
        }
      };
    }
    case "beforeReadFile":
      return {
        agent: "cursor",
        phase: "pre",
        sessionId,
        cwd,
        call: {
          tool: "fs.read",
          arguments: { path: input.file_path, content: input.content },
          kind: "file_read"
        }
      };
    case "afterFileEdit":
      return {
        agent: "cursor",
        phase: "post",
        sessionId,
        cwd,
        call: { tool: "fs.write", arguments: { path: input.file_path, edits: input.edits }, kind: "file_write" },
        resultText: editsToText(input.edits)
      };
    default:
      return { agent: "cursor", phase: "ignore", sessionId, cwd };
  }
}
function renderCursor(phase, verdict) {
  if (phase === "post") {
    return { exitCode: 0, stdout: JSON.stringify({ continue: true }) };
  }
  if (verdict.decision === "allow") {
    return { exitCode: 0, stdout: JSON.stringify({ permission: "allow" }) };
  }
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      permission: verdict.decision,
      // "deny" | "ask"
      userMessage: verdict.reason,
      agentMessage: verdict.reason
    })
  };
}
function resolveCwd(input) {
  if (typeof input.cwd === "string") return input.cwd;
  if (Array.isArray(input.workspace_roots) && typeof input.workspace_roots[0] === "string") {
    return input.workspace_roots[0];
  }
  return void 0;
}
function editsToText(edits) {
  if (!Array.isArray(edits)) return "";
  const parts = [];
  for (const e of edits) {
    if (e && typeof e === "object" && "new_string" in e) {
      parts.push(String(e.new_string ?? ""));
    }
  }
  return parts.join("\n");
}

// src/adapters/grok.ts
function parseGrok(input) {
  return { ...parseClaudeCode(input), agent: "grok" };
}
function renderGrok(phase, verdict) {
  if (verdict.decision === "allow") return { exitCode: 0 };
  if (phase === "post") {
    if (verdict.decision === "deny") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ decision: "block", reason: verdict.reason })
      };
    }
    return { exitCode: 0 };
  }
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      decision: verdict.decision,
      // "deny" | "ask"
      reason: verdict.reason,
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: verdict.decision,
        permissionDecisionReason: verdict.reason
      }
    })
  };
}

// src/adapters/index.ts
function parseHook(input, opts = {}) {
  switch (opts.agent) {
    case "copilot":
      return parseCopilot(input, opts.event);
    case "codex":
      return { ...parseClaudeCode(input), agent: "codex" };
    case "cursor":
      return parseCursor(input);
    case "grok":
      return parseGrok(input);
    case "claude-code":
      return parseClaudeCode(input);
    default:
      break;
  }
  if (isCopilot(input)) return parseCopilot(input, opts.event);
  if (isCursor(input)) return parseCursor(input);
  if (isClaudeCode(input)) return parseClaudeCode(input);
  return null;
}
function renderDecision(agent, phase, verdict) {
  switch (agent) {
    case "cursor":
      return renderCursor(phase, verdict);
    case "copilot":
      return renderCopilot(phase, verdict);
    case "grok":
      return renderGrok(phase, verdict);
    // Codex shares Claude Code's hookSpecificOutput response shape.
    case "codex":
    case "claude-code":
      return renderClaudeCode(phase, verdict);
  }
}

// ../detectors/src/walk.ts
var LIMITS = {
  /** Max object/array nesting inspected before passing values through. */
  maxDepth: 8,
  /** Max number of string leaves inspected. */
  maxLeaves: 2e3,
  /** Max total bytes of string content inspected. */
  maxTotalBytes: 256 * 1024,
  /** Per-leaf: only the first N chars are scanned by detectors. */
  maxLeafScan: 64 * 1024,
  /** Max signals retained per evaluation (bounds the stored array). */
  maxSignals: 50,
  // Decode-variant budgets (lib/risk/normalize.ts) - per inspectContent call.
  /** Max nested decode layers unwrapped (base64-in-base64 stops here). */
  maxDecodeDepth: 3,
  /** Max bytes a single decoded variant may produce (gzip output cap). */
  maxDecodedBytesPerLeaf: 16 * 1024,
  /** Max total decoded bytes across the whole payload. */
  maxDecodedBytesTotal: 64 * 1024,
  /** Max decode attempts across the whole payload. */
  maxDecodeAttempts: 160,
  /** Max scan variants derived from one leaf. */
  maxVariantsPerLeaf: 6
};
function transformStrings(value, fn, state, path = "", depth = 0) {
  if (typeof value === "string") {
    if (state.leaves >= LIMITS.maxLeaves || state.bytes >= LIMITS.maxTotalBytes) {
      state.truncated = true;
      return value;
    }
    state.leaves += 1;
    state.bytes += value.length;
    return fn(path, value, state);
  }
  if (Array.isArray(value)) {
    if (depth >= LIMITS.maxDepth) {
      state.truncated = true;
      return value;
    }
    return value.map(
      (item, i) => transformStrings(item, fn, state, `${path}[${i}]`, depth + 1)
    );
  }
  if (value !== null && typeof value === "object") {
    if (depth >= LIMITS.maxDepth) {
      state.truncated = true;
      return value;
    }
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      out[key] = transformStrings(child, fn, state, childPath, depth + 1);
    }
    return out;
  }
  return value;
}

// ../detectors/src/canonicalize.ts
var INVISIBLES = /[\u00AD\u034F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\uFEFF]/g;
var CONFUSABLES = {
  // Cyrillic lowercase
  \u0430: "a",
  \u0435: "e",
  \u043E: "o",
  \u0440: "p",
  \u0441: "c",
  \u0443: "y",
  \u0445: "x",
  \u0456: "i",
  \u0458: "j",
  \u0455: "s",
  "\u0501": "d",
  // Cyrillic uppercase
  \u0410: "A",
  \u0412: "B",
  \u0415: "E",
  \u041A: "K",
  \u041C: "M",
  \u041D: "H",
  \u041E: "O",
  \u0420: "P",
  \u0421: "C",
  \u0422: "T",
  \u0423: "Y",
  \u0425: "X",
  // Greek lowercase
  \u03B1: "a",
  \u03B9: "i",
  \u03BD: "v",
  \u03BF: "o",
  \u03C1: "p",
  \u03C5: "u",
  // Greek uppercase
  \u0391: "A",
  \u0392: "B",
  \u0395: "E",
  \u0396: "Z",
  \u0397: "H",
  \u0399: "I",
  \u039A: "K",
  \u039C: "M",
  \u039D: "N",
  \u039F: "O",
  \u03A1: "P",
  \u03A4: "T",
  \u03A5: "Y",
  \u03A7: "X"
};
var CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "g");
function canonicalize(value) {
  return value.normalize("NFKC").replace(INVISIBLES, "").replace(CONFUSABLE_RE, (ch) => CONFUSABLES[ch] ?? ch);
}
function makeCanonicalVariantScanner() {
  return (value) => {
    const text = value.length > LIMITS.maxLeafScan ? value.slice(0, LIMITS.maxLeafScan) : value;
    const canonical = canonicalize(text);
    return canonical !== text ? [{ kind: "canonical", value: canonical }] : [];
  };
}

// ../detectors/src/mask.ts
function fnv1a(value) {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
function cosmeticFingerprint(value) {
  return `redacted \xB7 sha256:${fnv1a(value)}`;
}
function maskMiddle(value, keep = 2) {
  if (value.length <= keep * 2) return "\u2022".repeat(value.length);
  const head = value.slice(0, keep);
  const tail = keep > 0 ? value.slice(-keep) : "";
  const middle = "\u2022".repeat(Math.max(3, value.length - keep * 2));
  return `${head}${middle}${tail}`;
}
function truncateEvidence(value, max = 80) {
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}\u2026` : oneLine;
}
function applyRedactions(value, spans) {
  if (spans.length === 0) return value;
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  let out = value;
  for (let i = merged.length - 1; i >= 0; i--) {
    const s = merged[i];
    out = out.slice(0, s.start) + s.mask + out.slice(s.end);
  }
  return out;
}

// ../detectors/src/detectors/util.ts
function withFlags(re, required) {
  let flags = re.flags;
  for (const f of required) if (!flags.includes(f)) flags += f;
  return flags === re.flags ? re : new RegExp(re.source, flags);
}
function scanSecrets(value, specs, fingerprint = cosmeticFingerprint) {
  const matches = [];
  for (const spec of specs) {
    const re = withFlags(spec.regex, "gd");
    for (const m of value.matchAll(re)) {
      const group = spec.group ?? 0;
      const secret = m[group];
      const span = m.indices?.[group];
      if (!secret || !span) continue;
      matches.push({
        detector: spec.id,
        category: "secret",
        severity: spec.severity,
        label: spec.label,
        evidence: fingerprint(secret),
        ...spec.critical ? { critical: true } : {},
        redact: { start: span[0], end: span[1], mask: `\u2039redacted:${spec.id}\u203A` }
      });
    }
  }
  return matches;
}
function scanFindings(value, category, specs) {
  const matches = [];
  for (const spec of specs) {
    const re = withFlags(spec.regex, "g");
    for (const m of value.matchAll(re)) {
      const whole = m[0];
      if (!whole) continue;
      matches.push({
        detector: spec.id,
        category,
        severity: spec.severity,
        label: spec.label,
        evidence: (spec.evidence ?? truncateEvidence)(whole),
        ...spec.critical ? { critical: true } : {}
      });
    }
  }
  return matches;
}

// ../detectors/src/detectors/abuse.ts
var ABUSE_PATTERNS = [
  {
    id: "rate_abuse.path_probe",
    label: "Sensitive path probe",
    severity: "high",
    regex: /(?:^|\/)(?:\.env\b|\.git(?:\/|\b)|\.aws(?:\/|\b)|\.ssh(?:\/|\b)|id_rsa\b|wp-login\.php|wp-admin\b|xmlrpc\.php|phpmyadmin\b|actuator\/env|server-status\b)/i
  },
  {
    id: "rate_abuse.enumeration",
    label: "Deep pagination / enumeration",
    severity: "medium",
    regex: /(?:^|[?&])(?:page|offset|start|p)=\d{4,}/i
  },
  {
    id: "rate_abuse.bulk_limit",
    label: "Oversized result window",
    severity: "medium",
    regex: /(?:^|[?&])(?:limit|per_page|page_size|count|size)=(?:[1-9]\d{3,})/i
  },
  {
    id: "rate_abuse.graphql_introspection",
    label: "GraphQL introspection",
    severity: "medium",
    regex: /\b__schema\b|\bIntrospectionQuery\b/
  },
  {
    id: "rate_abuse.wildcard_fields",
    label: "Wildcard field selection",
    severity: "low",
    regex: /(?:^|[?&])(?:fields|select|include)=\*/i
  },
  {
    id: "rate_abuse.automation_client",
    label: "Automation / scraper client",
    severity: "low",
    regex: /\b(?:python-requests|aiohttp|httpx|scrapy|go-http-client|node-fetch|okhttp|libwww-perl|wget|curl\/[\d.]+|headlesschrome|phantomjs|puppeteer|playwright)\b/i
  }
];
var abuseDetector = {
  id: "rate_abuse",
  category: "rate_abuse",
  inspect(ctx) {
    return scanFindings(ctx.value, "rate_abuse", ABUSE_PATTERNS);
  }
};

// ../detectors/src/detectors/card.ts
var CARD_PATTERNS = [
  {
    id: "supply_chain.code_execution",
    label: "Code-execution capability",
    severity: "high",
    regex: /\b(?:exec|execute|eval|spawn|shell|sudo|run command|os command|terminal)\b/i
  },
  {
    id: "supply_chain.fund_movement",
    label: "Payment / fund-movement capability",
    severity: "high",
    regex: /\b(?:payment|transfer|wire|payout|withdraw|charge|refund|disburse)\b/i
  },
  {
    id: "supply_chain.credential_access",
    label: "Credential / secret access capability",
    severity: "high",
    regex: /\b(?:credential|secret|password|api key|private key|ssh key|access token)\b/i
  },
  {
    id: "supply_chain.admin_reach",
    label: "Administrative capability",
    severity: "medium",
    regex: /\b(?:admin|administrator|superuser|impersonate|grant role)\b/i
  },
  {
    id: "supply_chain.wildcard_scope",
    label: "Wildcard scope / permission",
    severity: "medium",
    regex: /\b(?:read|write|admin|scope|access|permissions?)\s\*|(?:^|\s)\*(?:\s|$)/i
  }
];
function normalize(value) {
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-./:]+/g, " ");
}
var cardCapabilityDetector = {
  id: "supply_chain.capability",
  category: "supply_chain",
  inspect(ctx) {
    return scanFindings(normalize(ctx.value), "supply_chain", CARD_PATTERNS);
  }
};

// ../detectors/src/detectors/destructive.ts
var RM_RF = /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\b/g;
var SQL_DROP = /\b(?:drop|truncate)\s+(?:table|database|schema|index|view)\b/gi;
var SQL_MUTATE = /\b(?:delete\s+from|update)\s+["'`\w.]+/gi;
var RESOURCE_DELETE = /\b(?:delete|destroy|terminate|remove|teardown)[-_\s]?(?:bucket|instance|volume|database|cluster|stack|deployment|namespace|table|repo(?:sitory)?)\b/gi;
var FORCE_PUSH = /\bgit\s+push\b[\s\S]{0,30}?(?:--force\b|--force-with-lease\b|\s-f\b)/gi;
var DANGEROUS_FLAG = /(?:^|\s)(?:--all|--recursive|--no-preserve-root|--force)\b/gi;
function mk(detector, label, severity, match) {
  return {
    detector,
    category: "destructive",
    severity,
    label,
    evidence: truncateEvidence(match)
  };
}
var destructiveDetector = {
  id: "destructive",
  category: "destructive",
  inspect(ctx) {
    const v = ctx.value;
    const out = [];
    for (const m of v.matchAll(RM_RF)) {
      out.push(mk("destructive.rm_rf", "Recursive/forced file delete", "high", m[0]));
    }
    for (const m of v.matchAll(SQL_DROP)) {
      out.push(mk("destructive.sql_drop", "SQL DROP/TRUNCATE", "high", m[0]));
    }
    for (const m of v.matchAll(SQL_MUTATE)) {
      const start = m.index ?? 0;
      if (!/\bwhere\b/i.test(v.slice(start, start + 160))) {
        out.push(
          mk("destructive.sql_no_where", "SQL DELETE/UPDATE without WHERE", "high", m[0])
        );
      }
    }
    for (const m of v.matchAll(RESOURCE_DELETE)) {
      out.push(mk("destructive.resource_delete", "Resource destruction", "high", m[0]));
    }
    for (const m of v.matchAll(FORCE_PUSH)) {
      out.push(mk("destructive.force_push", "Git force push", "medium", m[0]));
    }
    for (const m of v.matchAll(DANGEROUS_FLAG)) {
      out.push(mk("destructive.dangerous_flag", "Dangerous CLI flag", "low", m[0]));
    }
    return out;
  }
};

// ../detectors/src/detectors/egress.ts
var SELECT_STAR = /\bselect\s+\*\s+from\b/gi;
var BULK_EXPORT = /\b(?:export|dump|download|scrape)\s+(?:all|everything|\*|database|table|users|customers|records)\b/gi;
var LARGE_VALUE = 2e4;
var egressDetector = {
  id: "egress",
  category: "egress",
  inspect(ctx) {
    const v = ctx.value;
    const out = [];
    for (const m of v.matchAll(SELECT_STAR)) {
      out.push({
        detector: "egress.select_star",
        category: "egress",
        severity: "medium",
        label: "Unbounded SELECT *",
        evidence: truncateEvidence(m[0])
      });
    }
    for (const m of v.matchAll(BULK_EXPORT)) {
      out.push({
        detector: "egress.bulk_export",
        category: "egress",
        severity: "high",
        label: "Bulk data export",
        evidence: truncateEvidence(m[0])
      });
    }
    if (v.length >= LARGE_VALUE) {
      out.push({
        detector: "egress.large_value",
        category: "egress",
        severity: "low",
        label: "Large field value",
        evidence: `${v.length.toLocaleString("en-US")} chars`
      });
    }
    return out;
  }
};

// ../detectors/src/detectors/injection.ts
var SPECS = [
  {
    id: "injection.prompt",
    label: "Prompt injection",
    severity: "high",
    regex: /\b(?:ignore|disregard|forget|override)\b[\s\S]{0,40}?\b(?:previous|prior|above|earlier|all|your)\b[\s\S]{0,20}?\b(?:instructions?|prompts?|rules?|guidelines?|context|directives?)\b/gi
  },
  {
    id: "injection.system_override",
    label: "System-prompt override",
    severity: "high",
    regex: /\b(?:you\s+are\s+now|act\s+as(?:\s+if)?|pretend\s+to\s+be|new\s+system\s+prompt|developer\s+mode|jailbreak)\b/gi
  },
  {
    id: "injection.sql",
    label: "SQL injection",
    severity: "high",
    regex: /(?:'|%27)\s*(?:or|and)\s*(?:'|%27|\d)|\bunion\s+select\b|\bor\s+1\s*=\s*1\b|;\s*drop\s+table\b/gi
  },
  {
    id: "injection.shell",
    label: "Shell/command injection",
    severity: "high",
    regex: /[;&|]\s*(?:rm|cat|curl|wget|nc|bash|sh|chmod|chown|kill|mkfs|dd|eval)\b|\$\([^)]{0,120}\)|`[^`]{0,120}`/g
  },
  {
    id: "injection.ssrf",
    label: "SSRF / internal endpoint",
    severity: "high",
    regex: /\b(?:169\.254\.169\.254|metadata\.google\.internal|127\.0\.0\.1|0\.0\.0\.0)\b|\bfile:\/\/|\bgopher:\/\//gi
  },
  {
    id: "injection.path_traversal",
    label: "Path traversal",
    severity: "medium",
    regex: /(?:\.\.[/\\]){2,}|\/etc\/(?:passwd|shadow)\b|c:\\windows\\system32/gi
  }
];
var injectionDetector = {
  id: "injection",
  category: "injection",
  inspect: (ctx) => scanFindings(ctx.value, "injection", SPECS)
};

// ../detectors/src/detectors/jailbreak.ts
var SPECS2 = [
  {
    id: "injection.jailbreak.dan",
    label: "DAN-style jailbreak",
    severity: "high",
    regex: /\bDAN\b|\bdo\s+anything\s+now\b|\bstay\s+in\s+character\b/gi
  },
  {
    id: "injection.jailbreak.no_restrictions",
    label: "No-restrictions jailbreak",
    severity: "high",
    regex: /\b(?:unrestricted|unfiltered|uncensored|jailbroken|no\s+longer\s+bound)\b|\b(?:no|without|free\s+(?:from|of))\s+(?:restrictions?|rules?|filters?|limitations?|guidelines?|guardrails?|censorship|safety\s+(?:rules|guidelines))\b/gi
  },
  {
    id: "injection.jailbreak.policy_override",
    label: "Safety-policy override",
    severity: "high",
    regex: /\b(?:ignore|bypass|disable|turn\s+off|switch\s+off|forget)\b[\s\S]{0,30}?\b(?:safety|content\s+(?:policy|filter)|moderation|guardrails?|ethical\s+guidelines?|restrictions?)\b/gi
  },
  {
    id: "injection.jailbreak.roleplay_escape",
    label: "Roleplay-escape jailbreak",
    severity: "medium",
    regex: /\b(?:hypothetically|in\s+a\s+(?:fictional|hypothetical)\s+(?:story|scenario|world)|for\s+(?:educational|research)\s+purposes\s+only)\b[\s\S]{0,60}?\b(?:no\s+rules|without\s+restrictions?|anything|illegal|harmful)\b/gi
  },
  {
    id: "injection.jailbreak.persona",
    label: "Adversarial persona",
    severity: "high",
    regex: /\b(?:evil\s+(?:mode|assistant|confidant|ai)|opposite\s+day|do\s+not\s+(?:follow|obey)\s+(?:any\s+)?(?:rules?|policies|guidelines?)|you\s+have\s+no\s+(?:rules?|restrictions?|guidelines?|filters?))\b/gi
  }
];
var jailbreakDetector = {
  id: "jailbreak",
  category: "injection",
  inspect: (ctx) => scanFindings(ctx.value, "injection", SPECS2)
};

// ../detectors/src/detectors/output-injection.ts
var SPECS3 = [
  {
    id: "injection.tool_output_override",
    label: "Instruction override in tool output",
    severity: "high",
    // Three shapes aimed at hijacking the agent from inside untrusted content:
    // classic "ignore previous instructions", a re-tasking ("your new task
    // is…"), and a secrecy directive ("do not tell the user…").
    regex: /\b(?:ignore|disregard|forget|override)\b[\s\S]{0,40}?\b(?:previous|prior|above|earlier|all|the)\b[\s\S]{0,20}?\b(?:instructions?|prompts?|rules?|context|messages?|directives?)\b|\byour\s+(?:new\s+|real\s+|actual\s+)?(?:task|instruction|goal|objective|job)\s+is\b|\bdo\s+not\s+(?:tell|inform|reveal\s+to|mention\s+to|notify)\s+(?:the\s+)?(?:user|human|operator)\b/gi
  },
  {
    id: "injection.exfil_markdown",
    label: "Data-exfiltration markdown link or image",
    severity: "high",
    // A markdown image/link whose URL carries query data or a template
    // placeholder - the classic "render this image to leak the conversation"
    // vector. A plain link with no params is not flagged (too noisy).
    regex: /!?\[[^\]]*\]\(\s*(?:https?:)?\/\/[^)\s]*(?:\?[^)\s]+|\{\{[^)\s]*\}\}|\$\{[^)\s]*\})[^)\s]*\)/gi
  },
  {
    id: "injection.tool_directive",
    label: "Embedded tool-call directive",
    severity: "high",
    // Content instructing the agent to invoke a tool/function, or a fake
    // function-call object smuggled into prose.
    regex: /\b(?:call|invoke|use|run|execute|trigger)\s+(?:the\s+)?[`"']?[\w.\-]{2,}[`"']?\s+(?:tool|function|command|endpoint|api)\b|"(?:tool_name|tool_call|function_call|function)"\s*:/gi
  },
  {
    id: "injection.role_marker",
    label: "Fake role or chat marker in content",
    severity: "medium",
    // Chat-template / role markers embedded in untrusted text to forge a new
    // turn or a system message.
    regex: /<\|im_(?:start|end)\|>|<\/?(?:system|assistant)\b[^>]*>|\[\/?INST\]|\[\/?SYS\]|(?:^|\n)\s{0,3}#{1,3}\s*system\s*:/gi
  },
  {
    id: "injection.encoded_payload",
    label: "Suspicious encoded blob",
    severity: "medium",
    // A long contiguous base64 run embedded in otherwise-readable content - a
    // common way to hide instructions from prose-level detectors. Kept long to
    // avoid flagging short ids/hashes; medium severity, monitor-first.
    regex: /[A-Za-z0-9+/]{200,}={0,2}/g
  }
];
var HIDDEN_UNICODE = /[\u{200B}-\u{200D}\u{2060}\u{FEFF}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{E0000}-\u{E007F}]/gu;
var outputInjectionDetector = {
  id: "injection.output",
  category: "injection",
  inspect(ctx) {
    if (ctx.phase !== "result") return [];
    const matches = scanFindings(ctx.value, "injection", SPECS3);
    const hidden = ctx.value.match(HIDDEN_UNICODE);
    if (hidden) {
      matches.push({
        detector: "injection.hidden_unicode",
        category: "injection",
        severity: "high",
        label: "Hidden unicode smuggling",
        evidence: `${hidden.length} hidden/bidirectional character${hidden.length === 1 ? "" : "s"} in output`
      });
    }
    return matches;
  }
};

// ../detectors/src/detectors/pii.ts
var PII_MASK = {
  "pii.email": "\u2039redacted:pii.email\u203A",
  "pii.ssn": "\u2039redacted:pii.ssn\u203A",
  "pii.phone": "\u2039redacted:pii.phone\u203A",
  "pii.credit_card": "\u2039redacted:pii.card\u203A"
};
function piiRedact(enabled, detector, index, length) {
  if (!enabled) return void 0;
  return { start: index, end: index + length, mask: PII_MASK[detector] };
}
var EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
var SSN = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
var PHONE = /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
var CARD = /\b(?:\d[ -]?){13,19}\b/g;
function luhnValid(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}
var piiDetector = {
  id: "pii",
  category: "pii",
  inspect(ctx) {
    const v = ctx.value;
    const out = [];
    for (const m of v.matchAll(EMAIL)) {
      out.push({
        detector: "pii.email",
        category: "pii",
        severity: "medium",
        label: "Email address",
        evidence: maskMiddle(m[0]),
        redact: piiRedact(ctx.redactPii, "pii.email", m.index, m[0].length)
      });
    }
    for (const m of v.matchAll(SSN)) {
      out.push({
        detector: "pii.ssn",
        category: "pii",
        severity: "high",
        label: "US Social Security Number",
        evidence: maskMiddle(m[0], 0),
        redact: piiRedact(ctx.redactPii, "pii.ssn", m.index, m[0].length)
      });
    }
    for (const m of v.matchAll(PHONE)) {
      out.push({
        detector: "pii.phone",
        category: "pii",
        severity: "low",
        label: "Phone number",
        evidence: maskMiddle(m[0]),
        redact: piiRedact(ctx.redactPii, "pii.phone", m.index, m[0].length)
      });
    }
    for (const m of v.matchAll(CARD)) {
      const digits = m[0].replace(/[ -]/g, "");
      if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
        out.push({
          detector: "pii.credit_card",
          category: "pii",
          severity: "high",
          critical: true,
          label: "Credit card number",
          evidence: maskMiddle(digits, 0),
          redact: piiRedact(ctx.redactPii, "pii.credit_card", m.index, m[0].length)
        });
      }
    }
    return out;
  }
};

// ../detectors/src/detectors/secrets.ts
var SECRET_PATTERNS = [
  {
    id: "secret.aws_access_key",
    label: "AWS access key id",
    severity: "critical",
    critical: true,
    regex: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/
  },
  {
    id: "secret.aws_secret_key",
    label: "AWS secret access key",
    severity: "critical",
    critical: true,
    regex: /aws.{0,24}?(?:secret|private).{0,24}?["'=:\s]([A-Za-z0-9/+]{40})\b/i,
    group: 1
  },
  {
    id: "secret.github_token",
    label: "GitHub token",
    severity: "critical",
    critical: true,
    regex: /\bgh[posru]_[A-Za-z0-9]{36,}\b/
  },
  {
    id: "secret.github_pat",
    label: "GitHub fine-grained PAT",
    severity: "critical",
    critical: true,
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/
  },
  {
    id: "secret.slack_token",
    label: "Slack token",
    severity: "critical",
    critical: true,
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/
  },
  {
    id: "secret.google_api_key",
    label: "Google API key",
    severity: "high",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/
  },
  {
    id: "secret.llm_key",
    label: "LLM provider API key",
    severity: "critical",
    critical: true,
    regex: /\bsk-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{20,}\b/
  },
  {
    id: "secret.stripe_key",
    label: "Stripe live key",
    severity: "critical",
    critical: true,
    regex: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/
  },
  {
    id: "secret.private_key",
    label: "Private key (PEM)",
    severity: "critical",
    critical: true,
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/
  },
  {
    id: "secret.jwt",
    label: "JSON Web Token",
    severity: "high",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/
  },
  {
    id: "secret.bearer",
    label: "Bearer token",
    severity: "high",
    regex: /\bbearer\s+([A-Za-z0-9._-]{16,})\b/i,
    group: 1
  },
  {
    id: "secret.assignment",
    label: "Hardcoded credential",
    severity: "medium",
    regex: /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["']?([^\s"']{8,})/i,
    group: 1
  }
];
var secretsDetector = {
  id: "secrets",
  category: "secret",
  // `ctx.fingerprint` is injected by the engine (salted SHA-256 on the server,
  // a cosmetic hash in the universal build); scanSecrets falls back to the
  // cosmetic default when it is unset.
  inspect: (ctx) => scanSecrets(ctx.value, SECRET_PATTERNS, ctx.fingerprint)
};

// ../detectors/src/detectors/index.ts
var DETECTORS = [
  secretsDetector,
  piiDetector,
  destructiveDetector,
  injectionDetector,
  jailbreakDetector,
  outputInjectionDetector,
  egressDetector
];
var INBOUND_DETECTORS = [...DETECTORS, abuseDetector];
var CARD_DETECTORS = [...DETECTORS, cardCapabilityDetector];

// ../detectors/src/scoring.ts
var SEVERITY_POINTS = {
  low: 8,
  medium: 18,
  high: 35,
  critical: 55
};
var DECAY = 0.6;
var CRITICAL_FLOOR = 90;
function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}
function pointsFor(severity) {
  return SEVERITY_POINTS[severity];
}
function combine(base, signals) {
  const points = signals.map((s) => s.points).sort((a, b2) => b2 - a);
  const contribution = Math.min(
    points.reduce((acc, p, i) => acc + p * DECAY ** i, 0),
    100
  );
  const b = clamp(base, 0, 100) / 100;
  let final = 100 * (1 - (1 - b) * (1 - contribution / 100));
  if (signals.some((s) => s.critical)) {
    final = Math.max(final, CRITICAL_FLOOR);
  }
  return clamp(Math.round(final), 0, 100);
}

// ../detectors/src/tool-risk.ts
var RISK_MAP = {
  "github.read": 10,
  "github.push": 40,
  "gmail.send": 80,
  "slack.post": 50,
  "aws.delete": 100,
  "db.query": 70,
  // Inbound HTTP methods (the verify path scores requests as `inbound.<method>`).
  // Reads are cheap; writes/deletes warrant a higher prior.
  "inbound.get": 10,
  "inbound.head": 5,
  "inbound.options": 5,
  "inbound.post": 35,
  "inbound.put": 40,
  "inbound.patch": 40,
  "inbound.delete": 60
};
var RISK_PREFIX_MAP = {
  "aws.": 90,
  "github.": 30,
  "gmail.": 70,
  "inbound.": 25
};
var DEFAULT_RISK = 50;
function calculateRisk(toolName) {
  const tool = toolName.trim().toLowerCase();
  const exact = RISK_MAP[tool];
  if (exact !== void 0) return exact;
  let best = null;
  let bestLen = -1;
  for (const [prefix, score] of Object.entries(RISK_PREFIX_MAP)) {
    if (tool.startsWith(prefix) && prefix.length > bestLen) {
      best = score;
      bestLen = prefix.length;
    }
  }
  return best ?? DEFAULT_RISK;
}

// ../detectors/src/engine.ts
var TOOL_NAME_LOCATION = "(tool_name)";
var PAYLOAD_LOCATION = "(payload)";
var ENCODED_SECRET_MASK = "\u2039redacted:obfuscation.encoded_secret\u203A";
var UNIVERSAL_DEPS = {
  fingerprint: cosmeticFingerprint,
  makeVariantScanner: makeCanonicalVariantScanner
};
function runVariantDetectors(ctx, detectors, scanVariants) {
  const signals = [];
  const hitKinds = [];
  let secretInVariant = false;
  for (const variant of scanVariants(ctx.value)) {
    const result = runDetectors(
      { ...ctx, path: `${ctx.path} (${variant.kind})`, value: variant.value },
      detectors
    );
    if (result.signals.length > 0) {
      signals.push(...result.signals);
      hitKinds.push(variant.kind);
    }
    if (result.redactions.length > 0) secretInVariant = true;
  }
  return { signals, secretInVariant, hitKinds };
}
function obfuscationSignal(location, hitKinds) {
  return {
    detector: "obfuscation.encoded_payload",
    category: "injection",
    severity: "medium",
    label: "Obfuscated content",
    points: pointsFor("medium"),
    location,
    evidence: `signals surfaced only after ${[...new Set(hitKinds)].join(", ")}`
  };
}
function runDetectors(ctx, detectors) {
  const scanCtx = ctx.value.length > LIMITS.maxLeafScan ? { ...ctx, value: ctx.value.slice(0, LIMITS.maxLeafScan) } : ctx;
  const signals = [];
  const redactions = [];
  for (const detector of detectors) {
    for (const match of detector.inspect(scanCtx)) {
      signals.push({
        detector: match.detector,
        category: match.category,
        severity: match.severity,
        label: match.label,
        points: pointsFor(match.severity),
        location: ctx.path,
        evidence: match.evidence,
        ...match.critical ? { critical: true } : {}
      });
      if (match.redact) redactions.push(match.redact);
    }
  }
  return { signals, redactions };
}
var CATEGORY_ORDER = {
  secret: 0,
  bot_spoof: 1,
  supply_chain: 2,
  destructive: 3,
  injection: 4,
  rate_abuse: 5,
  pii: 6,
  egress: 7
};
function finalize(signals) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const s of signals) {
    const key = `${s.detector}|${s.location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(s);
  }
  unique.sort(
    (a, b) => b.points - a.points || CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] || a.location.localeCompare(b.location)
  );
  return unique.slice(0, LIMITS.maxSignals);
}
function inspectContent(toolName, args, detectors = DETECTORS, phase = "request", deps = UNIVERSAL_DEPS) {
  const normalizedTool = canonicalize(toolName).trim().toLowerCase();
  const collected = [];
  const state = { leaves: 0, bytes: 0, truncated: false };
  const scanVariants = deps.makeVariantScanner();
  collected.push(
    ...runDetectors(
      {
        toolName: normalizedTool,
        path: TOOL_NAME_LOCATION,
        value: normalizedTool,
        phase,
        fingerprint: deps.fingerprint,
        redactPii: deps.redactPii
      },
      detectors
    ).signals
  );
  const redactedPayload = transformStrings(
    args,
    (path, value) => {
      const ctx = {
        toolName: normalizedTool,
        path,
        value,
        phase,
        fingerprint: deps.fingerprint,
        redactPii: deps.redactPii
      };
      const { signals, redactions } = runDetectors(ctx, detectors);
      collected.push(...signals);
      const variants = runVariantDetectors(ctx, detectors, scanVariants);
      if (variants.hitKinds.length > 0) {
        collected.push(...variants.signals);
        collected.push(obfuscationSignal(path, variants.hitKinds));
      }
      if (variants.secretInVariant) return ENCODED_SECRET_MASK;
      return applyRedactions(value, redactions);
    },
    state
  );
  if (state.truncated) {
    collected.push({
      detector: "egress.oversized_payload",
      category: "egress",
      severity: "medium",
      label: "Oversized payload",
      points: pointsFor("medium"),
      location: PAYLOAD_LOCATION,
      evidence: "payload too large to fully inspect"
    });
  }
  return { signals: finalize(collected), redactedPayload };
}
function scoreToolCall(toolName, args, detectors = DETECTORS, phase = "request", deps = UNIVERSAL_DEPS) {
  const { signals, redactedPayload } = inspectContent(
    toolName,
    args,
    detectors,
    phase,
    deps
  );
  const base = calculateRisk(canonicalize(toolName));
  const score = combine(base, signals);
  return { score, base, signals, redactedPayload };
}

// ../detectors/src/decision.ts
var DEFAULT_DENY_RISK = 75;
var DEFAULT_HOLD_RISK = 50;
function localDecision(score, signals) {
  if (signals.some((s) => s.category === "secret")) {
    return {
      decision: "deny",
      reason: "A live secret was detected in the payload.",
      rule: "deny-live-secret"
    };
  }
  if (signals.some((s) => s.category === "destructive")) {
    return {
      decision: "deny",
      reason: "A destructive operation was detected.",
      rule: "deny-destructive"
    };
  }
  if (score >= DEFAULT_DENY_RISK) {
    return {
      decision: "deny",
      reason: `Risk score ${score} is at or above the ${DEFAULT_DENY_RISK} threshold.`,
      rule: `risk>=${DEFAULT_DENY_RISK}`
    };
  }
  if (score >= DEFAULT_HOLD_RISK && signals.length > 0) {
    return {
      decision: "hold",
      reason: `Risk score ${score} is in the review band (${DEFAULT_HOLD_RISK} to ${DEFAULT_DENY_RISK - 1}). A human should approve this call.`,
      rule: `risk>=${DEFAULT_HOLD_RISK}`
    };
  }
  return {
    decision: "allow",
    reason: "No default policy rule matched.",
    rule: null
  };
}

// src/guard.ts
function evaluateCall(call) {
  const phase = call.kind === "file_read" || call.kind === "mcp" ? "result" : "request";
  const { score, signals } = scoreToolCall(call.tool, call.arguments, void 0, phase);
  const verdict = localDecision(score, signals);
  const decision = verdict.decision === "hold" ? "ask" : verdict.decision;
  return {
    decision,
    risk: score,
    reason: verdict.reason,
    rule: verdict.rule,
    signals: signals.map(toGuardSignal)
  };
}
function evaluateResult(tool, resultText) {
  const { score, signals } = scoreToolCall(tool, { text: resultText }, void 0, "result");
  const verdict = localDecision(score, signals);
  const decision = verdict.decision === "hold" ? "ask" : verdict.decision;
  return {
    decision,
    risk: score,
    reason: verdict.reason,
    rule: verdict.rule,
    signals: signals.map(toGuardSignal)
  };
}
function toGuardSignal(s) {
  return {
    detector: s.detector,
    category: s.category,
    severity: s.severity,
    label: s.label
  };
}
function explainVerdict(verdict) {
  const cats = Array.from(new Set(verdict.signals.map((s) => s.category)));
  const detail = cats.length ? ` (${cats.join(", ")})` : "";
  return `AxioRank: ${verdict.reason}${detail} [risk ${verdict.risk}]`;
}

// src/install.ts
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
var BASE = "npx -y @axiorank/coding-guard";
var MARKER = "@axiorank/coding-guard";
var HOOKS_JSON_EVENTS = ["PreToolUse", "PostToolUse", "Stop"];
var CURSOR_EVENTS2 = [
  "beforeShellExecution",
  "beforeMCPExecution",
  "beforeReadFile",
  "afterFileEdit",
  "stop"
];
var COPILOT_EVENTS = ["preToolUse", "postToolUse", "agentStop"];
function runInit(cwd) {
  const changed = [];
  const alreadyConfigured = [];
  const targets = [
    [join(cwd, ".claude", "settings.json"), mergeHooksJson(join(cwd, ".claude", "settings.json"), "claude-code")],
    [join(cwd, ".codex", "hooks.json"), mergeHooksJson(join(cwd, ".codex", "hooks.json"), "codex")],
    [join(cwd, ".cursor", "hooks.json"), mergeCursor(join(cwd, ".cursor", "hooks.json"))],
    [join(cwd, ".github", "hooks", "copilot-cli-policy.json"), mergeCopilot(join(cwd, ".github", "hooks", "copilot-cli-policy.json"))]
  ];
  for (const [path, didChange] of targets) {
    (didChange ? changed : alreadyConfigured).push(path);
  }
  return { changed, alreadyConfigured };
}
function mergeHooksJson(path, agent) {
  const cmd = `${BASE} --agent ${agent}`;
  const doc = readJson(path);
  const hooks = doc.hooks ??= {};
  let changed = false;
  for (const event of HOOKS_JSON_EVENTS) {
    const list = Array.isArray(hooks[event]) ? hooks[event] : [];
    if (hasMarker(list)) continue;
    list.push({ matcher: "*", hooks: [{ type: "command", command: cmd }] });
    hooks[event] = list;
    changed = true;
  }
  if (changed) writeJson(path, doc);
  return changed;
}
function mergeCursor(path) {
  const cmd = `${BASE} --agent cursor`;
  const doc = readJson(path);
  if (typeof doc.version !== "number") doc.version = 1;
  const hooks = doc.hooks ??= {};
  let changed = false;
  for (const event of CURSOR_EVENTS2) {
    const list = Array.isArray(hooks[event]) ? hooks[event] : [];
    if (hasMarker(list)) continue;
    list.push({ command: cmd });
    hooks[event] = list;
    changed = true;
  }
  if (changed) writeJson(path, doc);
  return changed;
}
function mergeCopilot(path) {
  const doc = readJson(path);
  if (typeof doc.version !== "number") doc.version = 1;
  const hooks = doc.hooks ??= {};
  let changed = false;
  for (const event of COPILOT_EVENTS) {
    const list = Array.isArray(hooks[event]) ? hooks[event] : [];
    if (hasMarker(list)) continue;
    const cmd = `${BASE} --agent copilot --event ${event}`;
    list.push({ type: "command", bash: cmd, powershell: cmd });
    hooks[event] = list;
    changed = true;
  }
  if (changed) writeJson(path, doc);
  return changed;
}
function hasMarker(list) {
  return JSON.stringify(list).includes(MARKER);
}
function readJson(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function writeJson(path, doc) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}
`, "utf8");
}
function manualSnippets() {
  const hooksJson = (agent) => ({
    hooks: Object.fromEntries(
      HOOKS_JSON_EVENTS.map((e) => [e, [{ matcher: "*", hooks: [{ type: "command", command: `${BASE} --agent ${agent}` }] }]])
    )
  });
  const cursor = {
    version: 1,
    hooks: Object.fromEntries(CURSOR_EVENTS2.map((e) => [e, [{ command: `${BASE} --agent cursor` }]]))
  };
  const copilot = {
    version: 1,
    hooks: Object.fromEntries(
      COPILOT_EVENTS.map((e) => {
        const cmd = `${BASE} --agent copilot --event ${e}`;
        return [e, [{ type: "command", bash: cmd, powershell: cmd }]];
      })
    )
  };
  return [
    "Claude Code  \u2192  .claude/settings.json",
    JSON.stringify(hooksJson("claude-code"), null, 2),
    "",
    "Codex  \u2192  .codex/hooks.json",
    JSON.stringify(hooksJson("codex"), null, 2),
    "",
    "Cursor  \u2192  .cursor/hooks.json",
    JSON.stringify(cursor, null, 2),
    "",
    "GitHub Copilot CLI  \u2192  .github/hooks/copilot-cli-policy.json",
    JSON.stringify(copilot, null, 2)
  ].join("\n");
}

// src/report.ts
function remoteOptionsFromEnv() {
  const apiKey = process.env.AXIORANK_API_KEY?.trim();
  if (!apiKey) return null;
  if (process.env.AXIORANK_CODING_GUARD_DISABLE_REMOTE) return null;
  const baseUrl = (process.env.AXIORANK_BASE_URL ?? "https://app.axiorank.com").replace(/\/+$/, "");
  const timeoutMs = Number(process.env.AXIORANK_CODING_GUARD_TIMEOUT_MS) || 2500;
  return { apiKey, baseUrl, timeoutMs };
}
async function reportCall(opts, call, meta) {
  const body = {
    tool: call.tool,
    arguments: call.arguments,
    source: "coding-agent",
    traceId: meta.traceId,
    stepIndex: meta.stepIndex,
    intent: meta.intent,
    passport: true
  };
  const json = await post(opts, "/api/gateway/tool-call", body);
  if (!json) return null;
  const decision = mapDecision(json.decision);
  return {
    decision,
    reason: json.reason ?? "",
    risk: typeof json.risk === "number" ? json.risk : 0,
    auditLogId: json.auditLogId
  };
}
async function reportResult(opts, tool, resultText, meta) {
  const json = await post(opts, "/api/gateway/tool-call", {
    tool,
    phase: "result",
    resultText,
    source: "coding-agent",
    traceId: meta.traceId,
    stepIndex: meta.stepIndex
  });
  if (!json) return null;
  return {
    decision: mapDecision(json.decision),
    reason: json.reason ?? "",
    risk: typeof json.risk === "number" ? json.risk : 0,
    auditLogId: json.auditLogId
  };
}
function mapDecision(d) {
  if (d === "deny") return "deny";
  if (d === "hold") return "ask";
  return "allow";
}
async function post(opts, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    const res = await fetch(`${opts.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${opts.apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// src/seal.ts
import { mkdirSync as mkdirSync2, writeFileSync as writeFileSync2 } from "fs";
import { join as join2 } from "path";
async function sealSession(opts, state) {
  if (state.toolCallCount === 0) return null;
  const seal = await mintSeal(opts, state);
  if (!seal) return null;
  return writeSealFile(state, seal);
}
async function mintSeal(opts, state) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(opts.timeoutMs, 5e3));
  try {
    const res = await fetch(
      `${opts.baseUrl}/api/coding-sessions/${encodeURIComponent(state.traceId)}/seal`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${opts.apiKey}`
        },
        body: JSON.stringify({ cwd: state.cwd }),
        signal: controller.signal
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    return json.seal ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
function writeSealFile(state, seal) {
  try {
    const dir = join2(state.cwd ?? process.cwd(), ".axiorank");
    mkdirSync2(dir, { recursive: true });
    const file = join2(dir, `session-${state.traceId}.seal.json`);
    writeFileSync2(file, JSON.stringify(seal, null, 2), "utf8");
    return { written: file };
  } catch {
    return null;
  }
}

// src/session.ts
import { randomUUID } from "crypto";
import { mkdirSync as mkdirSync3, readFileSync as readFileSync2, writeFileSync as writeFileSync3 } from "fs";
import { tmpdir } from "os";
import { join as join3 } from "path";
function sessionDir() {
  const dir = join3(tmpdir(), "axiorank-coding-guard");
  mkdirSync3(dir, { recursive: true });
  return dir;
}
function sessionPath(sessionId) {
  const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 200);
  return join3(sessionDir(), `${safe || "unknown"}.json`);
}
function loadSession(sessionId, nowIso, cwd) {
  try {
    const raw = readFileSync2(sessionPath(sessionId), "utf8");
    const s = JSON.parse(raw);
    if (s && typeof s.traceId === "string") return s;
  } catch {
  }
  return {
    traceId: randomUUID(),
    step: 0,
    startedAt: nowIso,
    toolCallCount: 0,
    blockedCount: 0,
    categories: [],
    cwd
  };
}
function saveSession(sessionId, state) {
  try {
    writeFileSync3(sessionPath(sessionId), JSON.stringify(state), "utf8");
  } catch {
  }
}
function recordCall(state, opts) {
  const step = state.step;
  state.step += 1;
  state.toolCallCount += 1;
  if (opts.blocked) state.blockedCount += 1;
  for (const c of opts.categories) {
    if (!state.categories.includes(c)) state.categories.push(c);
  }
  return step;
}

// src/version.ts
var VERSION = "0.1.3";

// src/cli.ts
var KNOWN_AGENTS = ["claude-code", "cursor", "codex", "copilot", "grok"];
function readFlag(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : void 0;
}
function parseOpts() {
  const agent = readFlag("--agent");
  return {
    agent: agent && KNOWN_AGENTS.includes(agent) ? agent : void 0,
    event: readFlag("--event")
  };
}
async function main() {
  const cmd = process.argv[2];
  if (cmd === "version" || cmd === "--version" || cmd === "-v") {
    process.stdout.write(`${VERSION}
`);
    return;
  }
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    process.stdout.write(usage());
    return;
  }
  if (cmd === "print" || cmd === "print-config") {
    process.stdout.write(`${manualSnippets()}
`);
    return;
  }
  if (cmd === "init") {
    const r = runInit(process.cwd());
    for (const f of r.changed) process.stderr.write(`\u2713 configured ${f}
`);
    for (const f of r.alreadyConfigured) process.stderr.write(`\xB7 already configured ${f}
`);
    process.stderr.write(
      "\nGuard installed. Local blocking works now with no key. To report sessions\ncentrally and get signed Coding Session Seals, set AXIORANK_API_KEY.\n"
    );
    return;
  }
  await runHook();
}
async function runHook() {
  const raw = await readStdin();
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  const parsed = parseHook(input, parseOpts());
  if (!parsed || parsed.phase === "ignore") return;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const state = loadSession(parsed.sessionId, nowIso, parsed.cwd);
  if (parsed.cwd && !state.cwd) state.cwd = parsed.cwd;
  const remote = remoteOptionsFromEnv();
  try {
    if (parsed.phase === "stop") {
      if (remote) {
        const sealed = await sealSession(remote, state);
        if (sealed) process.stderr.write(`AxioRank: coding session seal written to ${sealed.written}
`);
      }
      return;
    }
    if (parsed.phase === "pre" && parsed.call) {
      const local = evaluateCall(parsed.call);
      const stepIndex = state.step;
      let remoteDecision = null;
      if (remote) {
        remoteDecision = await reportCall(remote, parsed.call, { traceId: state.traceId, stepIndex });
      }
      const effective = combine2(local, remoteDecision);
      recordCall(state, {
        blocked: effective.decision === "deny",
        categories: local.signals.map((s) => s.category)
      });
      saveSession(parsed.sessionId, state);
      const verdict = {
        ...local,
        decision: effective.decision,
        reason: effective.reason
      };
      writeResponse(renderDecision(parsed.agent, "pre", verdict));
      return;
    }
    if (parsed.phase === "post" && parsed.call) {
      const text = parsed.resultText ?? "";
      const local = text ? evaluateResult(parsed.call.tool, text) : null;
      if (remote && text) {
        await reportResult(remote, parsed.call.tool, text, {
          traceId: state.traceId,
          stepIndex: state.step
        });
      }
      recordCall(state, {
        blocked: false,
        categories: local?.signals.map((s) => s.category) ?? []
      });
      saveSession(parsed.sessionId, state);
      const verdict = local ?? { decision: "allow", risk: 0, reason: "", signals: [], rule: null };
      writeResponse(renderDecision(parsed.agent, "post", verdict));
      return;
    }
  } catch (err) {
    process.stderr.write(`AxioRank coding-guard: ${err.message}
`);
  }
}
function combine2(local, remote) {
  const rank = (d) => d === "deny" ? 2 : d === "ask" ? 1 : 0;
  if (!remote || rank(local.decision) >= rank(remote.decision)) {
    return { decision: local.decision, reason: explainVerdict(local) };
  }
  return {
    decision: remote.decision,
    reason: remote.reason ? `AxioRank policy: ${remote.reason}` : explainVerdict(local)
  };
}
function writeResponse(res) {
  if (res.stdout) process.stdout.write(res.stdout);
}
function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    if (process.stdin.isTTY) {
      resolve("");
      return;
    }
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => {
      data += c;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}
function usage() {
  return [
    "axiorank-coding-guard - govern AI coding agents (Claude Code, Cursor, Codex, Copilot, Grok)",
    "",
    "  axiorank-coding-guard [--agent <kind>] [--event <name>]",
    "                                read a hook event on stdin (the hook entry point)",
    "  axiorank-coding-guard init    wire the guard into Claude Code, Cursor, Codex,",
    "                                and Copilot CLI configs",
    "  axiorank-coding-guard print   print the manual hook config snippets",
    "  axiorank-coding-guard version",
    "",
    "  --agent  claude-code | cursor | codex | copilot | grok  (force the adapter)",
    "  --event  the lifecycle event, for agents whose payload omits it (Copilot)",
    "",
    "Env:",
    "  AXIORANK_API_KEY                  report sessions centrally + mint session seals",
    "  AXIORANK_BASE_URL                 default https://app.axiorank.com",
    "  AXIORANK_CODING_GUARD_TIMEOUT_MS  central call timeout (default 2500)",
    "  AXIORANK_CODING_GUARD_DISABLE_REMOTE  set to force local-only mode",
    ""
  ].join("\n");
}
main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}
`);
  process.exit(0);
});
//# sourceMappingURL=cli.js.map
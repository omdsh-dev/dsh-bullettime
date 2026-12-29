# dsh-bullettime

[中文文档](README.zh.md) · [npm](https://www.npmjs.com/package/dsh-bullettime)

**BulletTime** is a runtime **time-freeze guardrail**, visual rule library, official-SideChat rule reflection, and AI-assisted rule-editing plugin for **DeepSeek Harness (DSH)**.

Instead of polluting every prompt with long lists of defensive instructions, BulletTime pauses violating LLM outputs in-flight before tool execution or turn completion, verifies them with KV-cache reuse, silently retries so the model self-heals, and falls back to native corrective hint injection when needed.

## How BulletTime Works

![BulletTime Architecture](docs/assets/architecture.svg)

1. **Stage-1 Deterministic Filter (`0 ms · 0 Tokens`)**: Matches `pre_tool` / `pre_finish` outputs using tool names, PTC `run_code` AST call extraction, command/argument/file-path/text regexes, exclude whitelists, and live `SessionState` tracking. Over 97% of clean turns pass with zero extra latency or token cost.
2. **Stage-2 Semantic Verification (`KV-Cache Reuse`)**: Enabled by default on all 18 built-in rules (`confirmWithLlm: true`, configurable `judgeMaxTokens` defaulting to `32K` so reasoning models are never truncated). Reuses the active session's exact prompt prefix (~98% cache hit rate) to honor explicit user overrides and suppress false positives.
3. **Fast-Path `hard_deny` vs. Time-Freeze Silent Retry (`block`)**:
   - Confirmed **`hard_deny`** violations (e.g., catastrophic filesystem wipes or unrequested destructive Git resets) fail fast in `tools/pre-execute` with zero wasted retries and return safe alternative guidance.
   - Confirmed **`block`** violations are silently discarded and retried up to `maxRetries` (default `3`) reusing the same KV-cache prefix. If self-healed, the user only sees the clean result; if retries exhaust, BulletTime injects the rule's `hintPrompt` via `tools/pre-execute` denial or `agent/turn-stopping` steer.
   - A live status bar above the composer includes a one-click **"Skip once"** escape hatch so you never wait on an unwanted retry.
4. **Strict Zero-Tool-Injection Guarantee**: Normal user sessions **never** receive any BulletTime tools. Scoped tools are lazily mounted and granted **only** to the specific session created when you explicitly click **Reflect Rules** (✨ in the message action row) or **Edit / Create with LLM** in the Rule Library.

## Screenshots

### 1. Principle Overview, Persistent Telemetry & Visual Filter Breakdown

Track lifetime interceptions, silent retries, self-heal rate, enforced hints/hard-denies, and cleared false positives (persisted in `stats.json`). Click any rule to inspect its Stage-1 tools, regexes, exclude whitelists, session conditions, Stage-2 guidance, and corrective hint visually — or click **Edit with LLM** to refine it in a dedicated chat.

![BulletTime Overview and Visual Rule Library](docs/assets/overview-and-rules.jpg)

### 2. Live Runtime Interception & One-Click Bypass

When a dangerous tool call (such as an unbracketed `pkill -f` inside `run_code`) is caught, BulletTime blocks execution and returns an actionable corrective hint directly to the model. During Stage-2 verification or silent retries, the composer dock shows real-time progress alongside KV-cache hit rate and a one-click **Skip once** button.

![Live Interception and Composer Status Bar](docs/assets/live-interception.png)

### 3. Turn-Tail Interception Badge & Native Message Action Row

Ordinary turns stay completely uncluttered. Only turns where BulletTime intervened show a compact expandable badge detailing the triggered rule and injected hint. The **Reflect Rules** (✨) action sits natively inside the bottom message icon row and opens an official SideChat (`origin: 'side'` with folded inherited history) in the right sidebar.

![Turn-Tail Interception Badge and Bottom Action Row](docs/assets/turn-badge-and-actions.jpg)

### 4. Visual Rule Builder with Bilingual i18n

Create or fine-tune rules with structured tool chips, regex inputs, session-condition selectors, live ReDoS/health validation, and optional Chinese/English `i18n` fields — or switch to **Raw JSON** or **Edit with LLM** in one click.

![Visual Rule Editor Modal](docs/assets/rule-editor.jpg)

## Key Features

- **18 Curated Bilingual Daily Rules (`zh` / `en`)**: 17 enabled by default across Safety, Verification & Anti-Bypass, Background Jobs & Hygiene, and Loop Guards + 1 opt-in (`analysis-paralysis-no-edits`). All 18 enable `confirmWithLlm: true` with complete Chinese and English names, descriptions, judge guidance, and hints.
- **Official SideChat Rule Reflection**: Clicking ✨ in the bottom action row forks a side conversation (`origin: 'side'`, inherited history folded, inherited inbox/todos/plan/goal cleared) in the right sidebar with an inline proposal approval and one-click rollback tray.
- **Dedicated AI Rule-Editing Sessions**: Clicking **Edit with LLM** or **Create with LLM** opens a dedicated chat pre-loaded with the rule configuration; validated changes save directly with an automatic rollback snapshot.
- **Full Bilingual i18n & Native DSH Theming**: Reactively follows DSH's active language (`zh` / `en`) and `--dsw-*` light/dark theme tokens across every surface.

## Installation

```bash
dsh plugin add dsh-bullettime
```

Local development:

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Storage

All rule overrides, cumulative telemetry (`stats.json`), pending proposals, reflection records, audit logs (`audit.jsonl`), and rollback snapshots are stored under `~/.dsh/bullettime/` (respecting `$DSH_HOME`). Nothing is written into your project repositories.

## License

Apache-2.0

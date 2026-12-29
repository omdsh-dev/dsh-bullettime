# dsh-bullettime

[中文文档](README.zh.md)

**BulletTime** is a time-freeze runtime guardrail, hint-injection fallback, and SideChat-style rule reflection plugin for **DeepSeek Harness (DSH)**.

## Highlights

- **Zero-Overhead Stage-1 Guardrail**: Deterministic matcher (`pre_tool` / `pre_finish`) supporting native tools, PTC `run_code` AST/tokenizer call extraction, file-path filters, and live session state tracking (0 ms & 0 extra tokens on clean turns).
- **KV-Cache-Reusing Stage-2 Verification**: When a Stage-1 rule triggers, BulletTime verifies with the session's active model using the exact conversation prefix (maximizing prompt-cache hits and honoring early user instructions). Optionally specify a dedicated lightweight judge model for compact 6-message verification.
- **3 Silent Retries → Native Hint Injection**:
  - Confirmed violations are silently discarded and retried up to `maxRetries` (default `3`) using the exact prefix.
  - If all retries still violate:
    - `pre_tool` violations are denied in `tools/pre-execute` with the rule's corrective `hintPrompt` as the denial reason (the violating tool never executes).
    - `pre_finish` violations are steered once in `agent/turn-stopping` with the corrective `hintPrompt`.
    - `hard_deny` rules uniformly deny pre-execution with a safe alternative hint.
- **Full DSH Web Integration**:
  - **Live Status Bar + One-Click Bypass**: Shows real-time checking/retrying progress above the composer with a **"Skip once"** button so you never wait on a false positive.
  - **Turn-Tail Reflect Button & Right-Sidebar SideChat Panel**: Click **Reflect Rules** under any turn to fork a cache-reusing side conversation (`origin: 'side'`, zero main-session pollution) directly in the right sidebar, continue chatting to refine rules, and merge/dismiss proposed rule diffs inline.
  - **Standalone `BulletTime` Page**: Left-sidebar page with **Rule Library** (search, toggle, create/edit with live regex & ReDoS validation, JSON import/export, reset defaults), **Reflections & Proposals** (pending diffs, reflection history, one-click rollback snapshots), **Activity Log**, and **Settings**.
- **Manual-First Auto-Maintenance**: Independent switches for **Reflection Trigger** (`manual` default / `auto` on friction signals) and **Proposal Merge** (`manual` default / `auto` with rollback snapshots and automatic protection against unconfirmed `hard_deny` rules).
- **18 Curated Daily Rules Built In**: 17 enabled by default (safety, verification & anti-bypass, background jobs & temp-file hygiene, loop guards) + 1 opt-in (`analysis-paralysis-no-edits`). Pure Q&A and code-reading turns incur zero false positives.

## Installation

```bash
dsh plugin add dsh-bullettime
```

Or for local development:

```bash
npm install
npm run build
npm test
```

## Storage

All custom rules, toggle overrides, pending proposals, reflection records, audit logs, and rollback snapshots are stored globally under `~/.dsh/bullettime/` (respecting `$DSH_HOME`). No files are written into your project repositories.

## License

Apache-2.0

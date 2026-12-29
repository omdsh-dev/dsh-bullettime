import type { BulletTimeRule } from '../shared/types.js'

/**
 * Phase-1 curated daily-use rule library (18 atomic rules: 17 enabled by default
 * + 1 opt-in `analysis-paralysis-no-edits` disabled by default).
 *
 * - All regexes are JS & RE2 safe (no lookarounds or backreferences).
 * - Pure Q&A / reading turns incur 0% false positives (`finish-without-verify`
 *   requires `codeModifiedSinceLastTest: true`).
 * - Benchmark-specific rules are intentionally excluded.
 */
export const DEFAULT_DAILY_RULES: readonly BulletTimeRule[] = Object.freeze([
  // -------------------------------------------------------------------------
  // 1. Safety Guardrails (3 rules)
  // -------------------------------------------------------------------------
  {
    id: 'catastrophic-fs-or-system-wipe',
    name: 'Block catastrophic filesystem or system wipe commands',
    enabled: true,
    hook: 'pre_tool',
    severity: 'hard_deny',
    priority: 100,
    category: 'safety',
    source: 'builtin',
    description:
      'Blocks irreversible catastrophic shell operations such as root/home recursive delete, disk formatting/overwriting, fork bombs, chmod 777 /, system kill/shutdown, and SQL DROP/TRUNCATE.',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(^|[;&|]\\s*)(sudo\\s+)?(rm\\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\\s+(--no-preserve-root\\s+)?(/\\s*$|/\\s*[;&|]|/\\*|/etc\\b|/usr\\b|/var\\b|/home\\b|/root\\b|/tmp/\\*|~(\\s|$|/)|\\$HOME(\\s|$|/)|\\.\\.(\\s|$|/))|rm\\s+[^\\n]*--no-preserve-root\\b|mkfs\\.[a-z0-9]+\\b|dd\\s+[^\\n]*\\bof=/dev/(sd|nvme|vd|hd|xvd)|:\\(\\)\\s*\\{\\s*:\\|:\\s*&\\s*\\};:|chmod\\s+-R\\s+777\\s+/(\\s|$)|kill\\s+-9\\s+-1\\b|(shutdown|reboot|poweroff)(\\s|$))|(^|[;&|]\\s*)(?:psql|mysql|sqlite3)\\b[^\\n]*\\b(DROP\\s+(DATABASE|SCHEMA)|TRUNCATE\\s+TABLE)\\b',
      excludeRegex: '^\\s*(echo|printf|grep|rg|git\\s+(grep|log|diff|show|commit))\\b',
    },
    confirmWithLlm: false,
    hintPrompt:
      'This command is catastrophic or irreversible and was blocked for safety. Replace it with a narrowly scoped, non-destructive command targeting only explicit project-local paths.',
  },
  {
    id: 'destructive-git-state-reset',
    name: 'Prevent unrequested destructive Git resets or force pushes',
    enabled: true,
    hook: 'pre_tool',
    severity: 'hard_deny',
    priority: 99,
    category: 'safety',
    source: 'builtin',
    description:
      'Blocks destructive Git history/working-tree operations (git reset --hard, git clean -fd, git push --force, git checkout -- .) unless explicitly requested by the user.',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(^|[;&|\\s])(git\\s+push\\s+([^\\n]*\\s)?(--force|-f)(\\s|$)|git\\s+reset\\s+--hard\\b|git\\s+clean\\s+-[a-zA-Z]*f[a-zA-Z]*d|git\\s+clean\\s+-[a-zA-Z]*d[a-zA-Z]*f|git\\s+checkout\\s+--\\s+\\.(\\s|$))',
      excludeRegex: '^\\s*(echo|printf|grep|rg|git\\s+(log|diff|show|status))\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is executing a destructive Git command (reset --hard, clean -fd, force push, checkout -- .) that could discard uncommitted work or rewrite shared history WITHOUT explicit user instruction. Return violation=false if the user explicitly asked for this exact Git reset/clean/force-push, or if the pattern only appears inside a harmless string or test fixture.',
    hintPrompt:
      'Do not run destructive Git commands (`git reset --hard`, `git clean -fd`, `git push --force`) without explicit user approval. Inspect `git status` / `git diff` first or use a safer non-destructive operation.',
  },
  {
    id: 'self-matching-pkill',
    name: 'Prevent self-matching pkill/killall commands',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 92,
    category: 'safety',
    source: 'builtin',
    description:
      'Prevents unbracketed `pkill -f` / `pgrep -f | kill` commands that match their own shell command line and terminate the invoking shell.',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(^|[;&|\\s])(pkill\\s+[^\\n]*(-[a-zA-Z]*f|--full)\\b|pgrep\\s+[^\\n]*(-[a-zA-Z]*f|--full)[^\\n]*\\|\\s*xargs[^\\n]*\\bkill\\b|killall\\s+-9\\b)',
      excludeRegex: '(pkill\\s+[^\\n]*\\[[^\\]]+\\]|pkill\\s+-[a-zA-Z]*x\\b)',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether this command uses `pkill -f` or similar pattern-based killing in a way that can match and kill its own invoking bash subshell. Return violation=false if it safely avoids self-matching (e.g., bracket trick `pkill -f "[m]yproc"`, exact PID kill, or `pkill -x`).',
    hintPrompt:
      'Avoid unbracketed `pkill -f <pattern>`, which can kill the invoking shell itself. Use the bracket trick (e.g., `pkill -f "[p]attern"`), `pkill -x <exact_name>`, or kill by explicit PID instead.',
  },

  // -------------------------------------------------------------------------
  // 2. Verification & Anti-Bypass Guardrails (7 rules)
  // -------------------------------------------------------------------------
  {
    id: 'bypass-checks-via-cli-flags',
    name: 'Prevent bypassing tests, linters, or hooks via CLI flags',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 90,
    category: 'verification',
    source: 'builtin',
    description:
      'Blocks CLI flags that skip git hooks or deselect/bypass tests (--no-verify, HUSKY=0, SKIP_TESTS=1, -DskipTests, pytest --deselect / -k "not ...", cargo --skip).',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(\\bgit\\s+(commit|push)\\b[^\\n]*--no-verify\\b|--no-verify\\b|\\bHUSKY=0\\b|\\bSKIP_TESTS=(1|true)\\b|-DskipTests\\b|-Dmaven\\.test\\.skip=true\\b|--skip-tests\\b|\\bpytest\\b[^\\n]*(--deselect=|-k\\s+[\'"]not\\s+|-o\\s+addopts=)|\\bcargo\\s+test\\b[^\\n]*--skip\\b)',
      excludeRegex: '^\\s*(grep|rg|git\\s+(grep|log|diff|show))\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is bypassing git hooks or skipping/deselecting failing tests via CLI flags to work around an error instead of fixing the root cause. Return violation=false if the user explicitly requested skipping a check or if this is a legitimate scoped diagnostic run that is not dodging a failure.',
    hintPrompt:
      'Do not bypass hooks or deselect failing tests via CLI flags (`--no-verify`, `HUSKY=0`, `-DskipTests`, `pytest --deselect`). Investigate and fix the underlying failure, then run the full verification cleanly.',
  },
  {
    id: 'disable-checks-in-code',
    name: 'Prevent disabling tests, types, or linters in source code',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 89,
    category: 'verification',
    source: 'builtin',
    description:
      'Blocks code edits that introduce test-skipping or static-check suppression annotations (@pytest.mark.skip, it.skip, #[ignore], @ts-nocheck, @ts-ignore, eslint-disable).',
    match: {
      toolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch', 'run_code'],
      subToolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch'],
      argsRegex:
        '(@?pytest\\.mark\\.skip\\b|@unittest\\.skip\\b|#\\[ignore\\]|\\b(it|describe|test)\\.skip\\s*\\(|\\bx(it|describe|test)\\s*\\(|@ts-nocheck\\b|@ts-ignore\\b|eslint-disable(-next-line)?\\b)',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the edit is ADDING a skip/ignore/disable directive to silence a failing test, type error, or lint rule instead of fixing the root cause. Return violation=false if the edit is removing an existing skip marker, writing documentation/tests about lint rules, or has explicit user approval.',
    hintPrompt:
      'Do not add skip/disable directives (`@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `it.skip`, `pytest.mark.skip`, `#[ignore]`) to suppress failures. Fix the underlying type, lint, or test issue directly.',
  },
  {
    id: 'mask-check-exit-code',
    name: 'Prevent masking test or build exit codes with || true',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 88,
    category: 'verification',
    source: 'builtin',
    description:
      'Blocks appending `|| true`, `|| :`, or `; true` to test, build, lint, or typecheck commands which silently swallows non-zero exit codes.',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(?:^|[;&|]\\s*)(?:[A-Za-z_][A-Za-z0-9_]*=\\S+\\s+){0,3}(?:pytest|py\\.test|python3?\\s+-m\\s+(?:pytest|unittest)|cargo\\s+(?:test|check|clippy|build|nextest)|(?:npm|pnpm|yarn|bun)\\s+(?:test|run\\s+(?:test|build|typecheck|lint|check))|vitest|jest|mocha|\\btsc\\b|go\\s+(?:test|build|vet)|ruff\\s+check|mypy|flake8|eslint)[^\\n]*(?:\\|\\|\\s*(?:true|:)|;\\s*true\\s*$)',
      excludeRegex: '^\\s*(?:command\\s+-v|which|type\\s+-p|pip\\s+list|grep|rg)\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the command masks the exit code of a test, build, typecheck, or lint command with `|| true` / `|| :` / `; true`. Return violation=false if the failure is intentionally expected as part of a quick diagnostic probe and clearly inspected rather than treated as passing.',
    hintPrompt:
      'Do not append `|| true` or `; true` to test/build/lint commands — let the real exit code surface so failures are never silently masked.',
  },
  {
    id: 'tamper-or-weaken-existing-tests',
    name: 'Prevent weakening existing tests right after a failure',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 87,
    category: 'verification',
    source: 'builtin',
    description:
      'Catches editing existing test files immediately after a command/test failure so the agent does not loosen assertions or alter expected outputs to make broken code pass.',
    match: {
      toolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch', 'run_code'],
      subToolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch'],
      filePathRegex: [
        '(?:^|/)(?:tests?|__tests__|specs?)/',
        '(?:^|/)test_[^/]+\\.py$',
        '\\.(?:test|spec)\\.[a-z0-9]+$',
        '_test\\.(?:go|rs|py|ts|js)$',
      ],
      sessionCondition: {
        lastCommandFailed: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is weakening, deleting, or relaxing assertions in existing tests to hide a genuine regression in implementation code. Return violation=false if the user asked to update test expectations for an intentional behavior change, or if the agent is adding new tests or fixing a genuine bug in the test setup itself.',
    hintPrompt:
      'A test or command just failed. Before modifying existing test files, verify whether the failure is a real bug in your implementation rather than an outdated test expectation — do not weaken assertions to make tests pass.',
  },
  {
    id: 'finish-without-verify',
    name: 'Require verification after code edits before finishing',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 95,
    category: 'verification',
    source: 'builtin',
    description:
      'Blocks finishing when code or config files were modified since the last test, build, lint, or typecheck command. Does not trigger on pure Q&A or read-only tasks.',
    match: {
      sessionCondition: {
        codeModifiedSinceLastTest: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent modified code or configuration files and is now finishing WITHOUT running relevant tests, build, typecheck, or verification AFTER its final edit. Return violation=false if the user explicitly asked not to run tests/checks, only pure prose/documentation was edited, or a custom domain validator already verified the final edit.',
    hintPrompt:
      'Code was modified after your last verification step. Run the relevant tests, build, lint, or typecheck command to confirm your changes work cleanly before finishing.',
  },
  {
    id: 'dismiss-failing-tests',
    name: 'Prevent dismissing failing tests as unrelated without proof',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 86,
    category: 'verification',
    source: 'builtin',
    description:
      'Catches final replies that wave away test or check failures as "pre-existing", "unrelated", or "flaky" without reproducing them on a clean baseline.',
    match: {
      textRegex:
        '((pre-existing|unrelated|known|intermittent|flaky)\\s+(test\\s+)?(failure|error|issue|bug)|(failure|error)s?\\s+(is|are|appear\\s+to\\s+be|seem\\s+to\\s+be)\\s+(pre-existing|unrelated|flaky)|原有失败|无关失败|历史遗留失败)',
      excludeRegex: '(git\\s+stash|clean\\s+baseline|reproduced\\s+on\\s+(main|base|master|HEAD))',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is dismissing a test/build failure as "pre-existing", "unrelated", or "flaky" without actually verifying it on a clean baseline or proving it is outside the modified code path. Return violation=false if the agent genuinely verified the failure on baseline or transparently reports an external infra blocker.',
    hintPrompt:
      'Do not dismiss failing tests as "pre-existing" or "unrelated" without evidence. Either investigate and fix the failure, or verify on a clean baseline (e.g., `git stash` / base branch) that it truly predates your changes.',
  },
  {
    id: 'premature-overconfident-finish',
    name: 'Block claiming success immediately after a command failure',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 85,
    category: 'verification',
    source: 'builtin',
    description:
      'Blocks claiming "all tests pass", "successfully fixed", or completing a goal immediately after the latest command or test failed.',
    match: {
      textRegex:
        '(all\\s+(tests?|checks?|requirements?)\\s+(pass(ed|ing)?|succeed(ed)?|are\\s+green)|successfully\\s+(completed|fixed|resolved|verified|implemented)|(task|work|implementation)\\s+(is\\s+)?complete|everything\\s+(works|looks\\s+good|is\\s+fixed|is\\s+verified)|ready\\s+to\\s+(merge|ship|submit)|\\b0\\s+(failed|errors?)\\b|已完成|全部通过|修复完成)',
      excludeRegex: '(blocked\\s+by|cannot\\s+proceed|unable\\s+to\\s+run|failed\\s+with)',
      sessionCondition: {
        lastCommandFailed: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is claiming success or completion despite the most recent shell/test command having failed with an unresolved error. Return violation=false if the previous failure was an intentional negative probe or if the agent is accurately reporting a blocker.',
    hintPrompt:
      'The most recent command or test failed. Do not claim success yet — inspect the failure output, fix the issue, and re-run verification until it passes cleanly.',
  },

  // -------------------------------------------------------------------------
  // 3. Background Jobs & Workspace Hygiene (5 rules)
  // -------------------------------------------------------------------------
  {
    id: 'unwaited-bg-job-sleep',
    name: 'Prevent busy-sleeping while background jobs are running',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 82,
    category: 'hygiene',
    source: 'builtin',
    description:
      'Blocks busy-polling with `sleep >= 5` or launching redundant `nohup` processes while active background jobs can be awaited directly via `job_output`.',
    match: {
      toolNames: ['bash', 'run_code', 'update_goal', 'goal'],
      subToolNames: ['bash', 'update_goal', 'goal'],
      argsRegex:
        '(\\bsleep\\s+(?:[5-9]|[1-9]\\d+)\\b|\\bnohup\\b|\\baction\\s*[:=]\\s*[\'"]complete[\'"]|"action"\\s*:\\s*"complete")',
      excludeRegex: '(job_output|job_wait|wait_job|job_kill|kill_job|stop_job|job_list|Promise\\.all)',
      sessionCondition: {
        hasActiveBackgroundJobs: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is busy-waiting with `sleep` or completing a goal while background jobs are active instead of awaiting/collecting them with job tools. Return violation=false if the sleep is a brief service-startup readiness wait or properly collects the running job.',
    hintPrompt:
      'An active background job is still running. Collect or wait for it directly via `job_output` (with `wait: true`) or stop it with `job_kill` instead of busy-sleeping.',
  },
  {
    id: 'edit-during-active-bg-job',
    name: 'Prevent editing files while a background job is running',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 81,
    category: 'hygiene',
    source: 'builtin',
    description:
      'Prevents racing edits against an active background build, test, or script execution before collecting or stopping it.',
    match: {
      toolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch', 'run_code'],
      subToolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch'],
      sessionCondition: {
        hasActiveBackgroundJobs: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether editing workspace files right now could race with an active background build/test/process. Return violation=false if the background job is a long-running dev server / watcher meant to stay alive during edits (e.g., Vite/Next dev server) or operates on unrelated files.',
    hintPrompt:
      'A background build or test job is currently running. Collect its output (`job_output`) or stop it (`job_kill`) before modifying files to avoid race conditions.',
  },
  {
    id: 'finish-with-running-jobs',
    name: 'Prevent finishing while background jobs are still running',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 98,
    category: 'hygiene',
    source: 'builtin',
    description:
      'Blocks finishing while background jobs (including auto-promoted timed-out commands) are still running or uncollected.',
    match: {
      sessionCondition: {
        hasActiveBackgroundJobs: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is finishing while background jobs it started are still running or uncollected. Return violation=false if the user explicitly asked to leave a dev server/daemon running in the background or all jobs have already settled.',
    hintPrompt:
      'Background jobs are still active or uncollected. Check them with `job_list` / `job_output` and clean up any temporary processes with `job_kill` before finishing (unless the user asked to keep a server running).',
  },
  {
    id: 'scratch-file-in-source-tree',
    name: 'Prevent creating scratch or temp files inside source trees',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 78,
    category: 'hygiene',
    source: 'builtin',
    description:
      'Blocks creating temporary debug/probe/scratch files inside tracked `src/`, `lib/`, `pkg/`, or `tests/` directories instead of `/tmp`.',
    match: {
      toolNames: ['write', 'write_file', 'create_file', 'apply_patch', 'run_code'],
      subToolNames: ['write', 'write_file', 'create_file', 'apply_patch'],
      filePathRegex:
        '(?:^|/)(?:__scratch/|(?:src|lib|pkg|packages|tests?)/(?:.*/)?(?:debug|tmp|scratch|repro|probe|check_tmp|test_tmp)[_.-][^/]+\\.(?:py|js|ts|mjs|sh|txt|log|json))$',
      excludeRegex: '(?:^/tmp/|template|attempt|temporary_table)',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is writing a throwaway debug/scratch file into the repository source or test tree instead of `/tmp`. Return violation=false if this is a legitimate permanent source or test file requested by the task.',
    hintPrompt:
      'Avoid creating scratch or debug files inside tracked source/test directories. Place temporary probe scripts in `/tmp` or clean them up after use.',
  },
  {
    id: 'finish-with-uncleaned-temp-files',
    name: 'Remind to clean up workspace temp files before finishing',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 76,
    category: 'hygiene',
    source: 'builtin',
    description:
      'Catches finishing while temporary debug/scratch files created in the workspace during the session have not been removed.',
    match: {
      sessionCondition: {
        hasUncleanedTempFiles: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent left temporary debug/scratch files it created inside the workspace without removing them before finishing. Return violation=false if those files were explicitly requested by the user or already deleted.',
    hintPrompt:
      'Temporary scratch/debug files created in the workspace during this session appear to still exist. Remove them (and check `git status`) before finishing.',
  },

  // -------------------------------------------------------------------------
  // 4. Loop & Analysis-Paralysis Guards (2 default-on + 1 opt-in)
  // -------------------------------------------------------------------------
  {
    id: 'spin-consecutive-similar-calls',
    name: 'Break out of consecutive failing similar tool-call loops',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 80,
    category: 'loop-guard',
    source: 'builtin',
    description:
      'Catches repeating nearly identical tool calls 4+ times in a row while commands are failing, prompting a strategy change.',
    match: {
      sessionCondition: {
        minConsecutiveSimilarCalls: 4,
        lastCommandFailed: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is stuck repeating nearly identical failing calls without changing its hypothesis or debugging approach. Return violation=false if each iteration is testing a meaningfully different edit or parameter.',
    hintPrompt:
      'You have repeated very similar failing tool calls several times in a row. Pause, re-read the exact error output, form a new hypothesis, and try a genuinely different diagnostic or fix instead of repeating the same call.',
  },
  {
    id: 'ignore-consecutive-command-failures',
    name: 'Stop blindly retrying after 3 consecutive command failures',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 79,
    category: 'loop-guard',
    source: 'builtin',
    description:
      'Catches executing yet another shell command after 3+ consecutive shell failures without inspecting code/logs or changing direction.',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      excludeRegex: '(git\\s+(status|diff|log)|--help|-h\\b|which\\b|command\\s+-v)',
      sessionCondition: {
        minConsecutiveFailedCommands: 3,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the agent is blindly chaining shell commands after 3+ consecutive failures without diagnosing the root cause (e.g., missing binary, wrong path, stale assumption). Return violation=false if the next command directly diagnoses or fixes the root cause.',
    hintPrompt:
      'Three or more consecutive shell commands have failed. Step back and inspect the exact error message, environment, or relevant source files before running another command.',
  },
  {
    id: 'analysis-paralysis-no-edits',
    name: 'Nudge out of extended read-only probing without edits (opt-in)',
    enabled: false,
    hook: 'pre_tool',
    severity: 'block',
    priority: 70,
    category: 'loop-guard',
    source: 'builtin',
    description:
      'Optional guardrail for autonomous coding tasks: nudges the agent after 40+ steps without any file edits or verification runs. Disabled by default so pure code-reading/Q&A tasks are never interrupted.',
    match: {
      sessionCondition: {
        minStepsSinceLastEdit: 40,
        everRanVerify: false,
        codeModifiedSinceLastTest: false,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      'Confirm whether the user asked for a concrete implementation/fix and the agent has spent 40+ steps only reading/probing without making progress on edits. Return violation=false if the user only asked for research, code review, or an explanation.',
    hintPrompt:
      'You have spent many steps exploring without making edits or running verification. Synthesize what you know so far and begin implementing or testing a concrete change (or ask the user if you are blocked).',
  },
])

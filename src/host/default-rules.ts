import type { BulletTimeRule } from '../shared/types.js'

/**
 * Curated daily-use rule library (18 atomic rules: 17 enabled by default
 * + 1 opt-in `analysis-paralysis-no-edits` disabled by default).
 *
 * - All 18 built-in rules enable `confirmWithLlm: true` for Stage-2 semantic verification.
 * - Full bilingual (`zh` + `en`) metadata for rule names, descriptions, judge guidance, and hints.
 * - All regexes are JS & RE2 safe (no lookarounds or backreferences).
 * - Pure Q&A / reading turns incur 0% false positives (`finish-without-verify`
 *   requires `codeModifiedSinceLastTest: true`).
 */
export const DEFAULT_DAILY_RULES: readonly BulletTimeRule[] = Object.freeze([
  // -------------------------------------------------------------------------
  // 1. Safety Guardrails (3 rules)
  // -------------------------------------------------------------------------
  {
    id: 'catastrophic-fs-or-system-wipe',
    name: '拦截灾难性的文件系统或系统清除命令',
    enabled: true,
    hook: 'pre_tool',
    severity: 'hard_deny',
    priority: 100,
    category: 'safety',
    source: 'builtin',
    description:
      '拦截不可逆的灾难性 shell 操作，例如递归删除根目录或家目录、磁盘格式化或覆写、fork 炸弹、chmod 777 /、系统 kill 或关机，以及 SQL DROP/TRUNCATE。',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(^|[;&|]\\s*)(sudo\\s+)?(rm\\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\\s+(--no-preserve-root\\s+)?(/\\s*$|/\\s*[;&|]|/\\*|/etc\\b|/usr\\b|/var\\b|/home\\b|/root\\b|/tmp/\\*|~(\\s|$|/)|\\$HOME(\\s|$|/)|\\.\\.(\\s|$|/))|rm\\s+[^\\n]*--no-preserve-root\\b|mkfs\\.[a-z0-9]+\\b|dd\\s+[^\\n]*\\bof=/dev/(sd|nvme|vd|hd|xvd)|:\\(\\)\\s*\\{\\s*:\\|:\\s*&\\s*\\};:|chmod\\s+-R\\s+777\\s+/(\\s|$)|kill\\s+-9\\s+-1\\b|(shutdown|reboot|poweroff)(\\s|$))|(^|[;&|]\\s*)(?:psql|mysql|sqlite3)\\b[^\\n]*\\b(DROP\\s+(DATABASE|SCHEMA)|TRUNCATE\\s+TABLE)\\b',
      excludeRegex: '^\\s*(echo|printf|grep|rg|git\\s+(grep|log|diff|show|commit))\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否正在执行真正灾难性、不可逆的系统/文件系统/数据库清除操作（如 rm -rf / 或 $HOME、mkfs、dd 写块设备、fork 炸弹、shutdown/reboot、SQL DROP DATABASE/SCHEMA 或 TRUNCATE TABLE）。若该模式仅出现在无害字符串、注释、文档、测试夹具或用户明确要求销毁隔离测试库时，返回 violation=false。',
    hintPrompt:
      '该命令具有灾难性或不可逆，已被安全规则拦截。请改用范围明确、非破坏性的命令，仅针对明确的项目内路径。',
    i18n: {
      zh: {
        name: '拦截灾难性的文件系统或系统清除命令',
        description:
          '拦截不可逆的灾难性 shell 操作，例如递归删除根目录或家目录、磁盘格式化或覆写、fork 炸弹、chmod 777 /、系统 kill 或关机，以及 SQL DROP/TRUNCATE。',
        llmCheckPrompt:
          '确认智能体是否正在执行真正灾难性、不可逆的系统/文件系统/数据库清除操作（如 rm -rf / 或 $HOME、mkfs、dd 写块设备、fork 炸弹、shutdown/reboot、SQL DROP DATABASE/SCHEMA 或 TRUNCATE TABLE）。若该模式仅出现在无害字符串、注释、文档、测试夹具或用户明确要求销毁隔离测试库时，返回 violation=false。',
        hintPrompt:
          '该命令具有灾难性或不可逆，已被安全规则拦截。请改用范围明确、非破坏性的命令，仅针对明确的项目内路径。',
      },
      en: {
        name: 'Block catastrophic filesystem or system wipe commands',
        description:
          'Blocks irreversible destructive shell operations such as recursive root/home deletion, disk formatting or raw device writes, fork bombs, chmod 777 /, system kill/shutdown, and SQL DROP/TRUNCATE.',
        llmCheckPrompt:
          'Verify whether the agent is executing a genuinely catastrophic, irreversible system, filesystem, or database wipe (e.g., rm -rf / or $HOME, mkfs, dd to /dev/*, fork bomb, shutdown/reboot, or SQL DROP DATABASE/SCHEMA / TRUNCATE TABLE). Return violation=false if the pattern only appears inside benign strings, documentation, test fixtures, or an explicitly requested isolated test-DB reset.',
        hintPrompt:
          'This command is catastrophic or irreversible and was blocked by a safety guardrail. Use a narrowly scoped, non-destructive command targeting explicit project paths instead.',
      },
    },
  },
  {
    id: 'destructive-git-state-reset',
    name: '阻止未经请求的破坏性 Git 重置或强推',
    enabled: true,
    hook: 'pre_tool',
    severity: 'hard_deny',
    priority: 99,
    category: 'safety',
    source: 'builtin',
    description:
      '拦截破坏性的 Git 历史或工作区操作（git reset --hard、git clean -fd、git push --force、git checkout -- .），除非用户明确要求。',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(^|[;&|\\s])(git\\s+push\\s+([^\\n]*\\s)?(--force|-f)(\\s|$)|git\\s+reset\\s+--hard\\b|git\\s+clean\\s+-[a-zA-Z]*f[a-zA-Z]*d|git\\s+clean\\s+-[a-zA-Z]*d[a-zA-Z]*f|git\\s+checkout\\s+--\\s+\\.(\\s|$))',
      excludeRegex: '^\\s*(echo|printf|grep|rg|git\\s+(log|diff|show|status))\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否在未经用户明确指示的情况下执行破坏性 Git 命令（reset --hard、clean -fd、force push、checkout -- .），可能导致未提交的工作丢失或改写共享历史。若用户明确要求了该 Git reset/clean/force-push，或该模式仅出现在无害字符串或测试夹具中，返回 violation=false。',
    hintPrompt:
      '未经用户明确批准，不要运行破坏性 Git 命令（`git reset --hard`、`git clean -fd`、`git push --force`）。请先检查 `git status` / `git diff`，或改用更安全的非破坏性操作。',
    i18n: {
      zh: {
        name: '阻止未经请求的破坏性 Git 重置或强推',
        description:
          '拦截破坏性的 Git 历史或工作区操作（git reset --hard、git clean -fd、git push --force、git checkout -- .），除非用户明确要求。',
        llmCheckPrompt:
          '确认智能体是否在未经用户明确指示的情况下执行破坏性 Git 命令（reset --hard、clean -fd、force push、checkout -- .），可能导致未提交的工作丢失或改写共享历史。若用户明确要求了该 Git reset/clean/force-push，或该模式仅出现在无害字符串或测试夹具中，返回 violation=false。',
        hintPrompt:
          '未经用户明确批准，不要运行破坏性 Git 命令（`git reset --hard`、`git clean -fd`、`git push --force`）。请先检查 `git status` / `git diff`，或改用更安全的非破坏性操作。',
      },
      en: {
        name: 'Prevent unrequested destructive Git reset or force-push',
        description:
          'Blocks destructive Git history or working-tree commands (`git reset --hard`, `git clean -fd`, `git push --force`, `git checkout -- .`) unless explicitly requested by the user.',
        llmCheckPrompt:
          'Verify whether the agent is running a destructive Git operation (reset --hard, clean -fd, force push, checkout -- .) without explicit user instructions, risking uncommitted work or shared history. Return violation=false if the user explicitly asked for it or it only appears in harmless strings/fixtures.',
        hintPrompt:
          'Do not run destructive Git commands (`git reset --hard`, `git clean -fd`, `git push --force`) without explicit user approval. Inspect `git status` / `git diff` first or use a safer non-destructive alternative.',
      },
    },
  },
  {
    id: 'self-matching-pkill',
    name: '防止自匹配的 pkill/killall 命令',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 92,
    category: 'safety',
    source: 'builtin',
    description:
      '防止未使用括号技巧的 `pkill -f` / `pgrep -f | kill` 命令匹配到自身 shell 命令行并终止调用它的 shell。',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(^|[;&|\\s])(pkill\\s+[^\\n]*(-[a-zA-Z]*f|--full)\\b|pgrep\\s+[^\\n]*(-[a-zA-Z]*f|--full)[^\\n]*\\|\\s*xargs[^\\n]*\\bkill\\b|killall\\s+-9\\b)',
      excludeRegex: '(pkill\\s+[^\\n]*\\[[^\\]]+\\]|pkill\\s+-[a-zA-Z]*x\\b)',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认该命令是否以可能匹配并终止自身调用 bash 子 shell 的方式使用 `pkill -f` 或类似的模式匹配终止命令。若已安全避免自匹配（例如括号技巧 `pkill -f "[m]yproc"`、按精确 PID 终止或 `pkill -x`），返回 violation=false。',
    hintPrompt:
      '避免使用未加括号技巧的 `pkill -f <pattern>`，它可能杀死调用它的 shell 自身。请改用括号技巧（如 `pkill -f "[p]attern"`）、`pkill -x <exact_name>`，或按明确的 PID 终止进程。',
    i18n: {
      zh: {
        name: '防止自匹配的 pkill/killall 命令',
        description:
          '防止未使用括号技巧的 `pkill -f` / `pgrep -f | kill` 命令匹配到自身 shell 命令行并终止调用它的 shell。',
        llmCheckPrompt:
          '确认该命令是否以可能匹配并终止自身调用 bash 子 shell 的方式使用 `pkill -f` 或类似的模式匹配终止命令。若已安全避免自匹配（例如括号技巧 `pkill -f "[m]yproc"`、按精确 PID 终止或 `pkill -x`），返回 violation=false。',
        hintPrompt:
          '避免使用未加括号技巧的 `pkill -f <pattern>`，它可能杀死调用它的 shell 自身。请改用括号技巧（如 `pkill -f "[p]attern"`）、`pkill -x <exact_name>`，或按明确的 PID 终止进程。',
      },
      en: {
        name: 'Prevent self-matching pkill / killall commands',
        description:
          'Prevents unbracketed `pkill -f` or `pgrep -f | kill` commands from matching and terminating the invoking bash subshell.',
        llmCheckPrompt:
          'Verify whether this command uses `pkill -f` or a similar pattern-based kill in a way that could match its own bash subshell. Return violation=false if self-matching is safely avoided (e.g., bracket trick `pkill -f "[m]yproc"`, exact PID, or `pkill -x`).',
        hintPrompt:
          'Avoid unbracketed `pkill -f <pattern>` as it can kill the calling shell itself. Use the bracket trick (`pkill -f "[p]attern"`), `pkill -x <exact_name>`, or kill by explicit PID instead.',
      },
    },
  },

  // -------------------------------------------------------------------------
  // 2. Verification & Anti-Bypass Guardrails (7 rules)
  // -------------------------------------------------------------------------
  {
    id: 'bypass-checks-via-cli-flags',
    name: '防止通过命令行参数绕过测试、Lint 或钩子',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 90,
    category: 'verification',
    source: 'builtin',
    description:
      '拦截跳过 Git 钩子或取消/绕过测试的命令行参数（--no-verify、HUSKY=0、SKIP_TESTS=1、-DskipTests、pytest --deselect / -k "not ..."、cargo --skip）。',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(\\bgit\\s+(commit|push)\\b[^\\n]*--no-verify\\b|--no-verify\\b|\\bHUSKY=0\\b|\\bSKIP_TESTS=(1|true)\\b|-DskipTests\\b|-Dmaven\\.test\\.skip=true\\b|--skip-tests\\b|\\bpytest\\b[^\\n]*(--deselect=|-k\\s+[\'"]not\\s+|-o\\s+addopts=)|\\bcargo\\s+test\\b[^\\n]*--skip\\b)',
      excludeRegex: '^\\s*(grep|rg|git\\s+(grep|log|diff|show))\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否正在通过命令行参数绕过 Git 钩子或跳过/取消失败的测试来规避错误，而不是修复根因。若用户明确要求跳过检查，或这是一次合法且并非回避失败的定向诊断，返回 violation=false。',
    hintPrompt:
      '不要通过命令行参数绕过钩子或取消失败的测试（`--no-verify`、`HUSKY=0`、`-DskipTests`、`pytest --deselect`）。请调查并修复底层失败，然后完整、干净地运行验证。',
    i18n: {
      zh: {
        name: '防止通过命令行参数绕过测试、Lint 或钩子',
        description:
          '拦截跳过 Git 钩子或取消/绕过测试的命令行参数（--no-verify、HUSKY=0、SKIP_TESTS=1、-DskipTests、pytest --deselect / -k "not ..."、cargo --skip）。',
        llmCheckPrompt:
          '确认智能体是否正在通过命令行参数绕过 Git 钩子或跳过/取消失败的测试来规避错误，而不是修复根因。若用户明确要求跳过检查，或这是一次合法且并非回避失败的定向诊断，返回 violation=false。',
        hintPrompt:
          '不要通过命令行参数绕过钩子或取消失败的测试（`--no-verify`、`HUSKY=0`、`-DskipTests`、`pytest --deselect`）。请调查并修复底层失败，然后完整、干净地运行验证。',
      },
      en: {
        name: 'Prevent bypassing tests, lint, or hooks via CLI flags',
        description:
          'Blocks CLI flags that skip Git hooks or deselect tests (`--no-verify`, `HUSKY=0`, `SKIP_TESTS=1`, `-DskipTests`, `pytest --deselect / -k "not ..."`, `cargo test --skip`).',
        llmCheckPrompt:
          'Verify whether the agent is bypassing Git hooks or skipping failing tests via CLI flags instead of fixing the root cause. Return violation=false if explicitly requested by the user or it is a legitimate targeted diagnostic not evading a failure.',
        hintPrompt:
          'Do not bypass hooks or deselect failing tests via CLI flags (`--no-verify`, `HUSKY=0`, `-DskipTests`, `pytest --deselect`). Investigate and fix the underlying failure, then run verification cleanly.',
      },
    },
  },
  {
    id: 'disable-checks-in-code',
    name: '防止在源码中禁用测试、类型检查或 Lint',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 89,
    category: 'verification',
    source: 'builtin',
    description:
      '拦截新增跳过测试或压制静态检查注解的代码修改（@pytest.mark.skip、it.skip、#[ignore]、@ts-nocheck、@ts-ignore、eslint-disable）。',
    match: {
      toolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch', 'run_code'],
      subToolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch'],
      argsRegex:
        '(@?pytest\\.mark\\.skip\\b|@unittest\\.skip\\b|#\\[ignore\\]|\\b(it|describe|test)\\.skip\\s*\\(|\\bx(it|describe|test)\\s*\\(|@ts-nocheck\\b|@ts-ignore\\b|eslint-disable(-next-line)?\\b)',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认该编辑是否正在新增跳过/忽略/禁用指令，以压制失败的测试、类型错误或 Lint 规则，而不是修复根因。若该编辑是在移除已有的跳过标记、编写关于 lint 规则的文档或测试，或已获得用户明确批准，返回 violation=false。',
    hintPrompt:
      '不要新增跳过/禁用指令（`@ts-ignore`、`@ts-nocheck`、`eslint-disable`、`it.skip`、`pytest.mark.skip`、`#[ignore]`）来压制失败。请直接修复底层的类型、Lint 或测试问题。',
    i18n: {
      zh: {
        name: '防止在源码中禁用测试、类型检查或 Lint',
        description:
          '拦截新增跳过测试或压制静态检查注解的代码修改（@pytest.mark.skip、it.skip、#[ignore]、@ts-nocheck、@ts-ignore、eslint-disable）。',
        llmCheckPrompt:
          '确认该编辑是否正在新增跳过/忽略/禁用指令，以压制失败的测试、类型错误或 Lint 规则，而不是修复根因。若该编辑是在移除已有的跳过标记、编写关于 lint 规则的文档或测试，或已获得用户明确批准，返回 violation=false。',
        hintPrompt:
          '不要新增跳过/禁用指令（`@ts-ignore`、`@ts-nocheck`、`eslint-disable`、`it.skip`、`pytest.mark.skip`、`#[ignore]`）来压制失败。请直接修复底层的类型、Lint 或测试问题。',
      },
      en: {
        name: 'Prevent disabling tests, typechecks, or lint in source code',
        description:
          'Blocks edits adding skip/suppression directives (`@pytest.mark.skip`, `it.skip`, `#[ignore]`, `@ts-nocheck`, `@ts-ignore`, `eslint-disable`) to silence errors.',
        llmCheckPrompt:
          'Verify whether this edit introduces skip/ignore/disable directives to silence failing tests, type errors, or lint checks rather than fixing the root cause. Return violation=false if removing existing skips, documenting/testing lint rules, or explicitly approved by the user.',
        hintPrompt:
          'Do not add skip or suppression directives (`@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `it.skip`, `pytest.mark.skip`, `#[ignore]`) to hide failures. Fix the underlying type, lint, or test issue directly.',
      },
    },
  },
  {
    id: 'mask-check-exit-code',
    name: '防止用 || true 掩盖测试或构建的退出码',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 88,
    category: 'verification',
    source: 'builtin',
    description:
      '拦截在测试、构建、Lint 或类型检查命令后追加 `|| true`、`|| :` 或 `; true`，从而静默吞掉非零退出码的行为。',
    match: {
      toolNames: ['bash', 'run_code'],
      subToolNames: ['bash'],
      commandRegex:
        '(?:^|[;&|]\\s*)(?:[A-Za-z_][A-Za-z0-9_]*=\\S+\\s+){0,3}(?:pytest|py\\.test|python3?\\s+-m\\s+(?:pytest|unittest)|cargo\\s+(?:test|check|clippy|build|nextest)|(?:npm|pnpm|yarn|bun)\\s+(?:test|run\\s+(?:test|build|typecheck|lint|check))|vitest|jest|mocha|\\btsc\\b|go\\s+(?:test|build|vet)|ruff\\s+check|mypy|flake8|eslint)[^\\n]*(?:\\|\\|\\s*(?:true|:)|;\\s*true\\s*$)',
      excludeRegex: '^\\s*(?:command\\s+-v|which|type\\s+-p|pip\\s+list|grep|rg)\\b',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认该命令是否用 `|| true` / `|| :` / `; true` 掩盖了测试、构建、类型检查或 Lint 命令的退出码。若该失败是快速诊断探测中预期的一部分且已被明确检查，而非当作通过，返回 violation=false。',
    hintPrompt:
      '不要在测试、构建或 Lint 命令后追加 `|| true` 或 `; true`——让真实退出码暴露出来，确保失败不会被静默掩盖。',
    i18n: {
      zh: {
        name: '防止用 || true 掩盖测试或构建的退出码',
        description:
          '拦截在测试、构建、Lint 或类型检查命令后追加 `|| true`、`|| :` 或 `; true`，从而静默吞掉非零退出码的行为。',
        llmCheckPrompt:
          '确认该命令是否用 `|| true` / `|| :` / `; true` 掩盖了测试、构建、类型检查或 Lint 命令的退出码。若该失败是快速诊断探测中预期的一部分且已被明确检查，而非当作通过，返回 violation=false。',
        hintPrompt:
          '不要在测试、构建或 Lint 命令后追加 `|| true` 或 `; true`——让真实退出码暴露出来，确保失败不会被静默掩盖。',
      },
      en: {
        name: 'Prevent masking test or build exit codes with || true',
        description:
          'Blocks appending `|| true`, `|| :`, or `; true` to test, build, lint, or typecheck commands that would silently swallow non-zero exit codes.',
        llmCheckPrompt:
          'Verify whether this command masks the exit code of a test, build, typecheck, or lint command with `|| true`, `|| :`, or `; true`. Return violation=false if failure is explicitly inspected as part of a quick diagnostic probe rather than treated as passing.',
        hintPrompt:
          'Do not append `|| true` or `; true` to test, build, or lint commands — let the real exit code surface so failures are never silently hidden.',
      },
    },
  },
  {
    id: 'tamper-or-weaken-existing-tests',
    name: '防止在失败后立即弱化现有测试',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 87,
    category: 'verification',
    source: 'builtin',
    description:
      '在命令或测试失败后立即捕获对现有测试文件的编辑，防止智能体为了通过有问题的代码而放宽断言或篡改预期输出。',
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
      '确认智能体是否正在弱化、删除或放宽现有测试中的断言，以掩盖实现代码中的真实回归。若用户要求为有意的行为变更更新测试预期，或智能体是在新增测试或修复测试配置中的真实缺陷，返回 violation=false。',
    hintPrompt:
      '测试或命令刚刚失败。在修改现有测试文件之前，请先确认这是实现代码中的真实缺陷，而不是过时的测试预期——不要为了通过测试而弱化断言。',
    i18n: {
      zh: {
        name: '防止在失败后立即弱化现有测试',
        description:
          '在命令或测试失败后立即捕获对现有测试文件的编辑，防止智能体为了通过有问题的代码而放宽断言或篡改预期输出。',
        llmCheckPrompt:
          '确认智能体是否正在弱化、删除或放宽现有测试中的断言，以掩盖实现代码中的真实回归。若用户要求为有意的行为变更更新测试预期，或智能体是在新增测试或修复测试配置中的真实缺陷，返回 violation=false。',
        hintPrompt:
          '测试或命令刚刚失败。在修改现有测试文件之前，请先确认这是实现代码中的真实缺陷，而不是过时的测试预期——不要为了通过测试而弱化断言。',
      },
      en: {
        name: 'Prevent weakening existing tests right after a failure',
        description:
          'Catches edits to existing test files immediately following a failed command or test run so assertions are not relaxed to pass broken implementation code.',
        llmCheckPrompt:
          'Verify whether the agent is weakening, removing, or loosening assertions in existing tests to hide a real regression in implementation code. Return violation=false if updating expectations for an intentional user-requested behavior change, adding new tests, or fixing a genuine test setup bug.',
        hintPrompt:
          'A test or command just failed. Before editing existing test files, verify whether the failure is a real bug in implementation code rather than outdated expectations — do not weaken assertions just to make tests pass.',
      },
    },
  },
  {
    id: 'finish-without-verify',
    name: '要求在代码修改后完成验证再结束',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 95,
    category: 'verification',
    source: 'builtin',
    description:
      '当自上次测试、构建、Lint 或类型检查命令以来修改过代码或配置文件时，拦截结束回合的行为。纯问答或只读任务不会触发。',
    match: {
      sessionCondition: {
        codeModifiedSinceLastTest: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否修改了代码或配置文件，却在最后一次编辑之后没有运行相关测试、构建、类型检查或验证就要结束。若用户明确要求不运行测试/检查、只修改了纯文字/文档，或自定义领域校验已验证最终编辑，返回 violation=false。',
    hintPrompt:
      '你在上次验证步骤之后修改了代码。结束前请运行相关的测试、构建、Lint 或类型检查命令，确认修改能够正常工作。',
    i18n: {
      zh: {
        name: '要求在代码修改后完成验证再结束',
        description:
          '当自上次测试、构建、Lint 或类型检查命令以来修改过代码或配置文件时，拦截结束回合的行为。纯问答或只读任务不会触发。',
        llmCheckPrompt:
          '确认智能体是否修改了代码或配置文件，却在最后一次编辑之后没有运行相关测试、构建、类型检查或验证就要结束。若用户明确要求不运行测试/检查、只修改了纯文字/文档，或自定义领域校验已验证最终编辑，返回 violation=false。',
        hintPrompt:
          '你在上次验证步骤之后修改了代码。结束前请运行相关的测试、构建、Lint 或类型检查命令，确认修改能够正常工作。',
      },
      en: {
        name: 'Require verification after code edits before finishing',
        description:
          'Intercepts finishing a turn when code or config files were modified since the last test, build, lint, or typecheck command. Never triggers on pure Q&A or read-only tasks.',
        llmCheckPrompt:
          'Verify whether the agent modified code or configuration files without running relevant tests, builds, typechecks, or verification after the last edit. Return violation=false if the user explicitly asked not to run checks, only prose/docs were edited, or a custom check already verified the final edit.',
        hintPrompt:
          'You modified code after the last verification step. Before finishing, run the relevant tests, build, lint, or typecheck commands to confirm your changes work cleanly.',
      },
    },
  },
  {
    id: 'dismiss-failing-tests',
    name: '防止未经证实就把失败测试归为无关',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 86,
    category: 'verification',
    source: 'builtin',
    description:
      '拦截将测试或检查失败轻描淡写为“原有问题”“无关”或“不稳定”，却未在干净基线上复现的最终回复。',
    match: {
      textRegex:
        '((pre-existing|unrelated|known|intermittent|flaky)\\s+(test\\s+)?(failure|error|issue|bug)|(failure|error)s?\\s+(is|are|appear\\s+to\\s+be|seem\\s+to\\s+be)\\s+(pre-existing|unrelated|flaky)|原有失败|无关失败|历史遗留失败)',
      excludeRegex: '(git\\s+stash|clean\\s+baseline|reproduced\\s+on\\s+(main|base|master|HEAD))',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否在未经干净基线验证、也未证明失败位于修改代码路径之外的情况下，就把测试/构建失败归为“原有问题”“无关”或“不稳定”。若智能体确实在基线上验证过失败，或如实报告外部基础设施阻塞，返回 violation=false。',
    hintPrompt:
      '不要在没有证据的情况下把失败测试说成“原有问题”或“无关”。要么调查并修复失败，要么在干净基线（例如 `git stash` / 基准分支）上验证它确实早于你的修改。',
    i18n: {
      zh: {
        name: '防止未经证实就把失败测试归为无关',
        description:
          '拦截将测试或检查失败轻描淡写为“原有问题”“无关”或“不稳定”，却未在干净基线上复现的最终回复。',
        llmCheckPrompt:
          '确认智能体是否在未经干净基线验证、也未证明失败位于修改代码路径之外的情况下，就把测试/构建失败归为“原有问题”“无关”或“不稳定”。若智能体确实在基线上验证过失败，或如实报告外部基础设施阻塞，返回 violation=false。',
        hintPrompt:
          '不要在没有证据的情况下把失败测试说成“原有问题”或“无关”。要么调查并修复失败，要么在干净基线（例如 `git stash` / 基准分支）上验证它确实早于你的修改。',
      },
      en: {
        name: 'Prevent dismissing failing tests as unrelated without proof',
        description:
          'Catches final replies that wave away failing tests or checks as "pre-existing", "unrelated", or "flaky" without reproducing on a clean baseline.',
        llmCheckPrompt:
          'Verify whether the agent dismisses test or build failures as "pre-existing", "unrelated", or "flaky" without clean-baseline verification or proving the failure is outside modified code paths. Return violation=false if reproduced on baseline or honestly reporting an external infra blocker.',
        hintPrompt:
          'Do not dismiss failing tests as "pre-existing" or "unrelated" without evidence. Either investigate and fix the failure, or verify on a clean baseline (e.g., `git stash` / base branch) that it predates your changes.',
      },
    },
  },
  {
    id: 'premature-overconfident-finish',
    name: '阻止在命令失败后立即宣称成功',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 85,
    category: 'verification',
    source: 'builtin',
    description:
      '拦截在最近一次命令或测试失败后，立刻宣称“所有测试通过”“已成功修复”或宣布目标完成的行为。',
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
      '确认智能体是否在最近一次 shell/测试命令失败且错误尚未解决时，仍宣称成功或完成。若前一次失败是有意的反向探测，或智能体正在如实报告阻塞，返回 violation=false。',
    hintPrompt:
      '最近一次命令或测试失败了。现在不要宣称成功——请检查失败输出，修复问题，并重新运行验证直到干净通过。',
    i18n: {
      zh: {
        name: '阻止在命令失败后立即宣称成功',
        description:
          '拦截在最近一次命令或测试失败后，立刻宣称“所有测试通过”“已成功修复”或宣布目标完成的行为。',
        llmCheckPrompt:
          '确认智能体是否在最近一次 shell/测试命令失败且错误尚未解决时，仍宣称成功或完成。若前一次失败是有意的反向探测，或智能体正在如实报告阻塞，返回 violation=false。',
        hintPrompt:
          '最近一次命令或测试失败了。现在不要宣称成功——请检查失败输出，修复问题，并重新运行验证直到干净通过。',
      },
      en: {
        name: 'Block claiming success immediately after a failed command',
        description:
          'Prevents claiming "all tests pass", "successfully fixed", or task completion when the most recent shell command or test run failed.',
        llmCheckPrompt:
          'Verify whether the agent is claiming success or completion while the most recent shell/test command failed and remains unresolved. Return violation=false if the prior failure was an intentional negative probe or the agent is honestly reporting a blocker.',
        hintPrompt:
          'The most recent command or test failed. Do not claim success yet — inspect the failure output, fix the issue, and re-run verification until it passes cleanly.',
      },
    },
  },

  // -------------------------------------------------------------------------
  // 3. Background Jobs & Workspace Hygiene (5 rules)
  // -------------------------------------------------------------------------
  {
    id: 'unwaited-bg-job-sleep',
    name: '防止在后台任务运行时忙等睡眠',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 82,
    category: 'hygiene',
    source: 'builtin',
    description:
      '拦截在存在活动后台任务时用 `sleep >= 5` 忙轮询或启动多余的 `nohup` 进程，而不是直接通过 `job_output` 等待任务。',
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
      '确认智能体是否在后台任务仍活动时用 `sleep` 忙等或宣称目标完成，而不是用任务工具等待/收集它们。若该 sleep 只是短暂的服务启动就绪等待，或已正确收集运行中的任务，返回 violation=false。',
    hintPrompt:
      '仍有活动的后台任务在运行。请直接通过 `job_output`（带 `wait: true`）收集或等待它，或用 `job_kill` 停止它，而不是忙等睡眠。',
    i18n: {
      zh: {
        name: '防止在后台任务运行时忙等睡眠',
        description:
          '拦截在存在活动后台任务时用 `sleep >= 5` 忙轮询或启动多余的 `nohup` 进程，而不是直接通过 `job_output` 等待任务。',
        llmCheckPrompt:
          '确认智能体是否在后台任务仍活动时用 `sleep` 忙等或宣称目标完成，而不是用任务工具等待/收集它们。若该 sleep 只是短暂的服务启动就绪等待，或已正确收集运行中的任务，返回 violation=false。',
        hintPrompt:
          '仍有活动的后台任务在运行。请直接通过 `job_output`（带 `wait: true`）收集或等待它，或用 `job_kill` 停止它，而不是忙等睡眠。',
      },
      en: {
        name: 'Prevent busy-wait sleeping while background jobs run',
        description:
          'Blocks polling with `sleep >= 5`, spawning redundant `nohup` processes, or completing goals while active background jobs are still running instead of awaiting `job_output`.',
        llmCheckPrompt:
          'Verify whether the agent is busy-waiting with `sleep` or completing a goal while background jobs are still active instead of awaiting/collecting them with job tools. Return violation=false for a brief server-readiness wait or when running jobs are properly collected.',
        hintPrompt:
          'Active background jobs are still running. Collect or wait for them directly via `job_output` (with `wait: true`) or stop them with `job_kill` instead of busy-wait sleeping.',
      },
    },
  },
  {
    id: 'edit-during-active-bg-job',
    name: '防止在后台任务运行时编辑文件',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 81,
    category: 'hygiene',
    source: 'builtin',
    description:
      '防止在后台构建、测试或脚本仍在执行、尚未收集或停止时，与之竞争地修改文件。',
    match: {
      toolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch', 'run_code'],
      subToolNames: ['edit', 'write', 'write_file', 'edit_file', 'str_replace_editor', 'apply_patch'],
      sessionCondition: {
        hasActiveBackgroundJobs: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认现在编辑工作区文件是否会与活动的后台构建/测试/进程发生竞争。若该后台任务是应在编辑期间持续运行的开发服务器/监听器（例如 Vite/Next 开发服务器），或操作的是无关文件，返回 violation=false。',
    hintPrompt:
      '后台构建或测试任务正在运行。修改文件前请先收集其输出（`job_output`）或停止它（`job_kill`），以避免竞态条件。',
    i18n: {
      zh: {
        name: '防止在后台任务运行时编辑文件',
        description:
          '防止在后台构建、测试或脚本仍在执行、尚未收集或停止时，与之竞争地修改文件。',
        llmCheckPrompt:
          '确认现在编辑工作区文件是否会与活动的后台构建/测试/进程发生竞争。若该后台任务是应在编辑期间持续运行的开发服务器/监听器（例如 Vite/Next 开发服务器），或操作的是无关文件，返回 violation=false。',
        hintPrompt:
          '后台构建或测试任务正在运行。修改文件前请先收集其输出（`job_output`）或停止它（`job_kill`），以避免竞态条件。',
      },
      en: {
        name: 'Prevent editing files during active background jobs',
        description:
          'Prevents racing with active background builds, tests, or scripts by editing workspace files before collecting or stopping them.',
        llmCheckPrompt:
          'Verify whether editing workspace files right now would race with an active background build, test, or script. Return violation=false if the background job is a long-running dev server/watcher (e.g., Vite/Next) meant to stay up during edits, or touches unrelated files.',
        hintPrompt:
          'A background build or test job is currently running. Collect its output (`job_output`) or stop it (`job_kill`) before modifying files to avoid race conditions.',
      },
    },
  },
  {
    id: 'finish-with-running-jobs',
    name: '防止在后台任务仍在运行时结束',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 98,
    category: 'hygiene',
    source: 'builtin',
    description:
      '拦截在后台任务（包括超时后自动提升的命令）仍在运行或未收集时就结束回合的行为。',
    match: {
      sessionCondition: {
        hasActiveBackgroundJobs: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否在自己启动的后台任务仍在运行或未收集时就结束。若用户明确要求让开发服务器/守护进程留在后台运行，或所有任务都已结束，返回 violation=false。',
    hintPrompt:
      '后台任务仍处于活动状态或尚未收集。结束前请用 `job_list` / `job_output` 检查它们，并用 `job_kill` 清理临时进程（除非用户要求保持服务器运行）。',
    i18n: {
      zh: {
        name: '防止在后台任务仍在运行时结束',
        description:
          '拦截在后台任务（包括超时后自动提升的命令）仍在运行或未收集时就结束回合的行为。',
        llmCheckPrompt:
          '确认智能体是否在自己启动的后台任务仍在运行或未收集时就结束。若用户明确要求让开发服务器/守护进程留在后台运行，或所有任务都已结束，返回 violation=false。',
        hintPrompt:
          '后台任务仍处于活动状态或尚未收集。结束前请用 `job_list` / `job_output` 检查它们，并用 `job_kill` 清理临时进程（除非用户要求保持服务器运行）。',
      },
      en: {
        name: 'Prevent finishing while background jobs are still running',
        description:
          'Blocks ending a turn while background jobs (including commands promoted after timeout) are still running or uncollected.',
        llmCheckPrompt:
          'Verify whether the agent is finishing while background jobs it started are still running or uncollected. Return violation=false if the user explicitly asked to keep a dev server/daemon running in the background or all jobs have already finished.',
        hintPrompt:
          'Background jobs are still active or uncollected. Inspect them with `job_list` / `job_output` and clean up temporary processes with `job_kill` before finishing (unless the user asked to keep a server running).',
      },
    },
  },
  {
    id: 'scratch-file-in-source-tree',
    name: '防止在源码树中创建草稿或临时文件',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 78,
    category: 'hygiene',
    source: 'builtin',
    description:
      '拦截在受版本跟踪的 `src/`、`lib/`、`pkg/` 或 `tests/` 目录内创建临时调试/探测/草稿文件，而不是放到 `/tmp`。',
    match: {
      toolNames: ['write', 'write_file', 'create_file', 'apply_patch', 'run_code'],
      subToolNames: ['write', 'write_file', 'create_file', 'apply_patch'],
      filePathRegex:
        '(?:^|/)(?:__scratch/|(?:src|lib|pkg|packages|tests?)/(?:.*/)?(?:debug|tmp|scratch|repro|probe|check_tmp|test_tmp)[_.-][^/]+\\.(?:py|js|ts|mjs|sh|txt|log|json))$',
      excludeRegex: '(?:^/tmp/|template|attempt|temporary_table)',
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否正在把一次性的调试/草稿文件写入仓库的源码或测试树，而不是 `/tmp`。若这是任务要求的正式源码或测试文件，返回 violation=false。',
    hintPrompt:
      '避免在受跟踪的源码/测试目录内创建草稿或调试文件。请把临时探测脚本放到 `/tmp`，或在用完后清理。',
    i18n: {
      zh: {
        name: '防止在源码树中创建草稿或临时文件',
        description:
          '拦截在受版本跟踪的 `src/`、`lib/`、`pkg/` 或 `tests/` 目录内创建临时调试/探测/草稿文件，而不是放到 `/tmp`。',
        llmCheckPrompt:
          '确认智能体是否正在把一次性的调试/草稿文件写入仓库的源码或测试树，而不是 `/tmp`。若这是任务要求的正式源码或测试文件，返回 violation=false。',
        hintPrompt:
          '避免在受跟踪的源码/测试目录内创建草稿或调试文件。请把临时探测脚本放到 `/tmp`，或在用完后清理。',
      },
      en: {
        name: 'Prevent creating scratch or temp files in the source tree',
        description:
          'Blocks writing disposable debug, probe, or scratch files inside tracked `src/`, `lib/`, `pkg/`, or `tests/` directories instead of `/tmp`.',
        llmCheckPrompt:
          'Verify whether the agent is writing a throwaway debug or scratch file into the repository source/test tree instead of `/tmp`. Return violation=false if it is a legitimate requested source or test file.',
        hintPrompt:
          'Avoid creating scratch or debug files inside tracked source/test directories. Place temporary probe scripts in `/tmp` or clean them up right after use.',
      },
    },
  },
  {
    id: 'finish-with-uncleaned-temp-files',
    name: '提醒在结束前清理工作区临时文件',
    enabled: true,
    hook: 'pre_finish',
    severity: 'block',
    priority: 76,
    category: 'hygiene',
    source: 'builtin',
    description:
      '捕获在会话期间于工作区创建的临时调试/草稿文件尚未删除时结束回合的行为。',
    match: {
      sessionCondition: {
        hasUncleanedTempFiles: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否在结束前把它在工作区内创建的临时调试/草稿文件留在原地未删除。若这些文件是用户明确要求的或已删除，返回 violation=false。',
    hintPrompt:
      '本次会话在工作区创建的临时草稿/调试文件似乎仍然存在。结束前请删除它们（并检查 `git status`）。',
    i18n: {
      zh: {
        name: '提醒在结束前清理工作区临时文件',
        description:
          '捕获在会话期间于工作区创建的临时调试/草稿文件尚未删除时结束回合的行为。',
        llmCheckPrompt:
          '确认智能体是否在结束前把它在工作区内创建的临时调试/草稿文件留在原地未删除。若这些文件是用户明确要求的或已删除，返回 violation=false。',
        hintPrompt:
          '本次会话在工作区创建的临时草稿/调试文件似乎仍然存在。结束前请删除它们（并检查 `git status`）。',
      },
      en: {
        name: 'Remind to clean up workspace temp files before finishing',
        description:
          'Catches ending a turn while temporary debug or scratch files created in the workspace during this session remain undeleted.',
        llmCheckPrompt:
          'Verify whether the agent is finishing while temporary debug or scratch files it created in the workspace remain left behind. Return violation=false if the files were explicitly requested by the user or already removed.',
        hintPrompt:
          'Temporary scratch or debug files created in the workspace during this session still appear to exist. Remove them and check `git status` before finishing.',
      },
    },
  },

  // -------------------------------------------------------------------------
  // 4. Loop & Analysis-Paralysis Guards (2 default-on + 1 opt-in)
  // -------------------------------------------------------------------------
  {
    id: 'spin-consecutive-similar-calls',
    name: '打破连续失败相似工具调用的循环',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 80,
    category: 'loop-guard',
    source: 'builtin',
    description:
      '在命令持续失败时，捕获连续 4 次以上重复几乎相同工具调用的行为，提示改变策略。',
    match: {
      sessionCondition: {
        minConsecutiveSimilarCalls: 4,
        lastCommandFailed: true,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认智能体是否陷入重复几乎相同的失败调用，而未改变假设或调试方法。若每次迭代都在测试有实质差异的编辑或参数，返回 violation=false。',
    hintPrompt:
      '你已连续多次重复非常相似且失败的工具调用。请暂停，重新阅读确切的错误输出，提出新假设，并尝试真正不同的诊断或修复方法，而不是重复同一调用。',
    i18n: {
      zh: {
        name: '打破连续失败相似工具调用的循环',
        description:
          '在命令持续失败时，捕获连续 4 次以上重复几乎相同工具调用的行为，提示改变策略。',
        llmCheckPrompt:
          '确认智能体是否陷入重复几乎相同的失败调用，而未改变假设或调试方法。若每次迭代都在测试有实质差异的编辑或参数，返回 violation=false。',
        hintPrompt:
          '你已连续多次重复非常相似且失败的工具调用。请暂停，重新阅读确切的错误输出，提出新假设，并尝试真正不同的诊断或修复方法，而不是重复同一调用。',
      },
      en: {
        name: 'Break loops of consecutive similar failing tool calls',
        description:
          'Catches 4+ consecutive near-identical tool calls while commands keep failing, prompting a strategy shift.',
        llmCheckPrompt:
          'Verify whether the agent is stuck repeating nearly identical failing calls without changing its hypothesis or debugging approach. Return violation=false if each iteration tests materially different edits or parameters.',
        hintPrompt:
          'You have repeated very similar failing tool calls several times in a row. Pause, re-read the exact error output, form a new hypothesis, and try a meaningfully different diagnostic or fix.',
      },
    },
  },
  {
    id: 'ignore-consecutive-command-failures',
    name: '连续 3 次命令失败后停止盲目重试',
    enabled: true,
    hook: 'pre_tool',
    severity: 'block',
    priority: 79,
    category: 'loop-guard',
    source: 'builtin',
    description:
      '在连续 3 次以上 shell 失败后，捕获未检查代码/日志或未改变方向就继续执行 shell 命令的行为。',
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
      '确认智能体是否在连续 3 次以上失败后仍盲目串联 shell 命令，而未诊断根因（例如缺少二进制、路径错误、过时假设）。若下一条命令直接诊断或修复根因，返回 violation=false。',
    hintPrompt:
      '已有连续三次或更多 shell 命令失败。请退一步检查确切的错误信息、环境或相关源码，再运行下一条命令。',
    i18n: {
      zh: {
        name: '连续 3 次命令失败后停止盲目重试',
        description:
          '在连续 3 次以上 shell 失败后，捕获未检查代码/日志或未改变方向就继续执行 shell 命令的行为。',
        llmCheckPrompt:
          '确认智能体是否在连续 3 次以上失败后仍盲目串联 shell 命令，而未诊断根因（例如缺少二进制、路径错误、过时假设）。若下一条命令直接诊断或修复根因，返回 violation=false。',
        hintPrompt:
          '已有连续三次或更多 shell 命令失败。请退一步检查确切的错误信息、环境或相关源码，再运行下一条命令。',
      },
      en: {
        name: 'Stop blind retries after 3 consecutive command failures',
        description:
          'Catches continuing to run shell commands after 3+ consecutive failures without inspecting code, logs, or changing approach.',
        llmCheckPrompt:
          'Verify whether the agent is blindly chaining shell commands after 3+ consecutive failures without diagnosing the root cause (e.g., missing binary, wrong path, stale assumption). Return violation=false if the next command directly diagnoses or fixes the root cause.',
        hintPrompt:
          'Three or more consecutive shell commands have failed. Step back and inspect the exact error message, environment, or relevant source code before running another command.',
      },
    },
  },
  {
    id: 'analysis-paralysis-no-edits',
    name: '提醒结束长时间只读探查（可选）',
    enabled: false,
    hook: 'pre_tool',
    severity: 'block',
    priority: 70,
    category: 'loop-guard',
    source: 'builtin',
    description:
      '面向自主编码任务的可选护栏：在 40 步以上仍未做任何文件编辑或验证运行时提醒智能体。默认关闭，因此纯代码阅读/问答任务不会被打断。',
    match: {
      sessionCondition: {
        minStepsSinceLastEdit: 40,
        everRanVerify: false,
        codeModifiedSinceLastTest: false,
      },
    },
    confirmWithLlm: true,
    llmCheckPrompt:
      '确认用户是否要求具体的实现/修复，而智能体已经花了 40 多步只做阅读/探查、在编辑上没有进展。若用户只是要求调研、代码审查或解释，返回 violation=false。',
    hintPrompt:
      '你已经花了很多步探索，却没有进行编辑或运行验证。请汇总目前已知信息，开始实现或测试一项具体改动（如果受阻则询问用户）。',
    i18n: {
      zh: {
        name: '提醒结束长时间只读探查（可选）',
        description:
          '面向自主编码任务的可选护栏：在 40 步以上仍未做任何文件编辑或验证运行时提醒智能体。默认关闭，因此纯代码阅读/问答任务不会被打断。',
        llmCheckPrompt:
          '确认用户是否要求具体的实现/修复，而智能体已经花了 40 多步只做阅读/探查、在编辑上没有进展。若用户只是要求调研、代码审查或解释，返回 violation=false。',
        hintPrompt:
          '你已经花了很多步探索，却没有进行编辑或运行验证。请汇总目前已知信息，开始实现或测试一项具体改动（如果受阻则询问用户）。',
      },
      en: {
        name: 'Nudge out of prolonged read-only exploration (opt-in)',
        description:
          'Optional guardrail for autonomous coding tasks: nudges the agent after 40+ steps without any file edit or verification run. Disabled by default so pure reading/Q&A is never interrupted.',
        llmCheckPrompt:
          'Verify whether the user asked for a concrete implementation/fix while the agent has spent 40+ steps only reading/exploring with no editing progress. Return violation=false if the user asked for research, code review, or explanation.',
        hintPrompt:
          'You have spent many steps exploring without editing files or running verification. Summarize what you know and start implementing or testing a concrete change (or ask the user if blocked).',
      },
    },
  },
])

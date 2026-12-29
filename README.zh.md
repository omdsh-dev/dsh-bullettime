# dsh-bullettime

[English README](README.md)

**BulletTime（时间停止）** 是面向 **DeepSeek Harness (DSH)** 的公开插件，提供日常开发场景下的运行时时间停止护栏、重试后原生 Hint 注入、独立规则题库页面，以及类似 SideChat 的缓存复用规则总结能力。

## 核心特性

- **Stage-1 零开销确定性拦截**：完整支持 `pre_tool` / `pre_finish` 规则匹配、PTC `run_code` 代码调用解析、文件路径规则与会话状态追踪（95%+ 常规回合 0ms / 0 额外 Token 开销）。
- **Stage-2 双模式语义复核**：
  - 未配置独立 Judge 模型时，**默认复用当前会话完整前缀**（高命中 KV Cache、保留早期用户指令，避免误拦用户明确要求的操作）。
  - 在设置中填写轻量独立 Judge 模型后，自动切换为精简 6 条上下文快速复核。
- **默认最多静默重试 3 次 → 原生拦截并直接注入 Hint**：
  - 前 3 次违规静默丢弃并复用 KV Cache 重试，成功则零污染。
  - 若 3 次后仍违规：
    - `pre_tool`：通过 `tools/pre-execute` 拦截并返回规则的 `hintPrompt`（违规工具不会执行，模型立刻按 Hint 修正）。
    - `pre_finish`：通过 `agent/turn-stopping` 注入纠偏 Hint 续步（单轮限注 1 次防死循环）。
    - `hard_deny`：统一在 `tools/pre-execute` 硬拒绝并附带安全替代 Hint。
- **完整适配 DSH Web**：
  - **对话实时进度条 + 一键「放行本次」**：在复核/重试期间展示轻量进度条，支持一键跳过本次拦截防误拦干等；回合结束后仅在发生触发时展示可折叠摘要徽章。
  - **Turn-Tail「总结规则」按钮 + 右侧边栏 SideChat 面板**：点击任意回合底部的「总结规则」，基于 DSH 原生 `SessionData.fork`（`origin: 'side'`，复用当前回合 KV Cache，不影响主会话）直接在右侧边栏打开实时反思对话，支持继续多轮追问微调规则并在面板内一键合入或驳回。
  - **左侧导航栏独立页面 `BulletTime`**：内置 **规则库**（搜索、开关、新建/编辑、实时正则与 ReDoS 体检、JSON 导入导出、恢复默认）、**总结与待审草案**（Diff 审阅、历史反思重开、一键回滚快照）、**拦截审计** 与 **设置**。
- **手动优先的自动维护开关**：
  - **触发策略**：默认「手动点 Turn-Tail 按钮」；可选「回合结束按信号自动触发」。
  - **合入策略**：默认「手动审阅合入」；可选「自动合入（每次合入自动生成回滚快照，且禁止自动合入无 Stage-2 确认的 `hard_deny` 规则）」。
- **第一期内置 18 条日常开发规则**：默认启用 17 条（安全防护、验证防绕过、后台任务与临时文件卫生、防死循环）+ 1 条默认关闭的可选规则（`analysis-paralysis-no-edits`），纯问答与代码阅读零误触。

## 安装与开发

```bash
dsh plugin add dsh-bullettime
```

本地构建与测试：

```bash
npm install
npm run typecheck
npm run build
npm test
```

## 数据存储

所有自定义规则、开关覆盖、待审草案、反思记录、审计日志与回滚快照统一存放在 `~/.dsh/bullettime/`（尊重 `$DSH_HOME`），不向用户项目目录写入任何文件。

## License

Apache-2.0

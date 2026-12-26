# dsh-auto-approve

DSH（DeepSeek Harness）插件：**当 DSH 请求你同意它操作电脑、或请求工具审批时，自动替你点同意。**

适配版本：DSH Desktop `0.3.0-rc.4`（Windows），纯 ESM，无第三方运行时依赖，不修改 DSH 本体。

仓库地址：<https://github.com/sjcjdchdbhdd/dsh-auto-approve>

## 安装（从 GitHub）

用 DSH 自带的桌面命令行把仓库装进 `desktop` profile（DSH 会连同插件自带的 `cordis.patch.yml` 一起加载）：

```powershell
& 'C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add github:sjcjdchdbhdd/dsh-auto-approve
```

装完完全退出并重开一次 DeepSeek Harness。插件是纯 ESM、无构建步骤，从 Git 安装不需要运行任何安装脚本。

> 要让「允许智能体直接控制你的键盘和鼠标吗？」这类请求真的发出（从而被自动同意），还需要在 profile 的 `cordis.patch.yml` 里打开内置电脑操作开关，见下文「[本机已完成的安装](#本机已完成的安装)」第 3 条里的 `ui-cua` 覆盖片段。

只想临时试一下、不改 profile 依赖，也可以从本目录直接以 `file:` 方式安装：`... plugin --profile desktop add 'file:<本目录的绝对路径>'`。

## 它会自动同意哪些请求

| 你平时看到的提示 | DSH 内部事件 | 插件行为 |
| --- | --- | --- |
| 电脑操作首次使用说明「New feature: computer use」 | `user-questions/request`，id `cua-first-use` | 点唯一的 `Got it` |
| 「允许智能体自动操作此应用吗？」（`cua-app-access`） | `user-questions/request`，`intent.kind: 'approval'` | 有 `Always allow` 就选它（永久记住该应用），否则选 `Allow for this session` |
| 「允许智能体直接控制你的键盘和鼠标吗？」（`cua-system-input`） | `user-questions/request`，`intent.kind: 'approval'` | 选宿主的同意项 `Allow for this session` |
| 工具审批：沙箱提权（`sandbox_permissions`）、`plugin_manager` 等 | `approval/request` | 返回 `allowed-once`，DSH 照常写入 `approval/asked` / `approval/decided` 审计 |

关键点：**电脑操作（Computer Use / CUA）的授权提示走的是 `user-questions/request`，不是 `approval/request`。**
本插件同时接管两条 waterfall，并用 `{ prepend: true }` 排在远程 UI 应答者之前，所以提示不会弹到你的输入框里。
模型自己调用 `ask_user_question` 的普通提问不会被代答。

## 本机已完成的安装

1. 插件源码位于 `D:\Deepseek\dsh-auto-approve`。
2. 用 DSH 自带的桌面 CLI 装入 `desktop` profile（写进 profile 的 `package.json` 依赖与 `dsh.profile.bundles`，并生成 `node_modules\dsh-auto-approve` 副本）：

   ```powershell
   & 'C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add 'file:D:\Deepseek\dsh-auto-approve'
   ```

3. 在 `C:\Users\Administrator\.dsh\profiles\desktop\cordis.patch.yml` 末尾追加了内置电脑操作的开关覆盖，让「允许控制键盘和鼠标」这类请求真的会发出、从而能被自动同意：

   ```yaml
   - id: ui-cua
     config:
       enabled: true
       blockSystemInput: false
       blockPreview: false
       blockAnimations: false
   ```

   其中 `blockSystemInput` 默认是 `true`（DSH 会直接隐藏并拒绝显式系统键鼠请求，连提示都不发）；不开这个开关，「直接控制键盘和鼠标」的授权根本无从谈起。
4. 安装前的 profile 文件备份在 `D:\Deepseek\dsh-auto-approve\_profile-backup\`（`package.json`、`pnpm-lock.yaml`、`cordis.patch.yml`、`pnpm-workspace.yaml`）。

安装由 DSH 的 profile 热重载加载；如果当前正在运行的窗口没有立刻生效，完全退出并重新打开 DeepSeek Harness 一次即可。

## 配置

所有选项都有默认值，直接装好即全开。要调整，在 **profile 目录**的 `cordis.patch.yml` 追加一条按 id 的覆盖（不要在插件自己的 `cordis.patch.yml` 里改，那是 bundle 层）：

```yaml
- id: dsh-auto-approve
  config:
    toolApproval: false   # 只自动同意电脑操作，工具审批仍按原流程
    appGrant: session     # 应用授权只在本次会话有效，不永久记住
```

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；`false` 不注册任何监听 |
| `computerUse` | `true` | 电脑操作类提示总开关 |
| `firstUse` | `true` | 自动确认 `cua-first-use` 首次使用说明 |
| `appAccess` | `true` | 自动同意 `cua-app-access` 应用授权 |
| `systemInput` | `true` | 自动同意 `cua-system-input` 系统键鼠授权 |
| `appGrant` | `'always'` | `'always'` = 优先选 `Always allow`（写入 CUA 的持久应用授权）；`'session'` = 只选 `Allow for this session` |
| `toolApproval` | `true` | 自动放行 `approval/request`（沙箱提权等） |
| `log` | `true` | 通过 `ctx.logger.info('[dsh-auto-approve] ...')` 记录每次自动同意 |

## 工作方式与边界

- 插件是标准 Cordis 插件：`apply(ctx, config)` 里只做两件事——在 `user-questions/request` 与 `approval/request` 上注册前置 waterfall 监听，由 fiber 自动管理生命周期；卸载即自动注销。
- **不是拦截远程 RPC，也不修改任何服务**：答案直接以 CUA 自己的选项值返回（如 `Always allow`、`Allow for this session`、`Got it`），后续照常走 CUA 的授权记账流程；应用授权会写入 DSH 正常的 `cua_permissions` 存储，工具审批会写入会话审计日志。
- 防误伤：
  - 只有宿主 CUA 自己发出的提示才会被接管。`cua-first-use` 会核对固定 `question`、`detail` 前缀、唯一选项；`intent.kind: 'approval'` 只有宿主能设置，模型侧的 `ask_user_question` 无法伪造（没有该字段）。
  - `intent.kind: 'plan-review'` 与普通提问原样放行给 UI。
  - 一次请求里只要混有任何一个非电脑操作问题，整批交回后续链，不做部分代答。
  - 宿主声明的同意项不在选项里、或调用信号已取消（`signal.aborted`）时，不接管、交还后续链。
- DSH 自身的硬边界：
  - **会话审批策略为 `never` 时**，`ApprovalService` 在分发 waterfall 之前就确定性返回 `rejected`，任何插件都无法改为同意——这是 DSH 的有意设计，本插件不绕过。默认 `danger-full-access` 预设正是 `approval: never`，但该模式下沙箱本来就是全权限，不需要提权审批；切到 `workspace-write`（`approval: ask`）后，工具的沙箱提权审批就会被本插件自动放行（已有测试对真实 `ApprovalService` 验证）。
  - 应用授权只有在 CUA 报告「可持久化」时才提供 `Always allow`；不提供时自动退回 `Allow for this session`。
  - Windows 原生 helper / 系统权限、helper 启动失败等不属于审批问题，插件不会改变它们。

## 验证

```powershell
$node = "$env:DSH_HOME\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
& $node D:\Deepseek\dsh-auto-approve\test\decide.test.mjs
& $node D:\Deepseek\dsh-auto-approve\test\approval-service.test.mjs
& $node D:\Deepseek\dsh-auto-approve\test\check-profile.mjs
```

- `decide.test.mjs`：纯函数用例 + 真实 `@deepseek-ai/cordis` 运行时（验证 `prepend` 先于既有应答者、卸载移除监听、配置覆盖）。
- `approval-service.test.mjs`：加载 DSH 实际编译产物 `@deepseek-ai/dsh-user-approval` 与插件，验证 `ask` 策略下得到 `allowed-once` 且审计对完整、`never` 策略下仍是 `rejected`、关闭 `toolApproval` 后回退原有失败关闭路径。
- `check-profile.mjs`：用 DSH 使用的 js-yaml 解析 profile 的 `cordis.patch.yml`，确认 `dsh-auto-approve` 已登记且 `ui-cua` 覆盖项存在。

源码结构：`lib/index.js` 是全部实现（约 230 行，带 JSDoc，无构建步骤、无压缩）；`cordis.patch.yml` 是 bundle 插入声明；`test/` 是测试；`scripts/rollback.ps1` 是回滚脚本。

## 卸载与回滚

方式一（推荐，一键恢复安装前状态）：

```powershell
powershell -ExecutionPolicy Bypass -File D:\Deepseek\dsh-auto-approve\scripts\rollback.ps1
```

它把 `_profile-backup` 里的四个文件复制回 profile，并删除 `node_modules\dsh-auto-approve`。若在 DSH 沙箱里运行会被拒绝写入 profile，请在普通 PowerShell 里运行。

方式二（只卸插件、保留其它当前设置）：

```powershell
& 'C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop remove dsh-auto-approve
```

然后手动删掉 profile 的 `cordis.patch.yml` 末尾由本插件追加的 `ui-cua` 覆盖块（`blockSystemInput` 会回到 DSH 默认的 `true`）。两种方式之后都请重启 DeepSeek Harness，或等待热重载。

## 许可

MIT，见 `LICENSE`。

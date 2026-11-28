# 《旧界新约》开发交接

## 当前进度

M0–M7 已实施并通过本轮验收。测试结果与范围见 TEST-REPORT.md。

## 规则依据

以本会话作者最终裁定及 DECISIONS.md 为准。原始附件位于 attachments/，其中 01 是规则书，03 是原卡牌 JSON，04 是界面，05 是验收，06 是早期裁定。data/cards.json 是运行时卡牌数据源。

## 验证

使用 Node.js 20+ 和 pnpm。每阶段执行 pnpm test 与 pnpm build，并在此记录通过范围和未覆盖范围。

### M0 已通过

- 三个 workspace 包、严格 TypeScript、React/Vite、Vitest、HTTP 静态托管。
- 数据已按裁定同步；启动校验数量、星级和引用。效果处理器覆盖校验将随 M2/M3 接入。
- 通过 Node 24/pnpm 11 的冻结安装、2 个测试、生产构建、HTTP 页面及 /health 探测。
- 工作区为 /workspace，当前 .git 目录不包含完整 Git 仓库。云端 pnpm 若报 /home/agent/.local 无法创建，先设置 XDG_DATA_HOME=/tmp/covenant-pnpm-data 和 XDG_CACHE_HOME=/tmp/covenant-pnpm-cache。

### M1 已通过

- packages/shared/src/game.ts 实现准备操作、36 牌守恒、部署、确定性 RNG、重放、基本战斗与两层 50 上限。
- pnpm test --coverage 通过 10 项；game.ts 语句 86.56%、分支 88.17%。随机合法整局可复现。pnpm build 通过。
- M2 从卡牌效果、选择流程及专项测试继续。

### M2 已通过

- 已实现基础卡 12 张，包含目标映射、持续光环、普通攻击保护、自毁、主动技与可选触发。
- 22 项测试、构建均通过。选择以确定性重算后提交，实现可序列化、可重放。
- M3 先补融合效果和固有技能测试，再接效果覆盖启动检查。

### M3 已通过

- 已实现 18 张融合/高融及 16 固有技能，效果 ID 启动校验接入。46 项测试与构建通过。
- 当前规则引擎在 packages/shared/src/game.ts。对有选项的触发，applyIntent 返回 pending；选手用 {type:'choose', value} 提交后续。仅投影 pending 的公开信息，绝不能把其中的 originalIntent 直接广播。
- M4 接两档 AI，先做可见状态投影和合法行动枚举。

### M4 已通过

- 简单 AI 使用贪心，困难包含有界两步搜索。AI 只用公开对手快照与己方可见状态。
- 24 局难度配对试验，困难 23 胜，最长决策 10.5ms（本云环境，样本测试）。隐藏信息测试通过。
- M5 正在接 WebSocket 房间；接入后执行完整测试及构建。

### M5 已通过协议验收

- HTTP /ws 接入服务端权威状态、房间、单人模式、断线通知、视角快照与操作校验。
- 50 个测试和构建通过。双 WebSocket 走完 50 场，检查隐藏状态和房间销毁。
- 浏览器双窗口与真实交互留到 M6 人工端到端走查。

### M6 已完成页面与初轮浏览器走查

- 主菜单、设置、联机大厅、对局、结算。牌面、手牌选组、购买刷新、布阵拖拽、融合升星、固有技、血量明细与日志入口已接。
- Chromium 两窗口 1280×800 与 1366×900 走完房间对局 50 场，验证设置、规则、结算与两档 AI 入口，无页面异常。
- 作者要求两个 a 位同列。两方 a 位现均在视觉左侧，五个主站位镜像正对，六列坐标断言已通过。
- 固定种子双窗口实战走查通过，覆盖升华、拖拽、准备阶段视角隔离、选目标、HP 和战斗日志。

### M7 已通过

- 冻结安装、严格类型检查、生产构建和本地生产服务通过。pnpm dev 也验证了 Vite 页面和 WebSocket 代理入口。
- 8 个测试文件、51 项全绿。500 局随机合法对战全部完成，共 548,896 次操作，最长单局 844.2ms。
- Chromium 两窗口复验六列上下对齐（两个锁定 a 位在左侧）和实战结算。
- 若继续修改规则，先同步 DECISIONS.md 与 data/cards.json，再改共享引擎并复跑测试。若只改战场站位显示，从 packages/client/src/components.tsx 的 BoardRow 和 style.css 的 .board-row 入手。
- 起始验收命令为 pnpm build 和 pnpm test。全量测试约 1–2 分钟。

### 卡牌预览与行动播放更新

- 卡牌图鉴及对局预览在 `packages/client/src/CardGuide.tsx`，History 位于对局左侧。
- 战斗播放由 `packages/client/src/playback.ts` 使用服务器日志逐步推进。设置关闭动画后立即显示最新对局状态。
- 裁定第 28 条更新了 a 升华产物的限制。规则校验由引擎、合法行动枚举及前端共用。
- 更新版通过 52 项测试和 500 局随机回归，以及 Chromium 双窗口实战走查。

### 日式克苏鲁战场与独立启动

- 图鉴从卡牌配方反查全部融合结果，材料与产物可以互跳。融合选项由 `fusionOptions` 按材料数量和 lp 标记，列表支持阵营、种族分组与可合成筛选。
- 攻技确认通过 WebSocket 调用 `forecastCombat`。预估使用正式结算的副本，在遇到待玩家选择的分支时提示并截止。
- 开战动画由日志的 `opening` 事件驱动。粒子按当前场次、轮次和槽位中的实际单位显示。
- 客户端构建在 `packages/client/dist`，独立服务端构建在 `packages/server/dist`。启动器只依赖 Node.js。

### 变号规则与战斗结算

- 变号牌使用 `RawCard.changed` 记录本次抽到后是否变过号。牌回库时恢复印刷序号与升华资格。客户端标「仅作数字」，服务端与 AI 共用升华资格检查。
- 每场战斗按 `closing`、`result` 顺序播放。结束横幅沿用开战特效，胜负横幅展示实际扣血并多停留约 0.85 秒。
- 规则修正版打包时包含独立服务端、客户端构建和一键启动脚本。

### 账号数据外置与头像

- 账号数据默认保存在桌面的「旧界新约账号」文件夹（`accounts.json` 与 `avatars/`），不再写入游戏目录；旧版游戏目录里的 `accounts.json` 和 `%APPDATA%\旧界新约\accounts.json` 会在首次启动时自动迁移。
- 位置解析在 `packages/server/src/accounts.ts` 的 `defaultAccountsFile`，支持环境变量 `COVENANT_DATA_DIR`（数据文件夹）和 `COVENANT_ACCOUNTS_FILE`（直接指定文件）覆盖。
- 头像接口在 `accountRoutes` 内（上传/读取/移除），客户端实现在 `packages/client/src/Account.tsx`；对局玩家条头像来自房间视图的 `playerAvatars`（`packages/server/src/room.ts`、`packages/shared/src/view.ts`）。
- `pnpm test` 覆盖账号、头像、默认目录与旧文件迁移；构建后需在浏览器里验证账号面板和对局玩家条的头像显示。

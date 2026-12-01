# 设计方案：轨迹稳定锚点 + 动作时间点 + 窗口内检索

> 基线：`dsh-trajectory-traceview` v0.3.0（MIT，上游 AFAP）
> 目标 dsh：`0.2.1-rc.5`
> 本文描述 v1 的设计；v2 的 "从某步分叉重放" 只在范围一节出现，不在此展开。

---

## 1. 目标与非目标

### v1 目标

| 编号 | 目标 | 判据 |
|---|---|---|
| G1 | ~~**全历史检索**：搜索覆盖整个持久会话~~ → **降级为「已加载窗口内检索」**（2026-11-12 实测：客户端分页与宿主 FTS5 两条路都不可行，见 D2 与 §12.13） | 能在当前已加载的轨迹里搜到工具参数与结果，并能跳过去；**UI 必须显式标注覆盖边界**，不假装覆盖了没加载的历史 |
| G2 | **稳定锚点**：每条 **durable** 记录有可复制、跨页面重载不变的引用（未落定的合成记录明确不可深链） | 复制锚点 → 刷新 → 粘贴 → 精确回到同一条记录；合成记录的复制入口给出"未持久化"提示而非坏链 |
| G3 | **不改官方行为**：官方「轨迹」页签、Chat、会话窗口语义完全不受影响 | 卸载本插件后一切恢复；与官方页签并存无冲突 |
| G4 | **动作时间点与空档**：动作的起止**行内常驻**可见（不必悬停），且"什么都没发生"的间隔被**标注**出时长与保守归因 | 能回答"这条命令是几点跑的、几点结束"和"这两步之间那 4 小时在等什么" |
### v1 非目标（明确不做）

> 注：G4 见第 11 节。经复核后它的构成已变化——T1/T3/T4 属纯呈现并入 M1，T2 因需复刻官方时钟轴投影而移入 M2，T5 待核实。

只有以下五条：

1. 从某步 fork 重放（v2）
2. 上下文归因分解（v2，需另一个方案）
3. 失败/循环显式标记（v2）
4. 用模型解读轨迹（不做：要花 token 且是二手叙述）
5. 替换或接管官方「轨迹」页签

---

## 2. 事实基线（已实测，非推断）

| 事实 | 证据 |
|---|---|
| **快照必须通过视图 props 的 `useTrajectory` 取，不能读 `sessionSnapshot.views`**。`useTrajectory` 是 `SnapshotSelectorHook<TrajectorySnapshot>`，已声明在 `SessionStandardProps` 上；运行时实测视图收到的 props 含 `useSession / useConversation / useInput / useTrajectory / useChat / useProjection / useAccess / renderFactorySlot / t / loadOlder / inspectCall / viewRequest / openView / completeViewRequest`。**`sessionSnapshot` 上没有 `views` 字段**，旧写法 `useSession((s) => s.views.get("trajectory"))` 会在渲染时抛 `Cannot read properties of undefined (reading 'get')` | `dsh-client-ui-trajectory/lib/types/client/trajectory-contract.d.ts:59-82`（快照接口 + `SessionStandardProps.useTrajectory`）；浏览器实测（2026-11-12，见 §12.9） |
| **`useTrajectory(selector, equalityFn?)` 是 `useSyncExternalStoreWithSelector` 的包装**：`selector` 的返回值必须引用稳定，否则触发无限重渲染。本项目用 `(v) => v ?? EMPTY_SNAPSHOT`——快照对象本身是新的则自然更新，`null` 时回落到模块级常量，两种情况都稳定 | `dsh-client-ui-renderer` 的 `bindSnapshotSelector` 实现（`useSyncExternalStoreWithSelector`）；`dsh-client-ui-trajectory/lib/types/client/trajectory-contract.d.ts:70` |
| `TrajectorySnapshot` 的字段：`eventNodes` / `eventLocations` / `requests` / `callSchemas` / `partial` / `runningCalls` / `systemPrompts?`。本项目依赖其中五个（`eventNodes`、`requests`、`callSchemas`、`partial`、`runningCalls`），**全部存在** | 同上 `trajectory-contract.d.ts:59-68` |
| 分页靠 `hasMore` / `loadingOlder` / 注入的 `loadOlder()`。**这两个字段确实在公开的 `SessionSnapshot` 上**（与 `views` 不同——那个不在），所以 `useSession((s) => s.hasMore)` 合法 | `dsh-api-session-controller/lib/types/client/contract/snapshot.d.ts:58-80`（`:71` `hasMore`、`:72` `loadingOlder`；整个接口没有 `views`）；fork 从 props 取 `loadOlder` |
| `loadOlder()` 会**把更早历史 prepend 进当前加载窗口**，每页 **≥50 条消息、≤500 条** | `dsh-api-session-controller/lib/types/client/sessions/session.d.ts` |
| 会话面上有 `loadThrough(seq)`："page backwards until the window covers seq"；traceview 取的是同一个 `session` 对象（`SessionBinding.session` → `SessionFace` → `ISession`） | 同上 `session.d.ts`；`inject` 的 `loadOlder` 处 |
| `SessionSeq` **只接受非负安全整数**，小数直接 `throw TypeError` | `dsh-session/lib/index.js:21-22`（运行时校验） |
| 合成（chunk-only）助手前缀会用**小数 seq**；插件自己也在 `lastTurnEntry.seq + 0.5` 处造临时 partial，随后在 durable 补正处换成整数 seq | `records.d.ts` AssistantMessageNode；fork 的 `newStepState` 与 `lastTurnEntry.seq + 0.5` 处 |
| 官方时间线 **tooltip 已渲染"开始 → 结束"**（结束时间由 `startedAt + durationMs` 推算） | `dsh-client-ui-trajectory/lib/client.js:6360-6371` |
| 官方工具栏的「实际时间」(`toolbar.actualTime`) 开关**在本安装版是 `hidden: true`**，用户点不到 | 同上 `:6090-6112` |
| 纯数据层可切片、可单测，且**基线当前是绿的** | `//#region pure helpers: snapshot -> timeline tree`（region 名，勿用行号）；`node test/smoke.test.cjs` → `OK — turns=4 steps=4 stations=11` |
| station.id **大多已是数据派生、跨页稳定**：用户 `u{seq}`、工具 `t{callId}`、special `m/e/y/x/c{seq}` | `client.js:619/657/706/746/805/813/819/826/830` |
| **唯一不稳定的是 step 站点**：`newStepState()` 不设 `id`，回退 `s{stepCounter}`（按窗口内顺序编号） | `newStepState` 定义处、`937` |
| **`st.seq` 是被反复改写的排序键，不可当身份**：`newStepState(n.seq)` 处（step 首次创建） 建时传 `n.seq`、`newStepState(c.time)` 处（runningCalls-only step） 传 `c.time`（epoch 毫秒）、`deriveTraceTree` 的 `lastTurnEntry.seq + 0.5` 合成处 传 `seq+0.5`、`deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`） min-reduce 收敛、`:863-865` 作排序键（另 `pieceList` 的 min-sort 处 参与 turn 级 min） | `newStepState(n.seq)` 处（step 首次创建）、`698`、`720`、`633`、`863-865` |
| **`eventNodes[].seq` 本身可能是小数**：官方为"有中断证据但只有分片"的助手消息合成 `seq: boundary.seq - .9`，并放入 `eventNodes` | `dsh-client-ui-trajectory/lib/client.js:1497-1504`、`:2193-2200`、`:2232-2240` |
| 助手节点的 `messageId` 只在**合成中断兜底**上缺失 → 可作为持久性判据 | `records.d.ts:68-73`（"Absent only on synthetic interruption fallbacks"） |
| 官方合成的中断节点**确实没有** `messageId` 字段（连带 `seq: boundary.seq - .9`） | `dsh-client-ui-trajectory/lib/client.js:1496-1504`（`seq` 在 `:1498`） |
| `nid()`（`n{seq}`）是**死代码**，从未被调用 | 定义于 `pieceList` 的 `at: st.seq` 处，全文件无调用 |
| 当前搜索只在已加载窗口内 | `hay` 在 `880/954/981` 拼装，语料来自当次 derive 的 stations；`matchStations` 线性扫 |
| `time` 是 **Unix epoch ms**（官方类型注释，逐节点声明） | `dsh-client-ui-conversation/.../records.d.ts`："Unix epoch ms from the source session event" |
| `seq` 在**持久契约**上是整数；只有合成（chunk-only、无持久事件）的助手前缀用小数 seq 维持排序 | `records.d.ts` AssistantMessageNode.interrupted 注释 + `dsh-session` 的 `SessionSeq()` 运行时校验 |
| 步骤起点/首 token 时间**可能为 null**（起点在窗口外时） | `records.d.ts` AssistantTiming："or null when it is outside the current event window" |
| 工具的 `call`（名字/参数配对）与 `callTime`（发起时刻）**同时为 null**（call 落在窗口外时） | `records.d.ts` ToolResultNode.call："null when window truncation left the call outside"；同文件 `callTime: number | null`："when the call is still in-window" |
| **压缩不销毁历史**：compaction 标记只报告"模型从哪里停止看到那段历史"，**不替换历史** | `records.d.ts` CompactionSummaryNode 注释："the marker reports where the model stopped seeing that history, it does not replace it" |
| 视图注册为 `id: "traceview"`、`order: 20`（已实测；官方 `trajectory` 是 `order: 10`） | `lib/client.js` 的 `ctx.slots.register({...})` 处；官方 `dsh-client-ui-trajectory/lib/client.js:8207-8208` |
| **包名出现在 25 处（不含 docs/）**：`README.md` 8、`README.en.md` 8、`cordis.patch.yml` 3、`lib/client.js` 3、`package.json` 2、`test/smoke.test.cjs` 1 | 全仓库 grep 计数 || 上游 `package.json` **完全没有 `engines` 字段** | 文件全文无 `engines` |
| 仓库无 `src/`、无构建脚本（发布物即仓库内容，但可读、分 region） | 目录树与 `package.json` 无 `scripts` |

---

> **引用方法学（写给后续改这份文档的人）**
>
> 1. **本仓库自己的代码（`lib/client.js`）一律用符号引用，不用行号**：写 `newStepState`、`deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`）、`lastTurnEntry.seq + 0.5`、region 名等。原因：本文档的每一次实现都会让行号整体偏移，而行号一旦过期就会误导审查者以为找到了证据。2026-11-12 的实测就吃过这个亏——§2 与模块地图里的行号在加入锚点代码后全部失效。
> 2. **只有第三方官方包（`node_modules/@deepseek-ai/**`）才用行号**，因为它们随版本锁定、且我们不修改。
>
> 以下是官方包行号的取法（历史教训）：官方包行号必须用 `grep -n` 直接对**原始文件**取。不要用 `awk 'length($0)<400' file | grep -n` 这类"先过滤再编号"的写法——那是过滤后的序号，与真实行号有偏移（`dsh-client-ui-trajectory/lib/client.js` 就因此差了 5 行，本文曾把 `:6194` 写成 `:6189`、`:6223` 写成 `:6218`，已修正）。大 CSS 单行的文件尤其容易踩。

## 3. 关键设计决策

### D1 — 锚点锚在数据身份上，并补上唯一缺失的一类

上游的 id **大多已经是数据派生的**（用户 `u{seq}`、工具 `t{callId}`、special `m/e/y/x/c{seq}`），跨分页稳定。真正的问题只有两个：

1. **step 站点没有稳定 id**：`newStepState()` 不设 `id`，于是回退到 `s{stepCounter}`，按窗口内顺序编号，窗口一变就重排。而 step 恰好是人们最想引用的对象。
2. **缺一个跨会话可解析的人类标签**：现有 id 是内部形态（`u17`、`tcall_x`），贴进对话里没有意义。

#### 不能复用 `st.seq` 当身份

`st.seq` 是个**为排序服务、会被反复改写**的字段，语义随到达顺序漂移：

| 位置 | 写入值 | 含义 |
|---|---|---|
| `newStepState(n.seq)` 处（step 首次创建） | `n.seq` | 创建时用助手事件的 seq（**但 `n.seq` 自身可能是小数**，见下） |
| `newStepState(c.time)` 处 | **`c.time`** | **epoch 毫秒时间戳**（streaming 先建 step 时） |
| `deriveTraceTree` 的 `lastTurnEntry.seq + 0.5` 处 | `seq + 0.5`（无前序时 `0.5`） | 合成小数，用于排在 durable 之前 |
| **`deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`）** | `min(st.seq, n.seq)` | durable 事件到达后补正：`if (st.seq > n.seq) st.seq = n.seq` |
| `pieceList.sort` 处 | 作为 `pieceList.sort((a,b) => a.at - b.at)` 的排序键 | 也在 `pieceList` 的 min-sort 处 参与 turn 级 min 排序 |

**关键：`eventNodes[].seq` 本身就不保证是整数。** 官方投影会为"有中断证据但只有分片"的助手消息合成节点：`seq: boundary.seq - .9`（`dsh-client-ui-trajectory/lib/client.js:1497-1504`），随后放进 `eventNodes`（`:2193-2200`、`:2232-2240`）。所以**在助手折叠处无条件写 `anchorSeq` 仍会发出小数坏锚点**——这是我上一版修法的漏洞。

#### 锚点设计

- **稳定键（内部）**：`e{seq}` / `c{callId}`。**签发条件必须显式校验**：`Number.isSafeInteger(n.seq) && n.seq >= 0`，且该助手节点带有 durable `messageId`（官方注释：`messageId` 只在合成的中断兜底上缺失，见 `records.d.ts:68-73`）。两条任一不满足 → 不签发 `e` 锚点。
- **合成键**：`p{turn}s{step}`，标记 `synthetic: true`、不可深链。**不能只用 `p{turn}`**——一轮里可能有多个合成 step，会碰撞。
- **可读标签**：`t{turn}·s{step}`，仅在全史解析后生成；未解析时只给稳定键。

#### 合成 → durable 的往返

用户可能先复制了 `p3.s1`，之后该 step 落定为 durable（有了 `e{seq}`）。规则：

- 旧 `p` 锚点**不做静默重定向**。粘贴后若该 turn/step 已可解析为 durable，提示"该记录已落定，请改用 `e{seq}`"，并直接定位到同一条记录（因为 turn/step 坐标相同）
- 反向（用户在 durable 之前粘贴 `e` 引用）不可能发生，因为 `e` 只在落定后签发

两者都暴露，但不混用。可读标签是给人看的，稳定键是给机器解析的。

### D2 — 全历史检索：两条路都实测不通，v1 只做「已加载窗口内检索」

这一节记了**一个被两次实测推翻的判断**，完整保留证据链，避免第三次重走同一条路。

#### 第一次判断（2026-11-03）：客户端 `loadOlder()` 分页 + 内存索引

理由是"纯客户端、不动宿主、可回滚"。**2026-11-12 的语料审计把它推翻。**

**实测数据**（审计本机 `~/.dsh/sessions`：376 个会话日志、压缩 213.99 MB、解压 677.80 MB、409,957 个事件）：

| 指标 | 最大真实会话 |
|---|---|
| 事件数 | 58,994 |
| 原文体积 | ≈92.8 MiB |
| turn/start | 164 |
| assistant message/step | 5,313 |
| tool/call · tool/result | 5,363 · 5,396 |
| 按官方分页参数（maxMessages=500 / minMessages=50 / minTurns=2）反推页数 | **58 页** |
| 索引条目估算 | ≈6,834（5,313 step + 995 user + 517 特殊） |
| 4 KiB 截断后的 `hay` | ≈22.49 MiB（1,044/6,834 条被截断；不截断约 34.1 MiB） |

三条致命结论：

1. **窗口会被灌满且不回收。** 官方 event source 的 prepend 是纯 concat，**没有 eviction/上限**；Chat 主滚动区**没有虚拟化**——`useVirtualizer` 只属于 TurnNavigator 轨道（`dsh-client-ui-chat/lib/client.js:290`），主聊天区是全量 `entries.map(...)`。所以 58 页历史会全部参与 React 渲染并常驻内存。
2. **derive 是 O(N²)。** `deriveTraceTree`（region `pure helpers`）每次对全部 nodes 排序并多次全扫描；58 页累计扫描约 **1,864,792** 个事件（≈最终 59,108 的 **31.5 倍**）。
3. **32 MiB 预算过于乐观。** 光 `hay` 就 22.49 MiB，还没算 Map、key、meta 数组和 station 对象。

#### 第二次判断（2026-11-12）：改走宿主侧 FTS5

`dsh-session-query-sqlite` 提供 FTS5，`dsh-session-query` 冷读完整日志并抽取 user/assistant/tool call/result/todo/turn-end 文本建文档。**看起来**完全对症：不进窗口、无 O(N²) derive、无 Chat DOM 增长。启用路径也已核实——`session-query-sqlite` 在 `dsh-base` 里已挂载（`dsh-base/cordis.patch.yml:157-161`），`openAt` 合法值 `startup | first-search | never`（`dsh-session-query-sqlite/lib/index.js:1089-1093`），官方注解明说启用方式就是在更后的 patch 层覆盖 `openAt` 并配持久 `path`。

**于是照做并实测：失败。**

把 `session-query-sqlite` 覆盖为 `path: <profile>/session-query.db` + `openAt: first-search`，删库重启，从页面里发 `POST /api/session/search`：

| 观测 | 结果 |
|---|---|
| 返回耗时 | **426,673 ms**（约 7 分钟） |
| 返回体 | `gateway/internal`：`session-search persistence observation did not stabilize after one retry`（`SESSION_QUERY_PERSISTENCE_FAILED`） |
| 进程 CPU | 冲到 208% 后又回落到 0.1% |
| `session-query.db` / `-wal` / `persisted_sessions` | 4096 B / 57,712 B / **0 行**——一笔都没提交 |

**根因**（`dsh-session-query-sqlite/lib/index.js:707-756`，`_observeStable`）：

1. 第 1 轮：`persistence.list()` → 对**每个**未索引且非活跃的会话 `readColdSessionLog` 全量冷读 → 再 `list()` 比对，不一致就 `continue`
2. 第 2 轮重复一次；仍不一致 → 抛 `SESSION_QUERY_PERSISTENCE_FAILED`
3. `STABLE_OBSERVATION_ATTEMPTS = 2`（`:474`），所以只有两次机会

本机语料 376 个日志、解压 677.8 MB，一轮冷读以**分钟**计；而 `list()` 的 revision 会随**任何**活跃会话写盘而变。只要有会话在写（GUI 常驻，本会话自身也在写），这个窗口就永远不稳定。**首次全量建索引在本机规模下不可行**，且 `_reconcile` 是 all-or-nothing——失败即整体不可用（`searchSessions`/`searchEvents` 全部报错，不是局部降级）。

**顺带落出两条运维事实**（都实测过）：

- 8 个 `version: 0` 遗留会话在 converter 里先抛 `subagent/descriptor ... unsupported descriptor version 2`，而 `_reconcile` 的 all-or-nothing 让**一条坏日志拖垮全部检索**
- 这 8 个目录还以"扁平日志"形式直接放在 `~/.dsh/sessions/` 根下，会让 `listSessionDirs` 抛 `uses the unsupported flat-file layout`（`dsh-session-persistence-jsonl/lib/index.js:3523-3536`），**连带 5 个插件不激活**（workspace / session-controller / schedule / workspace-controller / ui-deliverables）。移出根目录后启动恢复单行、无告警；这 8 个会话内容确认不需要，**已于 2026-11-13 经用户确认删除**

#### v1 定稿：不做全史检索

- **检索范围 = 当前已加载的轨迹窗口**（快照里已有的 `eventNodes`）：纯内存、零额外 I/O、零窗口污染
- UI **必须显式标注覆盖边界**：`已检索 n 条 / 更早 12 页未加载`，并给出"加载更早"入口（沿用官方 `loadOlder()`），但**不自动**拉取——拉不拉由用户决定，因为代价（几十页常驻）是已知的
- 锚点深链（§4）不受影响：解析在已加载窗口内进行；窗口外命中时提示"目标不在已加载范围"，而不是静默失败
- README 写明本插件**不含跨会话检索**，那是官方轨迹页 / `session_event_search` 的路

#### 升级路径（M3 候选，**未验证**，不得当成已有能力写进任何文档）

1. **离线预建索引**：独立 Node 脚本（无 DSH 会话在写）直接驱动 `dsh-session-query` + `sqlite` 建库，之后 GUI 只做增量 reconcile（读取量小、窗口短，**可能**稳定）。未验证，且与 D3"不落盘"原则冲突，需重审
2. **上游改 stability gate**：把"全语料快照比对"改成 per-session 比对，让活跃写入下的全量建索引可行
3. **独立虚拟化检索窗口 + 受控分页**：§5.2 的全部守卫 + 自带虚拟滚动的面板，与 Chat 主区解耦

### D3 — 若将来建索引：会话级、内存、可丢弃，不落盘

**v1 根本不建索引**（D2 定稿）。这条只在将来做"显式拉全史 + 临时索引"时生效：不落盘。理由：语料含工具结果全文，体积不可控且含潜在敏感内容；落盘还带来"索引与日志不一致"的一致性问题，且**实测已证明宿主侧落盘索引在本机规模下建不起来**（§12.13）。代价是每次打开会话需重建（可接受：只在用户显式触发"加载更早"时付出）。

### D4 — 不碰官方槽位、不复用官方 view id

- 继续注册到 `conversation.view`，用自己的新 id
- 不动 `conversation.trajectory.images`、`conversation.chat.flow` 等标记 `shadows-shipped-ui` 的槽
- 与上游原版插件**不共存**：官方原版是 order 10，本插件当前是 order 20（改名后计划提到 21），两者 order 不同，但会同时注册两个标签页，界面出现**重复 tab**；文档写明须先移除原版。另：`loadThrough` 在普通 `loadOlder` 正在分页时会直接返回（`client.js:346-351`），且其失败会被吞掉（`client.js:313-335`），所以深链定位必须等待/重试并显式传播失败，不能假定一次调用就到位。

### D5 — 身份与打包改造（**已落地，2026-11-12**）

下表"本方案"列已全部实施并实测（`refactor(D5)` 提交）。实测方式：`dsh plugin --profile web remove dsh-trajectory-traceview` → `add <repo>` → 重启 → 页面断言 style 标签为 `dsh-trajectory-traceview-plus/traceview.css`、页签仍为 3 个、77 站点 / 72 步骤跨度 / 5 孤立站点 —— 全部符合。

> 顺带修正一处判断：变更 `package.json` 的 `name` 之后，**必须先 remove 旧包名再 add**，否则 pnpm 的 link 目录名（旧名）与包内 `name`（新名）不一致，profile 里会留下一个指向同一目录、却以旧名注册的依赖。

| 项 | 上游 | 本方案 | 位置 |
|---|---|---|---|
| 包名 | `dsh-trajectory-traceview` | `dsh-trajectory-traceview-plus` | `package.json:2` |
| patch id / row **name** | `dsh-trajectory-traceview` | `dsh-trajectory-traceview-plus`（`name` 必须与包名逐字节一致） | `cordis.patch.yml:9-10` |
| **客户端模块 id** | `dsh-trajectory-traceview` | 必须同步改名，否则 client module graph 按行名找不到包 | `__ModuleLoader__.load({ id: ... })` 的 `id` 字段 |
| 样式标签 id | `dsh-trajectory-traceview/traceview.css` | 改名，避免与原版共用同一 `<style id>` | `const tagId = "dsh-trajectory-traceview/traceview.css"` 处 |
| `dataset.plugin` 标记 | `dsh-trajectory-traceview` | 改名，便于卸载时精确清理与调试定位 | `tag.dataset.plugin` 赋值处 |
| view id | `traceview` | `traceview-plus` | `ctx.slots.register({...})` 的 `id` 字段 |
| order | 20 | 21（避开原版；也避开官方的 10） | `ctx.slots.register({...})` 的 `order` 字段 |
| `repository.url` | 指向上游仓库 | 改指你自己的 fork | `package.json:27` |
| `README.md` / `README.en.md` | 各含 **8 处**旧包名（add/update/remove 命令、安装后路径、F12 调试提示） | 逐处改，且要与新的安装方式一致 | `README.md` / `README.en.md` |
| `test/smoke.test.cjs` | 文件头注释含旧包名 1 处 | 同步改 | `test/smoke.test.cjs:1` |
| `cordis.patch.yml` 头注释 | 含旧包名 1 处 | 同步改 | `cordis.patch.yml:1` |
| engines | **完全没有** | `dsh: ">=0.2.1-rc.1"`, `node: ">=22"` | 新增 |
| LICENSE | MIT | 保留，并在 README 注明来源与改动 | 文件 |

---

## 4. 锚点详设（G2）

### 4.1 语法

```
tvp1:e<seq>                     # durable 记录：seq 必须是整数（SessionSeq 契约）
tvp1:e<seq>#t3s7                # 同上 + 人类提示（解析以 e 为准）
tvp1:c<callId>                  # 工具结果的易读别名，实际解析成某个整数 seq
tvp1:p<turn>s<step>             # 合成 step：未持久化，不可深链
tvp1:p<turn>s<step>c<callId>    # 合成工具结果：同 step 内多个调用靠 c 后缀区分
tvp1:t<turn>s<step>             # 可读形式，仅在全史解析后生成（别名）
```

六种写法，五种解析分支（`e` 的两种写法共用一支）。

`tvp1` 是版本前缀，便于将来换语法而不误解析旧文本。

#### 签发规则：记录类型 × 持久状态 矩阵

每条记录有 **durable / synthetic 两态**，必须分列。单写一态、另一态用"否则"带过，是这份文档前四轮反复出错的根因。

| 记录类型 | 状态 | 锚点形态 | 前置条件 | 证据 |
|---|---|---|---|---|
| 助手消息 | durable | `e{seq}` | `Number.isSafeInteger(seq) && seq >= 0` **且** 带 `messageId` | `records.d.ts:68-73`；官方合成块 `:1496-1504` 无该字段 |
| 助手消息 | synthetic | `p{turn}s{step}` | 无 `messageId` 或 seq 非整数 | 官方 `seq: boundary.seq - .9`（`:1497-1504`） |
| 工具结果（其 assistant 头在窗口内） | durable | `e{seq}`，别名 `c{callId}` | 已落定 `ToolResultNode`，seq 为整数 | `records.d.ts` ToolResultNode 有 `seq` |
| 工具结果（**assistant 头在窗口外**，孤立） | durable | `e{seq}`，别名 `c{callId}` | **需要新建 station**（见 §6 改动项 O1） | `records.d.ts:156-175`（`call` 可因窗口切分为 `null`）；官方明确渲染 orphan result（`client.js:7105`） |
| 工具结果 | synthetic（被中断） | `p{turn}s{step}c{callId}` | 无 durable result 事件 | 官方 `kind: "tool-result"`、`seq: interruptedAt.seq - .8`（`:2416-2439`） |
| 用户 / 命令 / 压缩 / steering | durable | `e{seq}` | seq 为整数 | 各自 `seq` 注释指向真实事件 |
| 未落定 partial 里的工具 cell | synthetic | 不单独签发 | 官方 `PartialAssistant` 不带持久身份 | `records.d.ts:297-301` |
| 只由 runningCalls 建出的 step | synthetic | `p{turn}s{step}` | 无助手事件 | `deriveTraceTree` 的 runningCalls-only 分支 |

**为什么"整数"不是充分判据**：`eventNodes[].seq` 里混着小数，且**不止助手一类**——官方两处合成：

- 助手中断兜底：`seq: boundary.seq - .9`（`client.js:1497-1504`），入 `eventNodes`（`:2193-2200`、`:2232-2240`）
- **工具调用被中断**：`seq: interruptedAt.seq - .8`、`kind: "tool-result"`（`client.js:2416-2439`），入 `eventNodes`（`:2205-2207`）

所以 `messageId` 只是**助手类**的附加判据；通用判据是"该记录有无 durable 事件 seq"。

**合成工具结果必须带 `c{callId}` 后缀**：同一 step 内可有多个工具调用，只用 `p{turn}s{step}` 会互相覆盖（索引按 key upsert）。

解析器遇到 `e1234.5` 一律拒绝并提示"该记录未持久化，无法深链"。

### 4.2 生成

- 在 `deriveTraceTree` 产出的每个 station 上补 `anchorKey`：优先 `e{seq}`，工具类用 `c{callId}`
- `seq` 来源：`snap.eventNodes[].seq`（`deriveTraceTree` 起始处已按 `seq` 排序）；`callId` 来自 tool cell（`t${b.callId}`，已验证）
- **step 站点：另开 `anchorSeq`，在 durable 补正处（`deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`），不是 634——634 是 `st.time`）写入**。不能只在创建处（`newStepState(n.seq)` 处（step 首次创建））写，因为 partial 先到时 630 不执行。
- **写入前必须按 §4.1 的表格逐节点校验**（不是对 step 用一条规则）。注意 `deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`） 所在分支**也会收到没有 `messageId` 的合成助手节点**，所以校验必须在写入点之前逐节点做。
- `st.seq` 在 `newStepState(c.time)` 处（runningCalls-only step） 会被写入 epoch 毫秒、在 `deriveTraceTree` 的 `lastTurnEntry.seq + 0.5` 合成处 会被写入 `+0.5` 合成值、在 `deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`） 被 min-reduce，所以**既不拿它当身份，也不拿它当签发依据**。
- **只由 runningCalls 建出的 step**（`deriveTraceTree` 的 runningCalls-only 分支）没有助手事件：给它 `p{turn}s{step}`；其内部工具 cell 只有在对应 `ToolResultNode` 已落定时才签 `c{callId}`。
- 取不到合法 `anchorSeq` 的 step 用 `p{turn}s{step}`；不再用 `s{stepCounter}`
- 不在渲染层临时算，避免与虚拟化窗口耦合

### 4.3 复制入口

- 选中 station 后，行内出现「复制锚点」（复用现有选中态）
- 同时进右键菜单（若引入），避免只依赖悬停
- 复制内容默认稳定形式；若已全史解析，附可读后缀

### 4.4 解析（含深链）

出现路径三条，统一走一个 `resolveAnchor(anchor)`：

1. 视图挂载时读 `location.hash`（`#tvp1:...`）
2. 官方 `openView(view, focus)` 传入的 focus——**运行时实际传入的 owner props 只有四个**：`inspectCall`、`viewRequest`、`openView`、`completeViewRequest`（`dsh-client-ui-conversation/lib/client.js:18036-18041` 的 `renderSlot("conversation.view", {...})`）。所以必须读 `viewRequest.focus`，消费完调 `completeViewRequest()`

> **既有死代码警告**：fork 的组件签名解构的是 `inspect` / `onInspectDone`（组件签名处（`TraceMapView`）），并在 旧的 `inspect` 深链块 用它做"聊天→轨迹"深链。但**这两个名字在当前 DSH 运行时根本不存在**，值恒为 `undefined`，那条深链在这个版本上从未生效过。实现时必须改用 `viewRequest.focus`，并顺手删掉这对死参数。`inspectCall` 是**反方向**（视图→聊天打开工具检查器）的入口，可另行利用。
3. 用户粘贴到视图内搜索框

解析流程：

```
resolveAnchor(anchor)
  ├─ 形态校验（下面每个分支都必须存在，不许落到"其余即非法"）
  │    ├─ e{非整数}          -> 拒绝："该记录未持久化，无法深链"
  │    ├─ e{整数}            -> 直接按 seq 定位
  │    ├─ c{callId}          -> 在快照/索引里按 callId 找该工具结果：
  │    │                        ├─ 找到且 seq 为整数 -> 取其 seq 定位（c 只是易读别名）
  │    │                        ├─ 找到但 seq 为小数 -> 拒绝："该工具调用被中断，结果未持久化"
  │    │                        └─ 只在 partial 里    -> 拒绝："该调用尚未落定"
  │    ├─ p{turn}s{step}[c{callId}]
  │    │                     -> 查全史索引：
  │    │                        ├─ 已有 durable 对应项 -> 提示"已落定，请改用 e{seq}"，
  │    │                        │                        并对该 durable seq 走 loadThrough
  │    │                        └─ 仍无 durable 对应项 -> 留在当前窗口定位，深链 disabled
  │    └─ t{turn}s{step}     -> 可读形式，不是独立身份：先按坐标在索引里找到对应 durable
  │                             记录，再转成 e{seq} 走上面的路径；找不到则提示"需先拉取全史"
  ├─ 命中且已加载 -> seek(stationIndex) + 选中 + 高亮
  ├─ 命中但未加载 -> 先等 `loadingOlder` 结束，再 session.loadThrough(seq) -> seek
  └─ 查无此锚点   -> 提示"不在本会话"或"需先拉取全史"
```

**两种"别名"的区别**：`c{callId}` 与 `t{turn}s{step}` 都不是独立身份，只是指向某个整数 `seq` 的易读入口——排序、分页、`coverage` 一律用解析出的 `seq`。插件里的 tool cell 只带 `callId`（工具 cell 的 `id: `t${b.callId}`` 处），必须回 `ToolResultNode` 取 `seq`。

**孤立工具结果（assistant 头在窗口外）必须有 station 才能跳。** 当前 `deriveTraceTree` 只在助手 `tool-call` 块（助手 `tool-call` 块产出工具 cell 处）和 runningCalls（runningCalls 产出工具 cell 处）里产出工具 cell；主循环**没有 `n.kind === "tool-result"` 分支**，所以这类 durable 记录既搜不到也跳不到。这是 §6 的改动项 O1：新建 `orphan-tool` station，绑定 `ToolResultNode.seq` 与 `callId`。

`loadThrough` 有两个坑（`session.js:346-351` 在普通 `loadOlder` 占用时直接返回、`:313-335` 吞掉失败）：**必须等 `snapshot.loadingOlder` 为假再调用**，并把失败显式报给用户，不能假定一次调用即到位。

**关键：不要自己循环 `loadOlder()` 去够目标。** 会话面上有官方的 `loadThrough(seq)`，语义正是 "page backwards until the window covers seq"（`session.d.ts`），比手写循环精确且省事。traceview 已经通过 `ctx.sessions.binding(sessionId)?.session` 拿到这个对象，直接可用。

### 4.5 稳定性边界（写进文档，不许含糊）

- 锚点在**同一会话**内稳定；跨会话无效（seq 是会话内序号）
- 分叉（fork）后的子会话是另一份日志，锚点不继承
- **压缩不销毁历史**：官方类型注释明确——compaction 标记"报告模型从何处停止看到那段历史，**它不替换历史**"，被遮蔽的对话仍留在标记上方的 transcript 里（`records.d.ts` CompactionSummaryNode）。所以压缩前的锚点仍然可定位；残留风险只有一处：UI 可能把那段折叠起来，需要"已折叠但仍可定位"的呈现方式
- 记录本身可能缺半截数据：步骤起点在窗口外时 `timing.stepStartTime` 为 `null`；工具的 `callTime` 与 `call` 配对在 call 落在窗口外时为 `null`（`records.d.ts` 明示 "when the call is still in-window"）。锚点定位与时间点显示都必须容忍这些缺口

---

## 5. 索引详设（G1，**v1 不启用，保留作升级参考**）

> **v1 不建索引。** 本节描述的是"若将来做跨页/全史检索"的数据结构与守卫，来源是第五轮复核。两条实现路径都已被实测否决（客户端分页：§12.8；宿主 FTS5：§12.13），但这里的条目模型、排序键、synthetic 规则在"用户显式点『加载更早』后对已拉取部分建临时索引"的场景下仍然有效。**读本节前先读 D2 定稿。**

### 5.1 数据结构

```js
IndexEntry = {
  key: "e1234",        // e{整数 seq} / c{callId} / p{turn}s{step}（合成）
  synthetic: false,    // true = 无持久事件，不可深链
  seq: 1234,           // 定位与排序的唯一依据；c{callId} 条目也要填（来自 ToolResultNode.seq）
                       // synthetic 条目恒为 null
  turn: 3, step: 7,    // 可读坐标（解析得出，可为 null）
  kind: "step" | "tool" | "user" | "compaction" | ...,
  label: "步骤 7",
  meta: ["bash", "ok", "41s"],
  hay: "…小写全文…",   // 有上限，见 5.3
  callIds: ["call_x"],
  truncated: false
}

TrajectoryIndex = {
  sessionId,
  entries: Map<key, IndexEntry>,
  coverage: { minSeq, maxSeq },   // 只统计 durable 条目
  hasMore: boolean,        // 尚未拉完
  bytes: number,           // 估算占用
  builtAt
}
```

**合成条目参与搜索，但不参与覆盖范围与排序基准。** 合成条目的排序值可能是 `x.5`，也可能是从 running call 继承来的 epoch 毫秒（`newStepState(c.time)` 处（runningCalls-only step） 那条路径），若混进 `coverage` 或当作排序键会让"覆盖到第几轮"和命中顺序都失真。因此：

- `IndexEntry` **自带 `seq: number | null`** 字段（不要从 key 里解析），synthetic 条目的 `seq` 一律记 `null`
- `coverage` 只用 non-synthetic 条目计算
- 排序：non-synthetic 之间按 `seq`；synthetic 条目排在**其 turn 内**、不参与跨轮排序
- **synthetic 同轮内的二级排序键也必须定义**（否则同轮多个合成条目顺序不稳定）：按 `(step, callId, key)` 字典序。这个序只用于**展示稳定**，不用于跨轮比较
- 命中 synthetic 条目时显示"未持久化"，深链按钮 disabled

### 5.2 采集循环（受控）

> **下面的客户端分页循环不在 v1 范围内。** v1 只检索已加载窗口（见 D2 定稿）；宿主侧 FTS5 也已实测证伪。此节保留的原因：(a) 记录"用户显式点『加载更早』"时该循环必须满足的守卫；(b) 将来若做虚拟化检索窗口，按此实现。

```
开始（用户显式触发）
  bind(cancelToken = {sessionId, openGeneration})      # 必须绑定，见下
  while (hasMore && !cancelled && tokens未过期 && bytes < BUDGET && pages < PAGE_BUDGET)
     before = snapshotIdentity
     await loadOlder()
     若 sessionId/openGeneration 已变 -> 立即 abort（不要往新会话的索引里写）
     若 loadOlder 返回后 hasMore 仍为真但 baseSeq 未前进 -> 记 no-progress，连续 2 次即停
     从最新快照 derive -> 取 stations -> upsert 进索引（按 key 幂等合并）
     更新 coverage / 进度
     每页后 yield，让出事件循环
  收尾：标记完成 / "因预算停止" / "无进展停止" / "已取消"
```

**必须实现的守卫（缺一条就不可用）**：

| 守卫 | 原因 | 证据 |
|---|---|---|
| **绑定 `sessionId` + `openGeneration`** | 跨处 resume/resync 会让 `openGeneration` 递增并丢弃旧 stream；旧循环继续写就会污染新索引 | `session.js:402-408` |
| **显式 no-progress 检测** | `loadOlder` 在未打开/无 hasMore/已在分页时**静默 return**；远端失败也被吞掉，调用方拿不到任何信号 | `session.js:313-318`、`:327-335` |
| **append/stream 期间暂停并重基线** | 循环期间用户发消息会改变快照，继续按旧游标 upsert 会错位 | 需在 append 后重读 baseline |
| **compaction / resync 时清空索引** | 压缩会替换事件流，旧索引与新快照不再对应 | — |
| **会话切换 = abort** | 视图 unmount 或切换会话时无 abort 会让循环继续跑 | — |

要点：

- **幂等合并**：按 `key` upsert，重复拉到同一页不会重复计数
- **`p` → `e` 换键要显式淘汰旧项**：`p{turn}s{step}[c{callId}]` 在合成→落定时会换成 `e{seq}`。合并时按 turn/step/callId 坐标认出是同一条，**删掉旧 `p` 条目**而不是两条并存
- **partial 被取消时要回收 stale `p`**：若该合成 step 随后从快照消失（用户中止、快照回滚），它的 `p` 条目必须在本轮合并结束时淘汰，否则索引里会留永不落定的僵尸条目
- **coverage 只用 non-synthetic 条目**（见 5.1）
- **`coverage` 不能当作"历史完整性"的证明**：`hasMore === false` 只表示"窗口顶部不再有更早的页"，若中途 no-progress 停止或预算触顶，顶部其实是空的。UI 必须区分"已覆盖到会话开头"与"因预算/错误停止"
- **不阻塞输入**：每页之间让出事件循环；正在流式生成时暂停
- **可中断**：随时取消，已建部分仍可用（标注覆盖范围）
- **不自动执行**：默认不拉全史，避免用户没要求就吃内存

### 5.3 语料预算（按实测修正）

初版拍的"单条 4 KB、总量 32 MB"**低估了对象开销**。按最大真实会话实测：

| 项 | 实测 |
|---|---|
| 截断后 `hay` 合计 | ≈22.49 MiB（6,834 条中 1,044 条被截断） |
| 不截断 `hay` 合计 | ≈34.1 MiB |
| 未计入 | Map 桶、key、meta、callIds 数组、station 对象、`truncated` 等标量 |

修正后的预算口径：

- **单条上限 4 KB 保留**（够检索，且截断率 15% 可接受）
- **总量预算改成 24 MiB，且必须把对象开销计入**：按每个条目约 200–400 B 的固定开销估算，6,834 条约 1.4–2.7 MiB，应计入同一预算池而非另算
- **达到预算就停，不静默截断**：UI 明确显示"因预算停止，已覆盖 X/Y"
- **不假设 32 MiB 够用**：若用户的会话比实测样本更大，先停再问，不要偷偷丢掉更早的页

### 5.4 搜索行为

- 有索引：先搜索引，命中项标 `来源：全史`
- 未建索引：回退到当前窗口内搜索，命中项标 `来源：已加载窗口`，并在空结果时提示可拉全史
- 命中排序：non-synthetic 按 `seq` 升序（时间序）；**synthetic 条目按其 turn 插在该轮内，不参与跨轮排序**（它们的 `seq` 是 `null`，见 5.1）。保留现有"下一个/上一个匹配"的交互
- 跳转：non-synthetic 命中项若不在窗口内，走 4.4 的 `loadThrough`；**synthetic 命中项直接在当前窗口定位，深链按钮 disabled**

### 5.5 UI

在现有工具栏加一个状态条，三态：

```
索引：仅已加载窗口（56 条）        [拉取全史]
索引：拉取中 34%  [中断]          覆盖至 第 12 轮
索引：全史（1,234 条）             覆盖 第 1–28 轮
```

---

## 6. 改动清单

| 文件 | 区域/内容 |
|---|---|
| `package.json` | 改名、`engines.dsh`、`version`、`repository`、`files` 增 `docs/` |
| `cordis.patch.yml` | `id` 与 `name` 同步改名（必须逐字节等于包名） |
| `lib/client.js` · 文件头（1–10） | **`__ModuleLoader__.load({ id: ... })` 同步改名**——client module graph 按 Loader 行名找包，漏改会导致插件不加载 |
| `lib/client.js` · styles（219–399） | `tagId`（390）与 `dataset.plugin`（393）改名，避免与原版共用同一 `<style id>` |
| `lib/client.js` · locale（12–218） | 新增索引状态、锚点复制/解析、错误提示文案（zh/en 同 key 集） |
| **`lib/client.js` · `//#region pure helpers` · 改动项 O1** | **新建孤立工具结果 station**：主循环目前**没有 `n.kind === "tool-result"` 分支**（只在首遍塞进 `resultsById`，`:567`），工具 cell 仅由助手 `tool-call` 块（助手 `tool-call` 块产出工具 cell 处）或 runningCalls（runningCalls 产出工具 cell 处）产出。因此当 assistant 头在窗口外（`records.d.ts:156-175` 的 `call === null`）时，该 durable 结果**既无 station 也无法 seek**。需在 `deriveTraceTree` 增一类 `orphan-tool` station（携带 `ToolResultNode.seq`、`callId`、`content`、`isError`、`call === null` 标记），并让其参与站点列表与索引；UI 上以"结果（调用头在窗口外）"呈现 |
| `lib/client.js` · region `pure helpers` | 新增 `anchorOf` / `parseAnchor` / `resolveAnchorInStations` / `anchorLoadTarget` / `anchorSeqFloor` / `nextHashFor` / `searchScopeNote`（**均已实现**）；<br>**`toIndexEntry` / `mergeIndex` / `searchIndex` / `resolveInIndex` 已随 D2 取消，不实现**；`deriveTraceTree` 补 `anchorKey` / `anchorSeq`（step 另开字段，写入点 `deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`），签发条件见 §4.1） |
| `lib/client.js` · region `horizontal timeline + replay component` | 搜索改走**当前窗口内存过滤**（不是索引，见 D2 定稿）+ 覆盖范围徽标；🔗 锚点粘贴输入框；详情头部复制锚点；`viewRequest.focus` + `location.hash` + `hashchange` 三入口统一走 `anchorApply`；失败/未加载都有显式提示。<br>**定位没有用 `session.loadThrough(seq)`——实测它无效**（见 §12.16），改为有界 `loadOlder()` 循环 |
| `lib/client.js` · entry（2061–2095） | 除 `id`/`order` 外基本不动（已 inject `slots/locale/sessions`） |
| `test/smoke.test.cjs` | 扩展：锚点往返、索引幂等合并、截断标记、搜索命中、解析失败分支、合成记录判别；文件头注释里的旧包名同步改 |
| `README.md` / `README.en.md` | **各 8 处旧包名**：安装/升级/卸载命令、安装后路径、F12 调试提示；另补来源标注、改动说明、与原版不共存、锚点语法与边界 |
| `docs/DESIGN.md` | 本文 |

---

## 7. 风险与对策

| 编号 | 风险 | 对策 |
|---|---|---|
| R1 | **拉全史把历史灌进会话窗口**：官方 prepend 无回收上限，Chat 主滚动区不虚拟化 → 58 页全部常驻并参与渲染 | **已实测确认代价过高**，v1 **不拉全史**：只检索已加载窗口（D2 定稿）；拉取改为用户显式动作且需满足 §5.2 全部守卫 |
| R2 | **`deriveTraceTree` 是 O(N²)**：58 页累计扫描约 1,864,792 个事件（≈最终量的 31.5 倍） | v1 只 derive 已加载窗口，风险不触发；若将来真做分页拉取，必须先做增量 derive（按 seq 增量 fold），不能每页全量重算 |
| R3 | 可读锚点 `t3s7` 在未解析全史时不稳 | 未解析时禁用可读形式，只给 `e{seq}` |
| R4 | 上游快照字段变更导致解析失效 | 纯函数隔离 + smoke test 覆盖（**基线已验证为绿**）；失败时降级为"仅窗口搜索"而非崩溃 |
| R5 | 与上游原版插件同时安装 → 界面出现**重复 tab**（两者 order 不同，不是抖动） | order 用 21；文档要求先移除原版并给出卸载命令 |
| R6 | 该仓库内所有 git 命令受脱敏 env 影响而失败 | 文档与脚本统一用 `env -u GIT_CONFIG_COUNT -u GIT_CONFIG_VALUE_0 -u GIT_CONFIG_VALUE_1 git ...` |
| R7 | ~~seq 允许小数~~ **已修正**：`SessionSeq` 契约只接受非负安全整数；小数 seq 属合成记录，不能作深链目标 | 锚点键一律整数 + 合成记录用 `p{turn}s{step}` 标识，见 D1 |
| R8 | 窗口边界的记录缺半截（`stepStartTime` / `callTime` / `call` 为 `null`） | 时间点与语料都按"能拿到哪半显示哪半"设计，并在 UI 标注不完整 |
| R9 | **身份字符串漏改**：包名在 **25 处**（不含 docs/）出现，其中 `README.md`/`README.en.md` 各 8 处是**安装/升级/卸载命令**，`test/smoke.test.cjs` 1 处 | 按 D5 表格逐项过；额外改 README 的 add/update/remove 命令与测试注释；验收：装上后标签出现、`<style id>` 无重复、旧包已 remove |
| R10 | `loadThrough` 在普通 `loadOlder` 分页中会直接返回，失败也被吞（`client.js:346-351`、`:313-335`） | 深链定位等待在途分页结束再重试，并显式向用户报失败，不假定一次调用即到位 |
| R11 | **静默坏锚点**：`st.seq` 是被 min-reduce 改写的排序键（`newStepState(c.time)` 处（runningCalls-only step） epoch 毫秒、`deriveTraceTree` 的 `lastTurnEntry.seq + 0.5` 合成处 合成、`deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`） 收敛）；且 `eventNodes[].seq` 自身含小数（官方合成 `.seq - .9`） | 不复用 `st.seq` 当身份；签发 `e` 前显式校验**整数 + durable `messageId`**（§4.1），否则降级为 `p{turn}s{step}` |
| R12 | `p{turn}` 单独作合成键会在同一轮的多个合成 step 上**碰撞** | 合成键必须含 step：`p{turn}s{step}` |
| R15 | **索引循环跨会话/跨代污染**：resync 会递增 `openGeneration`（`session.js:402-408`），旧循环继续写会污染新索引 | 循环必须绑定 `sessionId` + `openGeneration`，每次 await 后校验；会话切换/视图卸载即 abort |
| R16 | **`loadOlder` 静默失败**：未打开/无 hasMore/已在分页时直接 return（`session.js:313-318`），远端错误也被吞（`:327-335`），调用方无法感知 | 显式 no-progress 检测（baseSeq 不前进连续 2 次即停），并把失败原因报给用户；不能假定"循环退出 = 拉完了" |
| R17 | **32 MiB 预算低估**：仅 `hay` 就 22.49 MiB，未计对象开销 | 总量改 24 MiB 并把每条 200–400 B 固定开销计入同一预算池；触顶即停并明确告知覆盖范围 |
| R14 | **孤立工具结果无 station**：assistant 头在窗口外时（`call === null`），当前 `deriveTraceTree` 不产出工具 cell，导致该类 durable 记录搜不到、跳不到 | §6 改动项 O1：新增 `orphan-tool` station 绑定 `ToolResultNode.seq`；官方同形态以 `resultAsText` 兜底渲染（`client.js:7105`） |
| R13 | 合成→durable 过渡后，用户已复制的旧 `p` 锚点可能**静默失效或指向错记录** | 不做静默重定向：提示"该记录已落定，请改用 `e{seq}`"，并按 turn/step 坐标直接定位（§4.1 往返规则） |

---

## 8. 验证计划

1. **安装闭环（已于 2026-11-12 实测通过）**：`dsh plugin --profile web add <本地路径>` → `dsh --profile web --dump-config` 出现插件行 → 启动后客户端模块清单里出现 `dsh-trajectory-traceview-plus/client.js`（紧邻官方 `dsh-client-ui-trajectory`）→ 拉到的 bundle 内含 `id: "dsh-trajectory-traceview-plus"`、`id: "traceview-plus"`、`order: 21` → 页面里 `<style data-plugin-css>` 为 `dsh-trajectory-traceview-plus/traceview.css` → `remove` 后 profile `package.json` 与组合树均无残留。**四项全过。**
2. **单测（先跑基线）**：`node test/smoke.test.cjs` 必须全绿，再叠加新断言。**基线已于 2026-11-03 实测通过**：`TV PLUGIN SMOKE TEST (v5) OK — turns=4 steps=4 stations=11 tokensIn=750 model=deepseek-chat`
3. **锚点闭环**：复制 → 刷新页面 → 粘贴解析 → 定位到同一条（含未加载历史的情况）
4. **窗口内检索**：在已加载的 ≥20 轮轨迹里搜工具参数，命中并能跳转；**边界断言**：更早未加载的历史不得被判为"无结果"，UI 必须标注"更早 N 页未加载"
5. ~~**预算与中断**~~ **（作废：索引已随 D2 取消，无边可中断）**
6. **共存性（2026-11-13 实测通过）**：官方「轨迹」页签在切换前后 `main` 的 `innerText` 长度与节点数**完全一致**（15068 字符 / 1425 节点），切回后 `dstv_` 残留节点 0；卸载并重启后页签只剩 `对话` / `轨迹`、`style[data-plugin-css]` 里 `traceview` 为 0 条、`data-slot-error` 0；重新安装后页签恢复 3 个、站点 57、锚点输入框在位
7. **降级（2026-11-13 实测并修复）**：初版**会崩**——`eventNodes` 含 `null` 抛 `Cannot read properties of null (reading seq)`，`runningCalls` 传对象抛 `not iterable`，`requests` 传对象抛 `not iterable`。已加 `safeList()` 统一强制转换，13 组畸形输入全部不崩且返回空树；单测固化
8. **合成记录**：构造一个被中断的合成前缀（小数 seq），确认它被标识为"未持久化/不可深链"，且不会把小数喂给 `loadThrough`；落定为 durable 整数 seq 后锚点仍可用
9. **窗口边界（2026-11-13 实测通过）**：三态（无 timing / timing 带 null / 只有开始）分列断言：`startMs`/`endMs` 只能是 `null` 或有限数、**不得为 0**；`timingRecorded` 在无 timing 时为 `false`、在有 timing 但字段为 null 时为 `true`；半截记录的 `endMs` 保持 `null` 而不会被兜底成 `startMs`。三个变异（兜底成 0 / 恒 true / endMs 兜底）全部变红
10. **深链争用（2026-11-13 实测通过）**：先点「加载更早历史」，150~200ms 后立刻粘 `tvp1:e258` —— 最终 57 → 1348 站点、`location.hash` 变 `#tvp1:e258`、详情锚点读数 `tvp1:e258`、无卡死（没有按钮停在正在加载更早）、`data-slot-error` 0
11. **孤立工具结果（已验）**：构造 `call === null` 的 `ToolResultNode`，确认它有 `orphan-tool` station、计入 `stats.tools` 而非 `steps`、锚点为 `tvp1:e9`；真实会话上另有 5 个孤立站点实测存在
12. ~~**stale `p` 回收**~~ **（作废：合成 `p` 条目只存在于索引里，索引已取消）**
13. ~~**宿主 FTS5 能查到当前会话**~~ **（已关闭：FTS5 建不起索引，见 §12.13）**。保留的实测结论：`session_event_search` 在 `targetId` 缺省时确实命中调用方自身历史（`dsh-tool-session-query/lib/index.js:453-454`），只把上界压到当前 step 之前（`:794-798`）——**这条能力存在，但本机规模的索引建不起来**
14. ~~**索引循环的三个守卫**~~ **（作废）**。其中无进展即停的等价守卫保留在锚点翻页循环里：`stationsRef.current.length` 未变化且 `loadOlder()` 返回未移动时立即退出

---

## 9. 里程碑

| 阶段 | 内容 | 说明 |
|---|---|---|
| **M1** | 锚点：整数 durable seq 稳定键 + 合成记录判别 + 可读标签 + 复制 + 深链解析（含 step id 修正、**O1 孤立工具结果 station**）<br>时间点（G4，仅纯呈现部分）：T1 行内起止 + T3 空档标注 + T4 时钟刻度 | 不碰索引层、不灌窗口、不花 token，风险最低，可独立交付 |
| **M2** | ~~全历史检索改走宿主侧 FTS5~~ → **窗口内检索 + 覆盖边界标注**（FTS5 已实测证伪，见 D2/§12.13）；<br>G4 的 T2 时钟轴开关（已完成：等距/按时钟切换）<br>T5 KPI 拆分（已完成：`timingRecorded` 三态） | 检索部分**成本大幅下降**：不再需要 profile 改动、不再需要宿主索引、不再需要"查询结果 → station 坐标"适配 |
| **M3**（v2 候选） | 从某步 fork 重放 / 上下文归因 / 失败与循环标记 | 另出方案。**注**：fork 比原先估计便宜——客户端 `ctx.sessions.fork({sessionId, atSeq})` 已存在，Chat 侧还有官方 `forkAt(seq)` 可参照 |

先做 M1 的理由：锚点是 M2 的基础（跳转要靠它定位）；G4 是纯呈现，能立刻验证我们对 `time` 字段的理解是否正确。两者都能单独验证"我们确实读懂了这套快照"。

---

## 10. 决策项（已给默认值，可否决）

四项都已给出默认取值，按此可直接开工；任一项不同意再改。

| # | 决策 | 默认取值 | 理由 |
|---|---|---|---|
| 1 | 是否建索引 | **v1 不建索引**（只对已加载窗口做内存过滤） | D2 两条路都实测不通；对已加载窗口过滤不需要索引，也就不存在"默认开/关"与内存预算问题 |
| 2 | 检索语料上限 | 已加载窗口本身（无额外预算） | 实测最大会话截断后 `hay` 就有 22.49 MiB；一旦要跨页检索就必然撞预算，故 v1 不跨页（见 D2） |
| 3 | 锚点形态 | **两套都给**：稳定键 `e{整数 seq}` + 可读 `t3s7` | 未解析全史时只给稳定键；解析后附可读形式 |
| 4 | 接受"拉全史"灌入窗口 | **不接受（已反转两次）** | 实测 58 页历史会全部常驻 Chat 且不回收；宿主侧 FTS5 又实测建不起索引（D2）→ v1 不灌窗口、不建索引，只检索已加载窗口 |

---

## 11. 补充：动作时间点与空档（G4）

### 11.1 数据是否够（已核实）

够。官方类型逐节点声明 `time` 为 **"Unix epoch ms from the source session event"**（`records.d.ts`，UserMessageNode/ToolResultNode/CommandNode/AssistantMessageNode 均有此注释）；上游自己的 `ms < 946684800000` 校验也印证了这一点。

可以拿到的时间点：

| 对象 | 字段 | 含义 | 缺口 |
|---|---|---|---|
| 事件节点 | `eventNodes[].time` | 该事件发生的墙钟时刻 | — |
| 用户消息 | `node.time` | 提问时刻 | — |
| 轮次结束 | `turn-end.time` | 该轮收尾时刻 | — |
| 会话结束 | `session-end.time` | 会话收尾时刻 | — |
| 请求头 | `header.time` | 该次请求的生效时刻 | — |
| 助手流式 | `timing.stepStartTime` / `timing.firstTokenTime` | 步骤开始 / 首 token | **起点在窗口外时为 `null`** |
| 工具调用 | `tool.callTime`（发起）与结果节点 `time`（返回） | 起止都有，可直接算耗时 | **call 落在窗口外时配对缺失** |
| 助手完成 | `timing.completedTime` | 最终消息时刻 | — |

右列的缺口意味着：**时间点显示必须容忍"只有一半"的记录**，在窗口边界（尤其全史索引拉到的最老一页）最常见；缺开始时间的只能显示"完成于 …"，缺配对的工具只能显示返回时刻。

### 11.2 两个不同对象的现状（必须分开说）

我最初把"我们的 fork 基座"和"官方轨迹视图"混为一谈，导致两处结论写错。分开陈述：

**A. 我们的 fork 基座（`dsh-trajectory-traceview`）——时间能力很薄**

只有 `fmtClock()`（定义处用浏览器 `toLocaleTimeString()`，无日期），用在三处：站点 `title` 悬浮（`fmtClock(s.time)` 处）、rail 时钟标签（`const clock = fmtClock(...)` 处）、详情头部 `activeClock`（`const activeClock = fmtClock(...)` 处）。没有起止并排、没有时钟比例轴、没有空档。

**B. 官方轨迹视图（`dsh-client-ui-trajectory`）——比我原以为的完整得多**

| 能力 | 证据 |
|---|---|
| 「开始时间」精确到毫秒，格式 `YYYY-MM-DD HH:MM:SS.mmm`，可点击切换 Unix 时间戳 | `StartedAtValue` / `formatStartedAt`（`:3621-3628`、`:3635-3686`） |
| 总时长、TTFT、生成、吞吐量、计时来源 | locale `timing.totalDuration/ttft/generation/throughput/source` |
| **时间线 tooltip 已渲染 `开始 → 结束`**（结束由 `startedAt + durationMs` **推算**，非独立记录） | `:6360-6371` |
| 四种时间线投影 `sequence / duration / time / actual`，其中 `time`/`actual` 为真时钟轴且**不压缩空闲** | `deriveTrajectoryTimeline`（`:6194`）、`deriveTimedTimeline`（`:6223-6274`） |
| 缺数据时降级：`timing.stepStartUnavailable`、`timing.notAvailable` | locale |

**关键限定**：`actualTime`（实际时间）开关在**本安装版是 `hidden: true`**（`:6090-6112`），即能力在、**入口藏起来了**，用户点不到。

### 11.3 真正缺的是什么（已按证据重写）

原稿写的四条，两条错、一条夸大，修正后只剩两条真空白：

| 原稿说法 | 判定 | 修正后 |
|---|---|---|
| ①只有开始没有结束 | **错** | 官方 tooltip 有 `开始 → 结束`；但它是**悬停态**。真空白是**行内常驻起止**，不必悬停 |
| ②时间轴不按时钟比例 | **错** | 官方 `time`/`actual` 投影就是真时钟轴。真空白是**入口被 `hidden` 藏了**，用户其实用不到 |
| ③空档完全不可见 | **夸大** | 在 `time`/`actual` 模式下空白是**如实画出**的；但**不标注**那段空白多长、在等什么 |
| ④跨天/时区没处理 | **对基座成立** | 官方 `formatStartedAt` 含完整日期；是我们 fork 基座的 `toLocaleTimeString()` 无日期 |

所以真正的增量只有两条：**行内常驻起止** 与 **空档的标注（时长 + 保守归因）**，再加上"把被隐藏的时钟轴入口显式做出来"。

### 11.4 设计（已删减）

- **T1 行内起止**：每条记录常驻显示 `开始 – 结束 · 耗时`，不依赖悬停。结束优先用已记录的结束时刻；只有当只有时长时，才用 `开始 + 时长` 推算并**标注为推算值**。缺任一端就只显示存在的那一端；进行中只给开始并标"进行中"。
- **T2 时钟轴开关（保留，但理由已改）**：不是因为官方没有这个能力，而是因为它的入口在本版被 `hidden: true` 藏起来了。我们在自己的 tab 里给一个可见开关：`等距` ↔ `按时钟比例`。
- **T3 空档标注（核心增量）**：相邻记录 gap 超过阈值（建议 60 秒）时画灰带并标时长。原因只做**保守归因**：紧跟用户消息的标"等待输入"，紧跟审批的标"等待审批"，其余标"无记录间隙"。官方是"画出空白但不解释"，我们补的是解释。
- **T4 时钟刻度（收窄）**：只在轴上补 `HH:MM` 刻度文本，并让跨午夜的刻度带上日期。跨天/时区问题官方已解决，我们照它的 `formatStartedAt` 口径做即可，不重复设计。
- **T5 KPI 拆分**：`墙钟总时长 = 模型 + 工具 + 空档`。**待核实**：官方 `timing.source` 已经区分计时来源，动手前要先确认它是否已经给出同口径拆分，避免重复。

### 11.5 注意

T3 的"空档归因"必须保守。我在会话里能看到的"等待"至少有三种来源：等你回话、等审批弹窗、等后台 job 完成。前两种可以从记录结构判断（用户消息 / 审批记录），第三种只能从"两个记录之间无事件"推断，**不能断言**是等 job——所以标"无记录间隙"，把判断留给读者。

另有一条流程教训写在这里备查：本节初稿把"官方没有时钟比例轴/空档能力"当成事实，实际官方 `time`/`actual` 投影早就具备，只是入口被 `hidden` 藏了。**判断"官方没做 X"之前，必须先读它的 locale 字典与投影函数**——字典是它能力清单的自述。同一错误在本节出现过两次。

### 11.6 归属

- T1 / T3 / T4 是聚合与呈现，不碰数据层、不分页、不花 token → 并入 **M1**。
- **T2 需要重新评估归属**：它要复刻官方的时钟轴投影，属于时间线渲染的较大改动，可能该进 M2。
- **T5 待核实后再定**（可能已由官方 `timing.source` 覆盖）。

---

## 12. 复核记录（外部审查可追溯）

### 12.1 审查方式

2026-11-03，通过 Orca 编排一个独立 **Codex** worker 对本文做只读对抗式审查（`dispatchId=ctx_8bd238390f74`）。任务 spec 明确要求它优先猎捕一类特定错误：**"官方没做 X"的错误主张**——因为作者在写作过程中已经因为这类错误翻车两次。每条结论必须带 `文件:行号`，无法验证的必须标注。

### 12.2 它抓到的问题（作者均已独立复验）

| 严重度 | 原文主张 | 实际 | 处置 |
|---|---|---|---|
| **P1 阻塞** | "`seq` 允许小数，锚点写成 `e1234.5`" | `SessionSeq()` 运行时强制非负安全整数，小数直接抛 `TypeError`（`dsh-session/lib/index.js:21-22`）；小数只属于**无持久事件**的合成记录 | 锚点契约改为**整数 durable seq** + 合成判别（当时的写法是 `p{turn}`，第二轮复审后细化为 `p{turn}s{step}`，见 §12.5） |
| P1 | "官方只有开始，没有结束" | 官方时间线 tooltip 已渲染 `开始 → 结束`（`:6360-6371`） | §11.2/11.3 重写，增量收窄为"行内常驻起止" |
| P1 | "官方时间轴不按时钟比例" | `time`/`actual` 投影就是真时钟轴且不压空闲（`:6194`、`:6223-6274`）；但 `actualTime` 开关本版 `hidden: true`（`:6090-6112`） | §11.3 改写为"入口被藏"，T2 保留但理由与归属都改（移入 M2） |
| P3 | `id` 引到 `exports.apply` 处 | 实际 `id` 在 视图注册的 `id` 处，`order` 在 视图注册的 `order` 处 | 已改（这一处是作者上一轮"修正"时新引入的错误） |
| P3 | step fallback 的行号引用偏了 3 行 | 实际在 `s${stepCounter}` 兜底处 | 已改用符号引用 |
| P3 | "包名全仓库 6 处" | 实际 **25 处**（不含 docs/），README 各 8 处是安装/升级/卸载命令，测试注释 1 处 | 已改，并进 R9 验收标准 |
| P4 | "与上游同 order 会抖动" | 旧包 20 / 新包 21 order 不同，并存是**重复 tab**，不是抖动 | D4 / R5 已改写 |
| P4 | 深链容错 | `loadThrough` 在 `loadOlder` 在途时会直接返回、失败被吞（`client.js:346-351`、`:313-335`） | 新增 R10 与验证项 9：等待重试 + 显式报错 |

### 12.3 审查确认无误的部分

- `loadThrough` 可达性链路成立：`SessionBinding.session` → `SessionFace` → `ISession.loadThrough`；`conversation.view` owner 能拿到 `viewRequest` / `openView`
- 纯数据层可单测，基座 smoke test 当时为绿：`TV PLUGIN SMOKE TEST (v5) OK — turns=4 steps=4 stations=11`

### 12.4 教训（写进文档，避免重犯）

**判断"官方没做 X"之前，先读它的 locale 字典与投影函数。** 官方插件的内联中英文字典就是它能力清单的自述——`toolbar.actualTime`、`timing.started`、`timing.source` 这些键在动手写方案前就摆在那里，读了就不会连错两次。同一错误在 §11 出现过两次，均由外部审查纠正。

### 12.5 第二轮复核（聚焦复审，2026-11-04）

第一轮修完之后，把新写的锚点指令单独送第二轮 Codex 只读复审（`dispatchId=ctx_92b4f845670b`），问四件事：`st.seq` 的行为描述是否精确、新修法是否完整、§5.1 是否自洽、还有没有别处依赖 `st.seq` 当身份。**它共提出 6 项，其中 1 项是我第一轮修法自身的漏洞。**

| 严重度 | 我的写法 | 实际 | 处置 |
|---|---|---|---|
| **P1 漏判** | "在助手折叠处写 `anchorSeq` 即可（只要整数）" | **`eventNodes[].seq` 本身含小数**：官方为中断分片合成 `seq: boundary.seq - .9`（`dsh-client-ui-trajectory/lib/client.js:1497-1504`）并放入 `eventNodes`（`:2193-2200`、`:2232-2240`）。所以"整数"不是充分判据 | §4.1 签发条件改为**两条**：整数 **且** 带 durable `messageId`（`records.d.ts:68-73` 说明 `messageId` 只在合成兜底上缺失） |
| P2 错位 | "min-reduce 在 `st.time` 的 min-reduce 处" | 在 **`deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`）**；`st.time` 的 min-reduce 处 是 `st.time` | D1 表、§4.2、R11 全部改 `deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`） |
| P2 碰撞 | 合成键用 `p{turn}` | 一轮可有多个合成 step，**`p{turn}` 会碰撞** | 改为 `p{turn}s{step}`；新增 R12 |
| P3 不完整 | §5.1/§5.2/§5.4 未排除 synthetic | `IndexEntry` 当时**没有 `seq` 字段**，coverage 与"全部按 seq 排序"都会把合成条目算进去 | `IndexEntry` 增 `seq: number \| null`（synthetic 恒 `null`）；coverage 只用 non-synthetic；synthetic 不参与跨轮排序；§4.4 增 `p` 的拒绝/解析分支 |
| P3 未定义 | "落定后 re-issue" 一句话 | 没定义旧 `p` → 新 `e` 的映射行为 | §4.1 增"合成→durable 往返"规则：**不静默重定向**，提示改用 `e` 并按 turn/step 坐标定位；新增 R13 |
| P4 残留 | 改动清单仍写"step id 按 `st.seq` 派生" | 与 D1 新结论矛盾 | 已改为"另开 `anchorSeq`，写入点 `deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`），签发条件见 §4.1" |

它也确认了两件事：`deriveTraceTree` 的 `lastTurnEntry.seq + 0.5` 合成处 的 `lastTurnEntry.seq + 0.5`（我原先写在 `seq + 0.5` 合成处，那里只是传参）、以及 tool-result-only 路径在当前 fork **不生成 step**，所以那条路径不构成额外风险。

**两轮审查的共同教训**：两次 P1 都不是"引用错行号"，而是**我把某个字段的语义想当然了**——第一次以为 `seq` 可为小数（其实是整数契约），第二次以为"是整数就安全"（其实 `eventNodes` 里混着合成小数）。凡是准备把某个字段提升为"身份"之前，必须先查清**它的所有写入点**。

### 12.6 第三轮复核（聚焦复审，2026-11-04）

针对第二轮修完后的版本再送一轮（`dispatchId=ctx_4a1cb4201eae`），问题聚焦：签发条件是否充分必要、`anchorSeq` 落点是否正确、合成契约是否自洽、有无残留矛盾。**它的结论是"不建议按当前文本实现"，并给出唯一阻塞项。**

| 严重度 | 我的写法 | 实际 | 处置 |
|---|---|---|---|
| **P1 阻塞** | §4.1 语法允许 `c<callId>`，但 §4.4 的解析流程把"其余形态"一律判非法 | **`c` 锚点永远解析不了**：语法产出它、解析拒绝它 | §4.4 补齐四种形态的分支，`c` 明确为"`seq` 的易读别名" |
| **P1 漏判** | "只有合成**助手**前缀 seq 是小数" | **工具结果同样有合成小数**：官方中断工具调用生成 `kind: "tool-result"`、`seq: interruptedAt.seq - .8`（`client.js:2416-2439`），并进入 `eventNodes`（`:2205-2207`）。(本轮我独立发现同一处，结论一致) | §4.1 改为**按记录类型分列**的签发表；`messageId` 降为助手类的附加判据，通用判据是"有无 durable 事件 seq" |
| P2 矛盾 | §4.1 说旧 `p` "直接定位"，§4.4 说"在当前窗口找" | 不在窗口的旧 `p` 找不到已索引的 durable 对应项 | §4.4 改为先查全史索引拿坐标，再对 durable seq 走 `loadThrough` |
| P2 越界 | G2 写"每条记录"可深链 | `p` 被明确定义为不可深链 | G2 收窄为 **durable** 记录，并给合成记录定义提示行为 |
| P2 不足 | "在 `deriveTraceTree` 的 durable 补正处（`if (st.seq > n.seq)`） 写 `anchorSeq`" | 该分支**也会收到无 `messageId` 的合成助手节点**，必须逐节点校验；只由 runningCalls 建出的 step（`deriveTraceTree` 的 runningCalls-only 分支）没有助手事件 | §4.2 明确"逐节点校验"与 runningCalls-only step 的锚点归属 |
| P3 不一致 | §5.1 示例结构无 `seq` 字段，正文却要求 `seq` | 示例与契约不符；且 `c` 条目的排序/分页 seq 来源未定义 | 示例补 `seq`；§4.4 定义 `c` 的 `seq` 取自 `ToolResultNode` |
| P3 计数 | §12.5 写"抓到 3 处" | 该表实列 6 项 | 已改为 6 项 |

**三轮审查的规律**：P1 永远出在"我以为某类记录只有一种形态"——第一次是 `seq` 类型、第二次是 `eventNodes` 的合成节点、第三次是"只有助手才合成"。共同的修法是**按记录类型分列，而不是用一条规则覆盖全部**。

### 12.7 第四轮复核（闭环审查，2026-11-06）

第三轮修完后再送一轮，只问一个问题：**§4.1 签发表 / §4.4 解析 / §5.1 结构 / §5.2 采集 / §5.4 排序 五节是否已经闭合**（`dispatchId=ctx_f2984f3ca1fe`）。**结论仍然是 NO**。

| 严重度 | 我的写法 | 实际 | 处置 |
|---|---|---|---|
| **阻塞 INCONSISTENT** | §4.1 要求每个落定 `ToolResultNode` 都有 `e`/`c` 并按 `seq` 定位；§5.1 定义 `kind=tool` 索引项 | §5.2 只从 **stations** upsert，而主循环**没有 `n.kind === "tool-result"` 分支**——工具 cell 仅由助手 `tool-call` 块（助手 `tool-call` 块产出工具 cell 处）与 runningCalls（runningCalls 产出工具 cell 处）产出。assistant 头在窗口外时（`records.d.ts:169-173` 原文 "null when window truncation left the call outside"），该结果**没有 station 可 seek** | 新增 §6 改动项 **O1**：在 `deriveTraceTree` 建 `orphan-tool` station；§4.4 补孤立结果的说明；新增 **R14** 与验证项 10 |
| 非阻塞 | 语法定义了 `t{turn}s{step}`，但 §4.4 只分支 `e`/`c`/`p` | 可读形式没有解析路径，粘贴后落入"其余即非法" | §4.4 补 `t` 分支：先按坐标在索引里换成 `e{seq}` 再走定位；明确它只是别名 |
| 非阻塞 | §5.1/§5.4 未定义 synthetic 同轮二级排序键 | 同轮多个合成条目顺序不稳定 | 增二级键 `(step, callId, key)`，仅用于展示稳定 |
| 非阻塞 | §5.2 未说明 partial 取消后 stale `p` 的淘汰 | 索引会留永不落定的僵尸条目 | 增"本轮合并结束时淘汰 stale `p`"；新增验证项 11 |

**它同时确认已闭合的部分**：助手 durable 走 `e{seq}`、用户/压缩走 `e{seq}`、合成 step 走 `p{turn}s{step}`、运行中 synthetic tool cell 不单独签 `c` 而随父 step 定位、`IndexEntry.synthetic` 的 `seq=null` 与 coverage 排除规则与排序规则三者一致。

**本轮我自己的补充**（它未提及，我在等它期间独立发现）：合成（被中断）工具结果此前的锚点形态是空白——既拿不到 `e`，`c` 又被解析层拒绝，而 `p{turn}s{step}` 无法区分同一 step 内的多个工具调用。已把合成形态扩成 `p{turn}s{step}c{callId}`。

**四轮下来的结构性结论**：每次 P1 都是"某类记录只有一种形态"的同一个假设在换皮（`seq` 类型 → `eventNodes` 合成 → 只有助手会合成 → 工具结果要么 durable 要么不存在 → 工具调用每 step 唯一）。所以 §4.1 最终**从"类 × 单态"改成了"类 × 持久状态"矩阵**，让"另一态"在结构上不可能再被一句话带过。

### 12.8 第五轮复核（M2 索引设计，2026-11-12）

前四轮都在审锚点。第五轮**换靶**，只审 §5 全历史索引，并允许它实测本机会话数据（`dispatchId=ctx_5b72266e70c4`）。**结论：按现稿不可行，建议改用宿主侧 FTS5。**

它给出的实测数据（本机 `~/.dsh/sessions`：376 个日志、压缩 213.99 MB、解压 677.80 MB、409,957 个事件）是这轮的关键——这是第一次有人拿真实数据检验我们的假设：

| 严重度 | 我的假设 | 实测 | 处置 |
|---|---|---|---|
| **P1 不可行** | 客户端 `loadOlder()` 分页 + 内存索引（D2 方案 A） | 最大会话 58,994 事件 / 92.8 MiB / **58 页**；官方 prepend **无 eviction**；Chat 主滚动区**不虚拟化**（`useVirtualizer` 只在 TurnNavigator，`dsh-client-ui-chat/lib/client.js:290` vs 主区全量 `entries.map` Chat 主滚动区的 `entries.map`）→ 58 页全部常驻并渲染 | 方案 A 否决（保留）；当时改投宿主侧 FTS5，**该替代方案也已实测证伪**，见 §12.13 与 D2 定稿 |
| **P1 复杂度** | "分页之间让出事件循环"即可（R2） | `deriveTraceTree` 对全 nodes 排序并多次全扫描（region `pure helpers`），58 页累计扫描 ≈**1,864,792** 个事件（≈最终 59,108 的 **31.5 倍**） | R2 改写：必须增量 fold，不能每页全量重算 |
| **P1 预算** | 单条 4 KB、总量 **32 MB** | 仅截断后 `hay` 就 ≈**22.49 MiB**（1,044/6,834 条被截断），未计 Map/key/meta/数组/station 对象 | §5.3 与决策项 2 改为 **24 MiB 且计入对象开销**；触顶即停 |
| **P1 未处理的失败** | 循环只写了"暂停/可中断" | `loadOlder` 在未打开/无 hasMore/已分页时**静默 return**（`session.js:313-318`），远端错误也被吞（`:327-335`）；resync 会递增 `openGeneration` 丢弃旧 stream（`:402-408`）；设计不检查 no-progress → **可能空转** | §5.2 增五个必须守卫（绑定 sessionId+generation、no-progress、append 后重基线、compaction 清空、切换即 abort）；新增 R15/R16 |
| **P1 我拒绝方案 B 的理由错了** | "上述工具默认排除调用方自身会话" | `session_search` 排除调用方（`dsh-tool-session-query/lib/index.js:748-786`），但 **`session_event_search` 能查自身会话**：`targetId` 缺省即 `caller.id`（`:453-454`），只压上界到当前 step（`:794-798`） | D2 里已更正这条；但即便如此仍救不了宿主方案（见 §12.13），最终 v1 不做全史检索 |

**这轮的教训与前四轮不同**：前四轮都是"文档内部不一致"，靠读代码就能发现；这轮是**假设与现实不符**——"客户端分页应该还行"这个判断，读多少代码都验不出来，只有拿真实会话跑一遍数据才知道要 58 页。**所以凡涉及规模/成本的判断，必须实测，不能推理。**

### 12.9 首次真实安装发现的两个既有缺陷（2026-11-12）

五轮审查全是读代码。第一次真正装进 web profile 并在浏览器里打开后，发现 **fork 在当前 DSH 0.2.1-rc.5 上本来就是坏的**——与锚点设计无关，是上游插件面向旧版 API 写死的结果。

| 缺陷 | 表现 | 根因 | 处置 |
|---|---|---|---|
| **视图完全不渲染** | 页签「轨迹视图」正常出现，点进去视图区只有一个空的 `data-slot-error` 锚点，`console.error` 报 `slot entry crashed in 'conversation.view': Cannot read properties of undefined (reading 'get')` | fork 用 `useSession((s) => s.views.get("trajectory"))` 读快照。**当前版本的会话快照上没有 `views`**，正确入口是视图 props 里的 `useTrajectory`（`dsh-cordis-client-runner/lib/client.js:2462` 的 standard props 清单里明确列有 `useTrajectory`） | 组件签名改用 `useTrajectory`；`inject` 里同样失效的 `getSnapshot().views.get("trajectory")` 改为比较 `getSnapshot()` 本身 |
| **深链死参数** | 聊天→轨迹的定位从未生效，静默无操作 | 组件解构的 `inspect` / `onInspectDone` 在运行时根本不存在（运行时只传 `inspectCall` / `viewRequest` / `openView` / `completeViewRequest`，见 `dsh-client-ui-conversation/lib/client.js:18036-18041`） | 改用 `viewRequest.focus` + `completeViewRequest()`，并删掉死参数（§4.4 已有记录） |

**为什么五轮审查都没发现**：审查者的任务都是"核对文档里的断言与源码是否一致"，没有人被要求**把插件跑起来**。而这两个缺陷只有在浏览器里渲染一次才会暴露——静态阅读 `useSession((s) => s.views.get(...))` 看不出 `s.views` 是 undefined，因为那取决于运行时传入的快照形状。

**这印证了 §12.8 的结论并加以扩展**：不仅"规模/成本判断必须实测"，**"接口存在性"同样必须实测**。文档里所有关于 DSH 客户端 API 的断言，在真正跑通一次之前都只是"读起来像对的"。

**实测结果**（修复后）：视图渲染 278 KB DOM、1341 个 `dstv_` 节点、站点点位 `站点 72 / 72`、详情头部出现 `🔗 复制锚点`，其 `title` 为 **`tvp1:e3019`**——`e` + 整数 seq，符合 §4.1 矩阵对 durable 记录的签发规则。

### 12.10 M1 实现结果：G4 的 T1 / T3 / T4（2026-11-12）

三项全部落地并**在真实 web profile 的浏览器里跑通**（不是只跑单测）。

**T1 行内起止**

数据源不是新造的：`newStepState` 里早有 `startMs` / `endMs`，分别在 `n.timing.stepStartTime` 取 min、`n.timing.completedTime` 取 max 累积，`durationMs` 也由这两者相减得出。M1 只是把 `startMs` / `endMs` 从 step 内部推到 station 上，供渲染层直接读。

按 §545 的规格做了三种情形，并各有断言守着：

| 情形 | 行为 |
|---|---|
| 两端都有 | `HH:MM:SS → HH:MM:SS` |
| 只有开始（进行中） | 只显示开始 + `进行中`，**不推算结束** |
| 两端都没有 | 不渲染该行，**不显示 00:00:00** |

`durationMs` 已由 meta chip 显示（如 `32,324 ms`），因此行内不再重复耗时——这是对规格「开始 – 结束 · 耗时」的一处有意收窄。

**T3 空闲间隔**

相邻站点之间取 `前站 endMs（退化到 startMs / time）` 与 `本站 startMs（退化到 time）` 求差，≥ **30 秒**才渲染 `⏸ <时长>` 色带。阈值 `GAP_MIN_MS` 是我定的：低于 30 秒属于正常调度抖动，标出来只是噪声。任一端缺失则跳过，**绝不凭空造出一个空档**。

**T4 时钟刻度**

复核后发现**已经存在**：站点的 `dstv_axLabel` 一直带 `clock`（`fmtClock(站点时间)`）。所以 T4 无需新代码，只是既有行为。规格说「补 `HH:MM` 刻度」，实际格式是 `HH:MM:SS`，比规格更细——保留，因为秒级对排查有用。

**实测证据**（真实会话「Docker 安装检查」，72 个站点）：

```
T1 起止行      55 条，样例 14:24:21→14:24:53 / 14:24:55→14:25:34 / 14:25:36→14:26:08
T1 user 行     17 条（user 站点只有单一时间戳）
T3 空闲色带    17 条，样例 ⏸ 47,628 ms / ⏸ 61,911 ms / ⏸ 91,668 ms
锚点            tvp1:e3019
slot 错误       0
```

**变异测试**（验证断言真的会失败）：把「缺 timing 时返回 0」和「duration 与 end−start 脱钩」两种错法分别注入，**两次都被测试捕获**。另有一次是测试自身写错了期望值（空档算错成 0 条），也当场暴露并修正——说明这批断言不是恒真。

**未做**：T2（时钟轴开关）按 §559-560 的结论留在 M2；T5（KPI 拆分）仍未核实官方 `timing.source` 是否已覆盖。

### 12.11 O1 孤立工具结果：实现与真实数据验证（2026-11-12）

**问题**：`deriveTraceTree` 主循环只有 `assistant` 分支，工具结果靠 `resultsById` 按 `callId` 挂到对应 `tool-call` 上。若 `tool-call` 不在加载窗口内（或截断后 `call === null`），该结果既不会被挂载、也不会成为站点，**在时间线上彻底消失**。官方视图对此有兜底（`dsh-client-ui-trajectory/lib/client.js:7105` 用 `resultAsText(resultPreview)` 渲染孤儿），所以 fork 比官方少展示数据。

**实现**：在主循环之后、turn 组装之前，收集所有 `kind === "tool-result" && !attachedCallIds.has(callId)` 的节点，按 seq 排序、用 `turnForSeq` 归位，建成 `kind: "orphan-tool"` 的独立站点。附带：
- 卡片（名称 / args / 结果文本，4 行截断）、轴点紫色、详情面板（callId + 参数 + 结果）
- Markdown 导出新分支（含锚点字符串）
- `hay` 纳入 `displayText`，搜索可命中
- `stats.tools` / `stats.errors` 计入，**但 `stats.steps` 不增加**（它不是 step）
- 锚点由 special-stations 分支统一签发，非整数 seq 自动 `synthetic: true`

**一处设计清理**：初版在孤儿站点里自己写了 `anchorSeq` / `anchorKey` / `synthetic`，但 special-stations 分支末尾有 `...d` 展开后又统一重算这三个字段，导致前面的写入被覆盖。变异测试暴露了这点（把孤儿分支的 `anchorKey` 改成 `null` 测试竟不报错）。修正为**单一签发点**：孤儿只提供 `seq`，其余交给 special 分支。这同时让 O1 自动继承 §4.1 的整数校验。

**一处死代码清理**：初版写了 `n.resultPreview` 作为无文本时的回退。**该字段在 `ToolResultNode` 上不存在**——官方视图也不读它，而是用 `summarizeResult(node, t)` 从 `node.content` 现场计算。孤儿的 `content` 已由 `blocksText` 处理（text / image→`[图片]` / reasoning），所以那个回退是永不为真的死代码。已删除，改为错误信息回退（`n.error.code ?? n.error.name`），并为「仅错误无文本」「仅图片」两种真实形态补了断言。

**真实数据验证**：会话「Docker 安装检查」出现 **5 个孤儿站点**（索引 19–23），内容都是此前不可见的真实数据：`advance_fetch` 抓的 GitHub / Kiri Docs 页面、compose 文件摘要、`agentq` skill 内容。点击后详情正常，锚点 `tvp1:e2566`。站点总数从 72 增至 **77**。

**测试**：四组断言（孤儿必须出现、已挂载的不得重复计数、小数 seq 不得签发 `e` 锚点、Markdown 不得漏导出）；三次变异测试全部被捕获——其中一次还揪出了上面那个签发点重复的问题。

### 12.12 T5 核实结论与 T2 实现（2026-11-12）

**T5 的核实结果：官方没有「推算耗时」这回事，因此拆分 KPI 的前提不成立。**

| 核实项 | 结论 |
|---|---|
| `AssistantTiming` 是否有 `source` 字段 | **没有**。只有 `stepStartTime` / `firstTokenTime` / `completedTime` 三个时间戳（`dsh-client-ui-conversation/lib/types/client/contract/records.d.ts:54-61`） |
| 官方如何区分「没有耗时」的原因 | 用 `timingRecorded: boolean`（`= timing !== void 0`），见 `dsh-client-ui-trajectory/lib/types/client/trajectory-record.d.ts:10` 与赋值处 `lib/client.js:7321` |
| 官方是否会用单端推算另一端 | **不会**。`timingRecorded` 为假显示「未记录」，`stepStartTime === null` 显示「步骤开始时间不可用」，从不推算（`lib/client.js:3650-3658`） |
| 本项目是否在推算 | **没有**。`durationMs` 要求两端都有，否则 `null` |

所以原计划里的「KPI 把真实耗时和推算耗时混在一起」**不成立**——不存在混算。真正的问题是另一个：我们把「完全没有 timing」和「timing 有记录但边界落在窗口外」**都压成了 `null`**，无法区分。

**实际做的**：引入 `timingRecorded`（与官方同名同义），详情头部据此显示三种状态：`⏱ 39,224 ms` / `⏱ 未记录耗时` / `⏱ 耗时不全`，后两者带 tooltip 说明原因。

**真实数据下的诚实结论**：会话「Docker 安装检查」的 **55 个 step 全部有完整起止时间，两个「无耗时」分支在真实数据里一条都没出现**。也就是说这两条分支目前只有单测覆盖，没有真实样本。它们不是死代码（窗口边缘、进行中步骤、无 timing 的旧记录都会触发），但我无法声称「实战验证过」。

**T2 实现**：工具栏加「⏱ 等距 / 按时钟」切换。按时钟模式下，空闲色带宽度按 `10 + 15·log₂(1+秒)` 缩放，上限 220px。站点卡片本身宽度不变——**这是对原始规格的有意收窄**：完整复刻官方的时钟轴投影需要重写整条布局（当前是 flex 定宽 264px 流），成本远高于收益，而「长间隔看起来更长」已经能解决「看不出哪段在等」的核心诉求。

**参数是算出来的，不是拍的**：初版用 `28 + 26·log₂`，30 秒就给 157px、5 分钟顶到上限，整条轨道失去区分度——**这是单测单调性断言当场抓出来的**（`n5m === n1h === 220`）。改为 `10 + 15·log₂` 后，30s≈84px、5m≈134px、1h≈187px、4h 后才触顶。

**实测**（真实会话，77 个站点）：切换后 18 条空闲色带全部带 `data-on`，宽度 94/100/108/114px 随 47s/62s/92s/123s 递增。

### 12.13 宿主侧 FTS5 实测证伪（2026-11-12）

第五轮复核把 D2 从"客户端分页"推到"宿主侧 FTS5"，理由是前者代价过高。**这一轮证明后者在本机规模下根本建不起索引。**

**做法**：`~/.dsh/profiles/web/cordis.patch.yml` 末尾覆盖 `session-query-sqlite` 为持久 `path` + `openAt: first-search`（`dsh-base` 与 `dsh-web-app` 两层原本设成 `:memory:` + `never`），删掉 `session-query.db*` 重启，再从页面内用 `POST /api/session/search` 发真实请求（`{type:'client-request', method:'session/search', payload:{args:{request:{query:'compose', limit:5}}}}`）。

**结果**：

| 观测 | 值 |
|---|---|
| 返回耗时 | 426,673 ms（≈7 分钟） |
| 错误码 | `gateway/internal` / `session-search persistence observation did not stabilize after one retry`（`SESSION_QUERY_PERSISTENCE_FAILED`） |
| 进程 CPU | 冲到 208%，随后回落到 0.1%（说明确实干了活，但没提交） |
| `session-query.db` | 4096 B，`-wal` 57,712 B，`persisted_sessions` **0 行** —— 全程未提交 |

**根因**（`dsh-session-query-sqlite/lib/index.js:707-756`）：`_observeStable` 的第 1 轮会 `persistence.list()` → 对每个未索引且非活跃会话全量 `readColdSessionLog` → 再 `list()` 比对，不一致即 `continue`；`STABLE_OBSERVATION_ATTEMPTS = 2`（`:474`），第二轮仍不一致就抛。本机 376 个日志 / 解压 677.8 MB，一轮冷读以分钟计，而 `list()` 的 revision 随任何活跃会话写盘即变——**只要有会话在写，全量建索引的稳定窗口就不存在**。且 `_reconcile` 是 all-or-nothing，失败后 `searchSessions`/`searchEvents` 整体报错，没有局部降级。

**过程中发现的第二个坑**（同样实测）：8 个 `version: 0` 会话含 `subagent/descriptor` v2，converter 直接抛 `unsupported descriptor version 2`；由于 all-or-nothing，**一条坏日志就能让全部检索不可用**。把它们移走后索引才开始真正重建（CPU 起来），但仍卡在上面的稳定窗口问题上。

**第三个坑**（与检索无关，但差点误判成插件故障）：这 8 个会话是"扁平日志"布局，直接放在 `~/.dsh/sessions/` 根下。`listSessionDirs` 会把它们当成 project 目录并抛 `uses the unsupported flat-file layout`（`dsh-session-persistence-jsonl/lib/index.js:3523-3536`），结果 `workspace` 失败并连带 5 个插件 pending（`session-controller` / `schedule` / `workspace-controller` / `ui-deliverables`）。**表面症状是"轨迹页没了"，实际是组合层挂了 5 个插件。** 归位到 `~/.dsh/sessions-archive-v0/` 后启动恢复单行、无告警。

**处置**：撤掉覆盖，恢复 `openAt: never`；删掉 `session-query.db*`；D2 改为"v1 不做全史检索，只检索已加载窗口"（见 D2 定稿）。配置里保留一段注释记录这次证伪，避免后人重试。

**这轮的教训**：第五轮复核给的"改走宿主侧 FTS5"建议，本身也是**未实测的推理**——它正确指出了方案 A 的成本，但把方案 B 当成了免责替代。**推翻一个方案不等于另一个方案成立**；替代方案同样要跑一遍真实规模，尤其是涉及"全量重建 + 快照一致性"这种必然与活跃写入冲突的机制。

### 12.14 D2 定稿后的实现与真实数据验证（2026-11-12）

D2 从"全史检索"降级为"已加载窗口内检索"后，代码上的实际改动只有一处：**把覆盖边界显式说出来**。

原版（v0.3.0）的搜索框只显示 `1/54 命中` 或 `无命中`——在长会话里这会**误导**：用户搜一个早期命令，界面答"无命中"，而真相是那部分历史根本没加载。

**实现**：
- 纯函数 `searchScopeNote(hasMore, loading, t)`：`hasMore !== true` 时返回 `null`（全量已加载，无需提示）；否则返回 `search.scopePartial`，加载中返回 `search.scopeLoading`
- 工具栏搜索框旁渲染 `⬆ 仅已加载范围` chip，tooltip 写明"未加载的部分不会被判定为『无命中』"，点击直接调用已有的 `doLoadOlder()`（复用原版 `action.loadOlder` 那条路径，没有新逻辑）
- 只认真正的布尔：`SessionSnapshot` 上 `hasMore` / `loadingOlder` 都是可选的，用 `=== true` 判定，`undefined` 一律当"已全量加载/未在加载"

**单测 + 变异测试**（新断言 6 条，全部先验证"能抓到回归"）：

| 变异 | 结果 |
|---|---|
| `searchScopeNote` 恒返回 `null` | 红：`D2 must flag the loaded-only range` |
| 忽略 `loading` 状态 | 红 |
| 把 `hasMore !== true` 写成 `if (hasMore)` | 红 |

**真实数据验证**（本机 web profile，2026-11-12 21:5x，装的是本仓库代码，`dsh plugin --profile web add <repo>`）：

| 观测 | 值 |
|---|---|
| 页签 | 3 个：`对话` / `轨迹`（官方）/ `轨迹视图`（本插件） |
| 轨迹视图 DOM | 1,674 个 `dstv_` 节点、**77** 个站点 |
| 输入 `bash` 后 | `1/54 命中`，chip 文本 `⬆ 仅已加载范围`，tooltip 正常，未 disabled |
| 点击 chip | 站点 77 → **146**，命中 54 → **112**，`hasMore` 仍为真故 chip 保留 |

最后一行是重点：这个 chip 不是装饰——**点一下确实会多加载一页并把新命中的站点纳入搜索**。

**仍未做到的**：截图。`Page.captureScreenshot` 在这个 DOM 规模下稳定超时（1,674 节点时必现），所以"视觉观感"这一项**至今没有证据**，只能说布局测量值（站点数、跨度行、色带宽度）都符合设计，不能说"看起来没问题"。

### 12.15 收尾优化（2026-11-12）

**1. profile 配置瘦身**：D2 那段 10 行长注释压成 4 行，保留"不要再试"的结论与文档指针（`~/.dsh/profiles/web/cordis.patch.yml`，3826 B）。401 修复的 `llm-deepseek` / `llm-deepseek-account` 禁用块原样保留。

**2. 旧会话暂存后删除**：8 个旧会话先移到 `~/.dsh/sessions-archive-v0/`（1.8 MB）并写 `README.md` 说明为什么必须移出（扁平布局会让 5 个插件不激活）、为什么加载不了（descriptor v2）、以及恢复步骤。当时**没有直接删**——这是用户数据，决定权不在我。2026-11-13 用户确认内容不需要，已连同暂存目录一并删除。

**3. D5 身份改造落地**（见 D5）：包名 / patch id / 客户端模块 id / 样式标签 id / `dataset.plugin` / view id / order / `engines` / 仓库地址，共 9 处，加 README 中英各 8 处、测试头部 1 处。`version` 从 0.3.0 提到 0.4.0——功能集已明显超出上游。

**4. README 补齐说明**：新增"检索范围显式标注""站点可定位可复制""时间看得见"三组特性，顶部加醒目的"这是增强版、不要与原版同装"，License 段补上游署名与实质改动清单（MIT 要求，也便于将来给上游提 PR）。

**验证**：改名重装后重启单行无告警；3 个页签（`对话` / `轨迹` / `轨迹视图`）；77 站点 = 72 步骤 + 5 孤立；`dstv_spanRow` 72 条；搜 `bash` → `1/54 命中` + `⬆ 仅已加载范围`；单测全绿。

### 12.16 G2 收敛：锚点闭环、以及 `loadThrough` 被实测证伪（2026-11-13）

**背景**：G2 的验收判据是"复制锚点 → 刷新 → 粘贴 → 精确回到同一条记录"。改动前只完成了"生成 + 解析"，**没有粘贴入口，也没有跨页定位**——能复制出一串 `tvp1:e3019`，但用户无处可粘。这一节记补齐过程。

#### 补上的三件事

1. **🔗 锚点粘贴输入框**（工具栏）：回车定位，Esc 清空；解析失败、目标未持久化、目标未加载都各有明确提示（`anchor.bad` / `anchor.notPersisted` / `anchor.notLoaded`），并常驻头部状态条，不会只挂在详情面板里看不见。
2. **URL 哈希双向联动**：定位成功后 `history.replaceState` 写入 `#tvp1:...`；反向也监听 `hashchange`，手改 URL 或浏览器后退都能重新定位。**刷新页面仍停在同一条记录**（实测）。
3. **跨页自动向前翻页**：目标不在当前窗口时，自动调用 `loadOlder()` 直到命中。

#### 实测：`session.loadThrough(seq)` 不可用

原设计（§6 旧稿）写的是"定位改用 `session.loadThrough(seq)`（不再手写分页循环）"。**真机验证表明这条行不通。**

观测（真实会话，57 站点）：

| 调用 | 返回 | 站点数 | 说明 |
|---|---|---|---|
| `loadThrough(1)` | 解析成功 | **57 → 57** | 没变化 |
| `loadOlder()` | 解析成功 | **57 → 118** | 正常 |

埋点进一步确认：`loadThrough` 确实动了 `baseSeq`（`inject` 里比对 `session.baseSeq` 前后不同，返回 `moved: true`），但**轨迹投影没有任何波动**——`stationsRef.current[0].anchorSeq` 仍然是 11693，`e1` 一次都没出现。

读官方实现（`dsh-api-session-controller/lib/types/client/sessions/session.js:337-396`）能对上：`loadThrough` 的循环体是 `events.prepend(...)`，累积到 `pending.pages`，收尾时 `if (generation === this.openGeneration && pending.pages.length > 0) this.prependWindow(...)`。也就是说它只在**事件源**这一层拼接，而没有走 `loadOlder` 那条会触发会话投影重建的路径；同时它有一串**静默早退**（`openState !== 'open'` / `!hasMore` / `baseSeq <= seq` / `loadingOlder`），调用方拿不到任何失败信号。

**结论**：跨页定位改回 `loadOlder()` 有界循环，并用 `anchorSeqFloor()`（当前窗口最小 `anchorSeq`）判断"已经翻到覆盖目标的位置就停"，避免无谓地拉全史。循环同时受 `ANCHOR_MAX_PAGES = 40` 与 `hasMore` 双重约束。

#### 真机验证（跨页）

| 场景 | 结果 |
|---|---|
| 窗口 57 站点，粘贴 `tvp1:e1` | 自动翻页到 **1348 站点**（窗口下界推进到 `e203`）；`e1` 在该会话中确实不存在，故如实提示"不在当前窗口"——**没有假装成功** |
| 同一会话粘贴 `tvp1:e203` | 定位成功，URL 变为 `#tvp1:e203`，详情锚点读数 `tvp1:e203` |
| **冷启动**：直接打开 `?token=…&tvp1:e203` | 自动翻到 1348 站点并定位到 `tvp1:e203`，无需任何手动操作 |
| 单元测试 | 全绿；4 个变异（floor 取最大 / 不翻页 / 非法锚点也翻页 / 哈希不去重）全部变红 |

#### 顺手修掉的两个真 bug

1. **`nextHashFor` 的"是否改写"判据是错的**：初版写成"返回值是否等于入参"。字符串是原始值，函数重新拼出同样的文本时 `===` 仍为 `true`——这个断言**抓不到变异**（实测变异后测试照常全绿）。改为显式返回 `{hash, changed}`，调用方只看 `changed`。
2. **测试断言用值比较代替身份比较**：同上的根因，一并改掉。

#### 一处仍未验证

`ANCHOR_MAX_PAGES = 40` 是否够用取决于单个会话的页数（最大真实会话 58 页）。触顶时会如实提示"不在当前窗口"，不会静默失败；但**没有真实样本触发过触顶**，所以这个上限的实际表现属于未验证项。

### 12.17 §8 验证债清算（2026-11-13）

此前 §8 的 14 条验证计划里有 7 条从未真正跑过。这一轮逐条清算，结果分三类。

#### 一、真发现 bug（已修）：畸形快照会让整页崩

**这是本轮最重要的发现。** `deriveTraceTree` 直接吃另一个插件产出的快照，此前**完全没有防御**：

| 输入 | 改动前 | 改动后 |
|---|---|---|
| `eventNodes: [null]` | 💥 `Cannot read properties of null (reading 'seq')` | 跳过该条，返回空树 |
| `runningCalls: {}` | 💥 `object is not iterable` | 视为空 |
| `requests: {}` | 💥 `is not iterable` | 视为空 |

修法：新增 `safeList(value)` —— 非数组返回 `[]`，数组则丢弃 `null`/非对象元素；`eventNodes` / `runningCalls`(两处) / `requests` 全部改走它。`callSchemas` 原本已有 `instanceof Map` 守卫，`partial` 已有 `Array.isArray` 守卫。

单测固化 13 组畸形输入（`null` / `undefined` / `{}` / 字符串 / 数字 / 各类字段错型组合），断言"不抛异常且返回带 `stations[]` 的空树"。变异验证：把 `safeList` 的 `Array.isArray` 守卫去掉 → 测试红。

**为什么以前没发现**：所有测试都在造"正常"快照。而这类崩溃一旦发生，用户看到的是**整个轨迹页白屏**，且 error boundary 只会记一条 `slot entry crashed`，很难追到根因。

#### 二、验证通过（无需改动）

- **§8 第 9 条·窗口边界**：三态分列断言通过（无 timing / timing 带 null / 只有开始）。关键点是"缺失不得兜底成 0"——0 是合法 epoch 值，兜底会把"未记录"伪装成"记录于 1970"。三个变异全部变红。
- **§8 第 10 条·深链争用**：分页在飞时粘锚点，150ms 后仍能正确翻页（57 → 1348 站点）并定位、写 URL、无卡死。
- **§8 第 6 条·共存性**：官方页签切换前后 `main` 的 innerText 长度与节点数**完全一致**（15068 / 1425），切回后 `dstv_` 残留 0；卸载重启后页签只剩两个、样式标签无 `traceview` 残留；重装后完全恢复。

#### 三、作废（对象已随 D2 消失）

§8 第 5 条（预算与中断）、第 12 条（stale `p` 回收）、第 14 条（索引循环守卫）三条的验证对象是**索引**，而索引已随 D2 取消。唯一有价值的部分——"无进展即停"——已等价实现在锚点翻页循环里。

#### 仍然没有证据的一项

**视觉观感。** `Page.captureScreenshot` 在 1300+ 站点、1600+ `dstv_` 节点的 DOM 下稳定超时，至今拿不到一张图。功能正确性有测量值和断言支撑，**但"好不好看"我无法作证**。

### 12.18 M3 可行性探测：fork 可做，但比原估计贵（2026-11-13）

设计里对 M3 的原判断是"fork 比原先估计便宜——客户端 `ctx.sessions.fork({sessionId, atSeq})` 已存在，Chat 侧还有官方 `forkAt(seq)` 可参照"。**探测结果：一半对一半错。**

#### 探到的三件事

1. **`ChatView` 的 `forkAt` 不是 owner prop 继承来的。** `conversation.view` 的 owner props 至今仍只有四个（`dsh-client-ui-conversation/lib/client.js:18035-18041`：`inspectCall` / `viewRequest` / `openView` / `completeViewRequest`），**没有 `forkAt`**。官方 Chat 是自己在 `inject(sessionId)` 里造的（`dsh-client-ui-chat/lib/client.js:13300-13314`）：

   ```js
   forkAt: (seq) => {
     ctx.sessions.fork({ sessionId, atSeq: seq, increaseTitle: true, onCreated: ... })
       .then((childId) => { ctx.uiWorkspace.openSession(childId); })
   }
   ```

   所以"有 `forkAt` 可参照"实际意思是"有**写法**可参照"，不是"这个能力现成能拿到"。

2. **`ctx.uiWorkspace` 未在 `inject` 声明里会直接抛错。** 首次探测报 `cannot get property "uiWorkspace" without inject`——本插件的 `inject = ["slots","locale","sessions"]` 里没有它，运行时硬失败，不是返回 `undefined`。要开 M3 必须同步改 `inject`。

3. **补齐声明后全部可用**：`hasFork: true`、`hasUiWorkspace: true`（`openSession` 为函数）、`hasSessionController: true`、`sessionId` 为 string。

#### 成本重估

| 项 | 原估计 | 实测后 |
|---|---|---|
| 拿到 fork 能力 | "已存在，可直接用" | 需在 `inject` 加 `uiWorkspace`，并在 `inject` 里照样手写 `forkAt`（约 10 行） |
| UI 入口 | 未评估 | 站点详情里加"从此步分叉"按钮 + 二次确认（fork 会产生新会话，不可撤销） |
| 边界 | 未评估 | `atSeq` 必须是**存在的 durable seq**；合成站点（`p` 锚点）不能 fork；分叉后要能切换/提示到子会话 |

**结论**：M3 不是"几乎白捡"，但也确实不贵——核心能力都在，主要工作在 UI 与边界处理。**探针已全部移除，工作区干净**（`git status` 无改动，页面 `window.__m3probe` 为 absent，60 站点正常渲染）。

#### 顺带确认：截图通道彻底不可用

本轮又试了三条路，全部失败：

| 尝试 | 结果 |
|---|---|
| `page.screenshot()` 全页 | `CDP request timed out` |
| `page.cdp('Page.captureScreenshot')` 原样调用（jpeg/低质量/`optimizeForSpeed`） | 同样超时 |
| 先 `Emulation.setDeviceMetricsOverride` 缩到 420×300 再截 | 同样超时 |

也就是说超时与**视口大小、编码、DOM 规模都无关**，是这个 CDP 通道本身不可用。`page.snapshot()` 只返回可访问性树（890 字符），不含视觉信息。**视觉观感这一项，我不会再声称能验证。**

### 12.19 Codex 复核：三条建议与采纳结果（2026-11-13）

请 Codex（经 Orca worker）对本项目后续方向做了独立评审。它给出三条建议，**我逐条核实引证后全部采纳并实现**。

#### Q1：它赞成暂缓 M3，但理由和我不同（重要）

我的理由是"定位错位 + 官方已覆盖"。Codex 指出更准确的理由是**机会成本**，并给了一个我没考虑到的反面场景：

> 唯一明显更值的场景，是**一轮内保留昂贵、可安全重用的搜索/只读工具结果，只改后续回答**；而副作用工具的会话分叉**不会回滚工作区**，因此不能泛称可重放。

这条比我原来的判断更精确：M3 并非"没用"，而是**只在"只读工具已花费高昂成本 + 后续回答有问题"这一个窄场景**下更值，而这个场景同时又受"工作区状态无法回滚"的严重限制。**结论不变（不做），但理由修正**。

#### Q2-1：提示词差异只看到"字符数变了"，看不到"哪里变了"

**核实属实**：`promptDiffOf` 原本只产出 `systemDelta`（字符数差）和工具名增删。而 `RequestPromptChange.previous` 是完整的 `ConversationPromptSnapshot`（含 `system` 全文与 `tools` 数组，见 `dsh-client-ui-conversation/lib/types/client/contract/request-inspection.d.ts:10-21, 42-55`），**数据一直都在，是我没用**。

这正是"调优提示词"场景的核心痛点：改了一句系统提示，界面只说"字符 +12"，用户无法确认改的到底是哪句。

**实现**：`promptTextDiff()` 做**公共前后缀裁剪**（一次中间改动不会显示成"全都变了"），返回变更行、起始行号、是否截断；`changedTools()` 按 `名称+描述+schema` 比较，**同名但定义改了**的工具单独标为 `~`。UI 增加可展开的 before/after 双栏。

#### Q2-2：近似重建的上下文可能被误当成"答案的原因"

**核实属实**：消息列表是 `reconstructMessages()` 按日志重建的，但不代表服务端实际收到的字节；而面板上没有任何区分标记（原文只有一句"近似重建"，且被埋在长文案里）。

**实现**：`evidenceOf()` 产出三级标记并在面板上以徽标呈现——`原始记录`（来自日志原字段）/ `近似重建`（按日志重新拼出）/ `可能不全`（窗口外历史未加载），每个都有 tooltip 说明"不要把它当成唯一证据"。

#### Q2-3：整段轨迹导出对"复盘单个失败步骤"太重

**核实属实**：`buildTraceMarkdown()` 一次性导出全部轨迹。想复盘某一步为什么错，用户得复制整段再删。

**实现**：`buildStepMarkdown()` + 详情头部「📋 复制本步复盘」按钮。一个包内含：锚点、证据等级、请求配置、提示词/工具差异（含 diff 代码块）、思考/正文/工具参数/工具结果、重建消息摘要。实样已人工核对。

#### Q3：它指出的最大风险——快照契约漂移

> 当前包声明 `dsh >=0.2.1-rc.1` 却依赖多个具体字段，`safeList` 会把类型变化**压成空数据而显示空态**

**这条我认，而且它指出了我上一轮防护的副作用**：`safeList` 让崩溃变成"安静的空白"——比崩溃好看，但**更难察觉**。计划中的应对已记入待办：契约夹具 + 显式"不兼容"状态，而不是静默空态。

#### 验证

- 单测新增 4 组断言块，**6 个变异全部变红**（不裁剪前后缀 / 相同文本也返回差异 / 工具只比名字 / 复盘包不带锚点 / 不复述证据等级 / 不写工具结果）
- 其中 M3 变异（不写工具结果）**第一版没抓到**——原断言只检查"有没有 ```"，而参数块本身也有围栏。改成"必须包含工具结果文本片段"后才抓到。**这是本轮第 5 次出现"断言看起来对、实际抓不到"的情况**
- 真机验证：证据三标签正常渲染（`原始记录` / `近似重建` / `可能不全`）、`复制本步复盘` 按钮在位、`data-slot-error` 0、单测全绿
- 一处**未能现场验证**：当前这条会话前 40 个站点没有提示词变更记录，所以真实 UI 里的 diff 双栏渲染只能靠单测与构造数据证明，**没有真实样本**。已如实记录

### 12.20 契约漂移防护：Codex 第二轮复核（2026-11-13）

请 Codex 复核"静默丢数据"风险。**它纠正了我的一处证据错误**，并给出可直接执行的判据。

#### 先认错：我给出的 fixture 证据不成立

我在请求里声称"混合数据会显示 1 个站点、另外 2 个静默消失"。Codex 指出我贴出的样例 `stations: 0`，并说"未提供输入的『带 turn 1 站点』不可复现"。

**我自己重跑后确认它是对的**：

- 贴出的 mixed fixture（`user` + 两个未知名）→ **0 站点**，因为 `user` 节点只进 `pendingUser`，要等 `flushUser` 在有 turn 之后才落地
- 我随后试图用 `kind: 'turn/start'` 造 turn → 仍然是 0，因为**投影器根本不消费 `turn/start`**，turn 只会由 `assistant` / `tool-result` / 特殊事件 / `runningCalls` 触发创建

**真实的"静默丢数据"是能复现的，但构造方式不同**：一个可识别的 `assistant` 节点 + 两个未知 kind → `stations: 1`，两个未知节点**无声消失**。证据成立，但我的原始构造是错的。

#### 采纳的判据（Codex 给的，比我原来的想法更精确）

1. **已知 kind 名单由投影器自己拥有**（`KNOWN_NODE_KINDS`），紧贴投影逻辑，避免"画什么"与"认识什么"两张皮
2. **最低契约**：hook 存在、snap 是对象、`eventNodes` 存在且是数组、每项是对象且 `kind` 为非空字符串、`seq` 为**有限数值（允许小数）**。缺项/错型 → 不兼容态
3. **混合有效与未知/无效记录时，保留有效站点并显示计数**——不因为有几条坏的就把整页判死
4. **普通空态只用于"契约通过且确实没有可显示数据"**的快照

#### 实现

- `snapshotContract(snap)`：返回 `{ok, problems[]}`，问题码可读（`no-snapshot` / `missing-eventNodes` / `eventNodes-not-array` / `bad-node-shape`）
- `unknownNodeStats(nodes)`：分别统计 `unknown`（kind 不认识）与 `invalid`（结构不可用），并列出不认识的 kind 名
- `isEverythingUnknown(nodes, stats)`：**单独一类升级信号**——契约检查全过但一条都认不出
- UI：非空时头部显示 `⚠ N 条记录无法识别 [kind1, kind2]` / `⚠ N 条记录结构异常`；空态区分「不兼容」（含原因码）与「暂无数据」

#### 实现途中发现的新坑（这条最有价值）

**只做 `snapshotContract` 是不够的。** 我模拟 DSH 升级把 kind 全部改名（`turn.start` / `message.user` / `message.assistant`），结果：

```
stations: 0 | contract.ok: true | problems: []
```

字段名一个没变、类型全对、`seq` 全合法——**契约检查通过，但一条都认不出**，空态仍然会显示"暂无数据"。也就是说 Codex 原话"缺项/错型走不兼容状态"漏掉了"字段合法但语义全变"这一类，而这类恰恰是最可能的升级方式。

补了 `isEverythingUnknown()` 作为第二个独立触发条件后，同样的场景正确升级为不兼容态，并在原因码里带上 `unrecognized-kinds: turn.start|message.user|message.assistant`——**用户能直接看到是哪些 kind 不认识**。

#### engines 修正（采纳 Codex 建议）

`engines.dsh` 从 `>=0.2.1-rc.1` 改为 **`=0.2.1-rc.5`**（本机 `dsh --version` 实测）。理由：宽范围是"兼容声明"不是"测试记录"，钉到实测版本更诚实；后续实测通过再放宽。版本号同时提到 0.6.0。

#### 验证

新增 4 组断言块，**5 个变异全部变红**：未知 kind 不计 / 空快照判不兼容 / 小数 seq 判非法 / 已知名单漏项 / 不升级为不兼容。

**真机负向验证**：当前会话 66 站点、`incompat` 0、漂移徽标 0、`data-slot-error` 0 —— 说明正常数据**不会误报**。模拟升级场景用构造数据验证正确升级（无法在真机上制造 kind 改名，这一点如实记录）。

### 12.21 第三轮复核：三个投影错误 + 一个文案说谎（2026-11-13）

请 Codex 做第三轮评审，要求它先跑测试、再读代码。**它没有推荐任何新功能**（"Q1 暂无新功能值得排在正确性修复前"），而是找出四个真缺陷。我逐个复现，**全部成立**。

#### 缺陷 1+2：用户消息的归轮逻辑是错的（最严重）

**现状**：`user`/`steering`/`context` 节点先塞进 `pendingUser`，等遇到 assistant 或特殊事件时才 `flushUser(turn, seq)`，且 flush 到"当时那个 turn"。

两个后果：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 快照里**只有** user 消息 | `stations: 0` —— **整条消息凭空消失** | `stations: 1`，正常显示 |
| 第二轮提问（该轮还没有 assistant） | 被挂到 **turn 1** 名下 | 归到 **turn 2** |

第二个更隐蔽：用户在界面上看到"第二轮提问"出现在第一轮的分组里，会直接误判上下文边界。

**修法**：user 节点若有 `turn` 字段（或 `partial.turn` 可用）就直接建 turn；否则进 `pendingUser`，循环结束时若仍未归位，**给它自己的 turn**（而不是挂到 `lastTurnEntry` 或丢弃）。

#### 缺陷 3：同一个工具调用被算两次

`runningCalls` 与 `partial` 可以同时描述同一个在飞调用。`partial` 的分支会检查 `attachedCallIds`，但 `runningCalls` 的分支**只检查不认领**，于是：

```
stats.tools: 2   ← 实际只有 1 个工具
tool cells: [{call:"dup1"}, {call:"dup1"}]
```

**修法**：`runningCalls` 分支也执行 `attachedCallIds.add(c.callId)`。

#### 缺陷 4：单步复盘包漏掉子调用、静默截断结果

- `subCalls` **完全没写**——而子调用恰恰是"这一步为什么失败"的关键
- 结果 `slice(0, 4000)` **没有任何截断标记**，读者无法知道拿到的是残缺结果
- 重建消息只输出一行 preview，不是正文

**修法**：补子调用（名称/耗时/参数/结果首行）、截断时写明 `…(5,000 字)`、消息改为完整正文。

#### 缺陷 5：中文文案说了 UI 没做的事

`view.incompatibleHint` 中文写的是"这里会**显示为空**而不是崩溃"，但实际 UI 显示的是**明确的警告态**。英文文案是对的。已修正中文。

#### 关于 Q3（单文件 2,949 行要不要拆）

Codex 建议**不拆**：locale/style/helpers/view/entry 已有清晰 `//#region` 划分，个人插件且要求单 bundle，拆文件会额外引入构建链。**我同意**——拆分的收益主要在多人协作与独立发布，这里都不成立。

#### 验证

- 新增 7 组断言（4 个缺陷 + 子调用/截断标记/文案）
- **4 个变异全部变红**：user-only 又丢 / runningCalls 不认领 / 复盘包不写子调用 / 静默截断
- 真机：66 站点、`incompat` 0、`slotError` 0、`复制本步复盘` 在位
- **过程中我又写错两次断言**：一次断言中文字面量 `"5000"`，实际是 `fmtInt` 格式化的 `"5,000"`；一次 grep 搜错目标误判为"截断标记没生效"。两次都是断言的问题，不是代码的问题

#### 这一轮的意义

三轮复核里，**第三轮最有价值**——它没有提任何新功能，而是指出"已经做出来的东西算错了"。`user` 消息归错轮、工具重复计数，都属于用户**一眼看不出、但结论会被悄悄带偏**的错误。这类缺陷比缺功能严重得多。

### 12.22 收尾优化：把"同类问题"全部查完（2026-11-13）

在第三轮复核修完之后，我按同样的思路把剩余同类问题扫了一遍，不只看 Codex 点名的几处。

#### 一、承诺与实现不符（3 处）

1. **`anchor.jumpTip` 说"自动向前翻页"，但没说有上限**。实测 `ANCHOR_MAX_PAGES = 40`，触顶时原本只说"不在当前窗口"，用户不知道该手动再拉一页。现在：
   - 记录翻页停止原因（`capHit`），触顶时给可操作提示「已向前翻页 40 页仍未找到；可先手动点『加载更早历史』再重试」
   - 中英文提示文案都写明"有页数上限"
2. **i18n 完整性审计发现两个真缺失**：`t()` 在键缺失时会静默回退成原始 dotted id 直接显示在 UI 上（例：`detail.request` 会原样印出来）。实测**中文缺 `anchor.capped`、中英都缺 `detail.request`**。补齐后新增**中英键 parity 断言**，变异（删掉任一键）立即变红。
3. **中文 `view.incompatibleHint` 写"显示为空"**，与实际的警告态不符（第三轮已修，此处复核确认）。

#### 二、功能盲区：6 类站点点「复制本步复盘」导出空壳

这是本轮自己找到的最大问题。`buildStepMarkdown` 只遍历 `station.cells`，而**孤立工具结果 / 轮次失败 / 重试 / 压缩 / 命令 / 达到 maxTokens** 这六类站点把载荷放在**站点本身**（`summary` / `message` / `outcomeText` / `resultText` 等），不在 `cells` 里。

实测这些站点的包长度只有 53–59 字符——**一个标题加一个锚点，什么内容都没有**，而按钮写着"复制本步复盘"。

**修法**：按 kind 分支从站点字段取载荷，孤立工具额外补参数/错误名/结果，并把截断改成显式标记。新增测试逐类验证"包里必须有正文"和"载荷文本必须出现"，3 个变异全部变红。

#### 三、易读性：长会话 KPI 显示成 `3600.0 s`

`fmtDur` 只做 ms / s 两档，而它唯一的使用点是 KPI 的**总工具耗时**。在长会话上会输出 `3600.0 s` / `86400.0 s` 这种没法读的数。改为 ms / s / min / h 四档自适应，边界断言覆盖 59999 ms（仍是秒）到 24 小时。

#### 四、排查过但确认没问题的

- `attachedCallIds` 其余三处「检查即认领」都正确，没有第二处重复计数
- 每个已知 kind 单独喂最小节点，10/10 都产出站点（`user`/`steering`/`context` → user，`tool-result` → orphan-tool，其余各归各位）
- 新 turn 之后紧跟的特殊事件（`compaction`）按 seq 正确归到新 turn，没有被旧 turn 抢走
- `user → assistant → user → assistant` 序列无重复站点、归轮正确（4 站点）
- `follow` 模式的 `scrollLeft = scrollWidth` 实现属实，文案没夸大的地方

#### 验证汇总

- `node test/smoke.test.cjs` 全绿
- 新增断言：i18n 双语 parity / 6 类特殊站点复盘包 / `fmtDur` 边界 / 页数上限提示
- 变异测试：删 i18n 键 / 特殊站点包为空 / 丢错误名 / 丢命令输出 / `fmtDur` 退化 → **全部变红**
- 真机：66 站点、`incompat` 0、`data-slot-error` 0、`复制本步复盘` 在位、**页面上无 raw dotted i18n key 泄漏**

#### 仍然没有证据的一项（不变）

视觉观感。CDP 截图通道在这个 DOM 规模下三条路径全部超时，功能正确性有断言，**好不好看需要人眼看**。

### 12.23 视觉证据：截图通道终于打通（2026-11-13）

此前多次记录"CDP 截图通道在这个 DOM 规模下必超时，拿不到任何视觉证据"。这一条**被推翻了**——换了一条完全不同的链路后成功。

#### 找到的可用路径

`Page.captureScreenshot` / `page.screenshot()` 确实全部超时（又试了 `fromSurface:false`、小 clip、`optimizeForSpeed`、缩视口，依旧失败）。但：

```
page.cdp('Page.printToPDF', {...})   → 成功，959 KB / 1 页
qlmanage -t -s 2400 -o <dir> <pdf>  → PNG（macOS QuickLook）
```

`printToPDF` 走的是打印管线而不是屏幕捕获，不受那个超时的 CDP 通道影响。另外自编了一个 Swift 的 CoreGraphics 光栅器（`CGPDFDocument` → `CGContext` → PNG），用于逐页渲染多页 PDF。

**结论**：CDP **截图**不可用，但 CDP **打印**可用。之前的"截图通道彻底不可用"结论说得过宽，应修正为"屏幕捕获通道不可用，打印通道可用"。

#### 第一次真正看到的界面（实测内容）

- 三页签 `对话` / `轨迹` / `轨迹视图` 正常，当前页签高亮
- 工具条两行（回放按钮 / 加载更早历史 / 锚点输入 / 搜索框）完整，无溢出
- legend 色块、KPI 六个、minimap 色带、时间轴、站点卡片、底部详情两栏全部在位
- KPI 实测显示 `3.0 min 工具总耗时`、`16.3M 请求 tokens`、`14k 生成 tokens` —— 单位自适应生效
- 详情面板：`步骤 49` / `已完成` / `44,869 ms` / `首 token 44,126 ms` / `160.2 tok/s` / `复制锚点` / `站点 66 / 66` / `复制本步复盘` 全部可见
- 工具卡片：参数折叠、结果全文、`523 ms` 耗时条正常

#### 一处"看起来像 bug"的误判

放大时间轴时看到橙色方块压住了 `44 15:27:45` 这类标签，一度判定为重叠 bug。DOM 实测（66 个站点逐个比对 `dstv_axLabel` 与 `dstv_tag` / `dstv_hDot` 的矩形交叠）：**0 处重叠**。那是 PDF 打印缩放造成的视觉错觉，不是布局问题。**没有据此改代码**。

#### 仍然的限制

`printToPDF` 拿到的是**打印布局**，不是屏幕实时像素；打印时把 DOM 撑成了 10 页（正常屏显是一页），且 sticky/滚动位置与实时界面不完全一致。但它足以证明**布局结构、文案、颜色、按钮、面板都在位且没有明显错位**。视觉观感这一项，从"完全无证据"变成"有打印布局证据"。

### 12.24 视觉复核收尾：输入框遮挡（真 bug）与两处误报（2026-11-13）

有了可用链路后把整个界面过了一遍，一共 3 个候选问题，**只有 1 个是真的**。

#### 真 bug：宿主输入框压住了详情面板底边

DOM 实测（视口 875 px）：

| 元素 | top | bottom | height |
|---|---|---|---|
| 宿主 `[class*="composerSeat"]`（`position:sticky`，`z-index:7`） | 747 | 875 | 128 |
| 插件根 `.dstv_root` | 76 | 890 | 814 |

插件根的下边界 890 > 宿主输入框上边界 747，**详情面板最后 25 px 被输入框盖住**：`复制本步复盘` 下面那行内容在屏幕上看不到，滚到底也看不到，因为那是容器边界而不是内容。

修法：测量宿主输入框高度，只在"输入框贴住视口底部"（`rect.bottom >= innerHeight - 24`）时才在根节点上补 `padding-bottom`。轮询间隔 1500 ms + `resize` 监听，避免输入框高度变化（多行输入、附件预览）后留白错位。

修复后实测：`rootPadBottom: 128px`，根 `{t:76,b:1006,h:930}`，详情面板 `{t:487,b:890,h:404}`，宿主输入框 `{t:747,b:875}` —— 详情面板底边 890 正好落在输入框上沿之下被撑开的空白里，不再重叠。

#### 误报一：minimap 上橙色方块压住时间标签

放大后看像色块压住了 `44 15:27:45`。实测这些方块是 `dstv_miniTick`，**位于 minimap（t=167..185 的 18 px 色带内）**，而时间标签在下面的时间轴里，两者不在同一区域。PDF 缩放把小色带糊成了一片。**没有据此改代码。**

#### 误报二：详情面板头部右侧的 `↗` 图标像是溢出到面板外

`.`dstv_dHead` 实测 `{l:280, r:1828, w:1548}`，`scrollWidth 1548 == clientWidth 1548`（**无横向溢出**），11 个子元素全部落在 280..1828 内，最右的 `dstv_panelToggle` 在 `{l:1787, r:1814}`，距右边界 14 px 才收口。以 `dstv_root` 右边界为限扫描整棵子树，**没有任何元素越过**。那个"图标"是 `⤢`（`action.expandPanel` 的展开图标）在打印光栅化时的抗锯齿残缺。**没有据此改代码。**

记录这条的目的不是解释图片，而是确立一条纪律：**视觉印象必须先被 `getBoundingClientRect` 证实，再动代码。** 本轮 3 个候选里 2 个是渲染假象，如果凭图直觉改 CSS，会引入"为不存在的重叠加留白"这种更难查的问题。

#### 硬证据

- 修复前：`seatBox {t:747,b:875}` vs `rootBox {t:76,b:890}` → 底部 25 px 覆盖
- 修复后：`rootPadBottom: "128px"`，`detailBox {t:487,b:890,h:404}` 恰好避开 `seatBox {t:747,b:875}`
- 全树越界扫描：`badCount` 中所有条目 `right < -14000`（横向溢出容器内的滚动内容，属正常），**无一条超出根右边界 1828**
- `dstv_dHead`：`scrollWidth == clientWidth == 1548`，`flexWrap: wrap`
- 冒烟：`TV PLUGIN SMOKE TEST (v5) OK — turns=4 steps=4 stations=11 tokensIn=750 model=deepseek-chat`

#### 视觉这一项的最终状态

从"完全无证据"→"打印布局证据 + 关键矩形实测"。能证明的：结构、文案、单位、颜色、按钮在位，无横向溢出，无遮挡。**不能**证明的：滚动行为、sticky 定位在实时屏幕下的表现、动画与 hover 态——这些打印管线天然拍不到。所以这一项标记为**部分通过**，不再宣称"视觉已验证"。

### 12.25 契约考古：`kind: "unknown"` 被误当成版本漂移（2026-11-13）

这一条来自"要不要放宽 `engines.dsh`"的排查，结论却是一个**功能缺陷**，不是兼容性结论。

#### 怎么发现的

为了判断能否放宽钉版，下载了 `0.2.2-rc.1` 与 `0.2.1-rc.5` 做权威契约比对（不看 bundle，看 `.d.ts`）。逐项结果：

| 契约面 | 结果 |
|---|---|
| `contract/request-inspection.d.ts`（`ConversationPromptSnapshot` / `RequestPromptChange`） | **逐字节相同** |
| `ConvViewOwnerProps`（`conversation.view` 的四个 owner props） | **逐字节相同** |
| `conversation.view` 插槽定义（`kind`/`scope`/`owner`） | **相同** |
| `ConversationNode` 联合 | **相同**（11 个成员） |
| `trajectory-contract.d.ts`（`TrajectorySnapshot`） | **逐字节相同** |
| `dsh-session-projection/lib/types/types.d.ts` | 纯增量（新增 `SessionProjectionSummaryExcluded` 等类型标记） |
| `TrajectoryContribution` 的 7 个分支 | **相同** |
| `layout.d.ts` | 只多一行文档注释 |

比对 `records.d.ts` 的 kind 字面量时看到 `'unknown'`，顺着查到：

```ts
export interface UnknownSurfaceNode {
    kind: 'unknown';
    seq: number;
    time: number;
    type: string;   // 原始事件类型
    data: unknown;  // 原始负载
}
```

注释写得很清楚："Known unsupported developer events throw before fallback selection."

#### 缺陷

`UnknownSurfaceNode` 是契约**自己命名的**降级面，含义是"宿主承认这条事件存在、但选择不建模"。我的 `KNOWN_NODE_KINDS` 里没有 `'unknown'`，于是：

1. 它被 `unknownNodeStats` 计入 `unknown` → 头部显示 `⚠ N 条记录无法识别`，暗示版本不兼容；
2. 它没有任何渲染分支 → 时间轴上**直接消失**；
3. 更糟：如果一个会话**只有**这类事件，`isEverythingUnknown` 判定"一条都认不出"，整棵树被换成「无法识别当前会话的轨迹数据格式」。

这是纯粹的**冤枉**：宿主明明认得出（它给了 `type` 字符串），是我把它当成了自己看不懂的东西。一个陌生事件让整个视图改口说"格式不认识"，这正是本插件最不该犯的错——比"少显示一个站点"严重得多。

#### 修法

- `KNOWN_NODE_KINDS` 加入 `'unknown'`，并在注释里写明**为什么**它属于已知（契约文档化的降级面），防止以后被"清理"掉
- fold 阶段为它生成一等站点：`kind: "unknown"`，携带 `eventType`（原始类型）与 `payload`（JSON 预览，`UNKNOWN_PAYLOAD_LIMIT = 2000`）
- 详情面板显示事件类型 + 原始数据；时间轴卡片用**虚线**左边框和灰色圆点，视觉上区别于其它语义色，读作"未分类"而不是"出错"
- 时间轴导出、单步复盘包、搜索 haystack 全部带上 `eventType`/`payload`——否则"哪条事件"这个唯一有用的信息就丢了
- 新增 `safeJsonPreview(value, limit)`：`data` 是 `unknown`，可能含循环引用或 `bigint`，而这是**唯一**一个"必须让读者看到原文"的节点，不能因为序列化失败就抛异常

#### 变异测试（4/4 变红）

| 变异 | 断言反应 |
|---|---|
| 从 `KNOWN_NODE_KINDS` 删掉 `'unknown'` | `DRIFT handled kind treated as unknown: unknown` |
| 把 fold 分支改名成不存在的 kind | `R4 an unknown surface node must produce one station, got 0` |
| haystack 去掉 `eventType`/`payload` | `R4 the event type must be searchable` |
| 复盘包不带 payload | `R4 review pack lost the payload` |

#### 顺带确认的兼容性结论

`engines.dsh` **保持钉在 `=0.2.1-rc.5`**，不放宽。理由是纪律而不是谨慎：上面那张表是**类型级**证据，我**没有**在 `0.2.2-rc.1` 上实跑过。`ConvViewOwnerProps` 相同能保证注册面不报错，但保证不了运行时投影行为不变（这次 `dsh-client-ui-conversation` 的 bundle 就多了附件上传生命周期、`FileDrag` 注入、文本交互注册表等改动）。把"类型没变"当作"能用"来放宽钉版，就是这个项目一直在批的那种"没测就声称通过"。

已把 0.2.2 的比对结论写进 README §12，并把"在 0.2.2 上实跑"列为下一步，需要用户同意后才会动其运行时。

#### 硬证据

- 真机（0.2.1-rc.5）：66 站点、`incompat` 0、`data-slot-error` 0、无 raw i18n key、`复制本步复盘`/`复制锚点` 在位
- 冒烟：`TV PLUGIN SMOKE TEST (v5) OK — turns=4 steps=4 stations=11`
- 新增断言：`R4`（8 条）+ `DRIFT` 已知类型清单加入 `unknown`

### 12.26 在 0.2.2-rc.1 上实跑的尝试：拿到的证据与拿不到的（2026-11-13）

§12.25 说"没在 0.2.2 上实跑过，所以不放宽钉版"。为了不把"没试"说成"不能试"，做了隔离实跑：独立 `npm install` 前缀 + 独立 `DSH_HOME` + 另一个端口，**完全不碰用户现有运行时**。

#### 第一个发现：钉版是硬闸，不是建议

用 0.2.2 启动时会直接拒绝加载：

```
dsh: skipping profile bundle "dsh-trajectory-traceview-plus":
Plugin dsh-trajectory-traceview-plus@0.7.0 is incompatible with dsh 0.2.2-rc.1:
requirements {"engines.dsh":"=0.2.1-rc.5"}
```

同一份日志里 `dsh-union-search@0.10.20` 因为 `engines.dsh` 是一长串显式白名单也被跳过了。这说明：**DSH 升级后插件会整体消失**，而不是降级运行。这一点写进 README 的价值高于钉版本身——用户升级后看到的是"这个页签没了"，需要知道原因。

测法是准备一份 `engines.dsh` 改成 `=0.2.2-rc.1` 的副本（`/tmp/tv222test`），链接进隔离 profile。

#### 拿到的证据（真实、可复核）

| 证据 | 内容 |
|---|---|
| 宿主主动下发 | `/plugins/??…,@deepseek-ai/dsh-client-ui-trajectory/client.js,dsh-trajectory-traceview-plus/client.js,…` —— 我们的 bundle 在 0.2.2 的插件清单里被打了包 |
| 模块执行到位 | 页面 158 个 `<style>`，其中含 `.dstv_root` / `.dstv_hDot` → 模块顶层（纯 helper + CSS 注入）在 0.2.2 上跑通了，没有语法/引用错误 |
| 静态契约 | §12.25 那张表：`ConvViewOwnerProps`、`conversation.view` 插槽、`ConversationNode`、`trajectory-contract.d.ts` 逐字节相同 |

#### 拿不到的证据（诚实记录）

**没能打开一个会话，所以"注册成功 + 真的画出了时间轴"仍未验证。**

隔离环境里没有会话列表：拷贝了 4 个最大的会话日志进隔离 `DSH_HOME`，但 0.2.2 的侧栏按 cwd 分组且自动恢复"上次打开的会话"，恢复一个 208 MB 日志时页面直接卡住（后续 `page.goto` 全部超时，`document.body.innerText` 为空、`style` 数为 0）。换 cwd 重启也一样。另有一个坑：`?token=` 是一次性的，消费后就 303，后续导航拿不到新文档。

#### 结论：钉版不动

`engines.dsh` **保持** `=0.2.1-rc.5`。理由不是"懒得测"，而是**测出来的证据不够**：
- "bundle 被执行"证明不了 `ctx.slots.inject("conversation.view")` 与 `ctx.locale.register` 在 0.2.2 的运行时下接受同样的调用形态；
- 更证明不了投影行为一致——这次 `dsh-client-ui-conversation` 的 bundle 就新增了附件上传生命周期、`FileDrag` 注入、文本交互注册表等运行时改动，类型层面完全看不出来。

放宽钉版需要的是"0.2.2 上打开真实会话 → 轨迹视图画出站点 → 66/66 锚点可跳"这一整套，不是"模块没报错"。

#### 隔离实跑的善后

隔离环境共占约 1.4 GB（`/tmp/dsh222` 913 MB / `/tmp/dshhome222` 466 MB / 拷贝实验件），实验后全部删除；测试用插件副本 `/tmp/tv222test` 与两个契约对比包也一并删除。用户的 `~/.dsh` 与 0.2.1 实例未做任何修改（验证：3080 仍在跑，401 正常）。

### 12.27 升级实况：DSH 0.2.1-rc.5 → 0.2.2-rc.2 + dsh-tui 0.18.0 → 0.20.0（2026-11-14）

用户要求"升级到最新版本，注意 dsh-tui 也要升级适配"。§12.26 当时留的悬案（"没能在 0.2.2 上验证注册与投影"）在这次真机升级里**全部拿到证据了**。

#### 版本矩阵

| 层 | 升级前 | 升级后 |
|---|---|---|
| `@deepseek-ai/dsh` | 0.2.1-rc.5 | **0.2.2-rc.2** |
| `@deepseek-harness-tui/dsh-tui` | 0.18.0 | **0.20.0** |
| `engines.dsh`（本插件） | `=0.2.1-rc.5` | **`=0.2.2-rc.2`** |
| `dsh-union-search` | 0.10.20（白名单卡在 0.2.1 线） | **0.10.22**（`>=0.1.1-rc.2 <0.3.0`） |
| hook 协议 / claude-code hooks | 0.2.1-rc.5 | **0.2.2-rc.2** |
| 插件版本 | 0.7.0 | **0.8.0** |

#### 为什么是 rc.2 而不是 `latest`(rc.1)

dsh-tui 0.20.0 的 `dsh-adapter/contract.js` 写着："0.2.2-rc.2 = primary continuous-CI line"。npm 的 `latest` 标签还指着 rc.1，但 rc.2 才是 TUI 持续集成主跑的那条线。**选 rc.2 是让两个包落在它们各自 CI 覆盖的交叉点上**，不是为了追新。

#### 途中撞到的三件事（都是真问题，不是配置偷懒）

**(1) 升级后浏览器打不开页面。**`page.goto` 一直超时、`fetch` 报 `Failed to fetch`，而 `curl` 一切正常；表面症状是"页面空白"。

真因：0.2.2 收紧了 `/api` 的 `Host` 头校验，ego 浏览器发出的请求被拒，于是 HTML 拿到了、脚本请求全丢。加 `--trusted-host 127.0.0.1:3080 --trusted-host localhost:3080` 后恢复正常。

**这一条我差点判错**：第一次带 trusted-host 启动时成功，但那台浏览器里已经留了 `dsh-auth-…` cookie，无法排除"其实是 cookie 生效"。于是补做了对照实验——清空该 origin 的全部 cookie 后访问裸 `http://127.0.0.1:3080/`（不带 token），页面正常渲染出 209 字符的侧栏。**结论成立：是 trusted-host 起的作用，不是 cookie 残留。**

**(2) `?token=` 是一次性的。**消费后 `/?token=…` 一律 303 到 `./`。所以自动化里"每次 goto 都带 token"其实是第一跳就 303，后面靠 cookie。我一度连续多次 `newPage()` 开新标签，把浏览器拖到加载不出任何文档（`location` 显示 `blank`、`htmlLen 39`）——这是**测试方法把自己搞挂**，不是应用的 bug。记录在此以免下次误判。

**(3) dsh-tui 0.20.0 自带一个内部矛盾。**它的 `lib/types/dsh-adapter/contract.js` 里 `UPSTREAM_VALIDATED_VERSIONS` **已经列了** `0.2.2-rc.1` 和 `0.2.2-rc.2`，注释也写明 rc.2 是主 CI 线；但 `cli/adapters/dsh/index.mjs` 里执行闸门的 `validated` 集合**只冻结到 0.2.1-rc.5**。结果：`dst cli <任意命令>` 全部报

```
dst: ADAPTER_UNAVAILABLE: This adapter validates DSH 0.2.0-rc.2, …, 0.2.1-rc.5; use dst dsh for another runtime
```

交互 TUI 本身正常（`doctor` 全绿），只有 `cli` 这条子命令被自己的硬编码白名单挡住。

处置：**按最小面打补丁**（用户已授权"升级适配"）。只把契约里**已经声明支持**的两个 0.2.2 预发布版加进那个集合，不顺手放宽到 `0.2.2-rc.3`（未验证）或任意版本（那会把"不兼容"这个真实风险放掉）。补丁点同时打在两处：全局安装与 profile 内的副本（两者 md5 相同，必须一致），并在代码里留注释说明为什么。

备份：`/tmp/dsh-tui-adapter-index.mjs.bak-20261114-005940`。

#### 这次终于拿到的证据（§12.26 缺的那些）

在 **0.2.2-rc.2 真机**上（真实会话、真实 Web UI）：

| 验证点 | 结果 |
|---|---|
| 页签存在（`轨迹视图` 与内置 `轨迹` 并存） | ✅ |
| slot 注册生效、视图真的渲染 | ✅ `stmt 66` 站点、66 张卡片 |
| `ctx.locale.register` / `bind` 生效 | ✅ 无 raw i18n key（`node.*` / `detail.*` / `chip.*` 零泄漏） |
| 契约漂移告警未误报 | ✅ `incompat 0`、`data-slot-error 0` |
| 点站点 → 详情面板跟随 | ✅ 点第 31 站 → `站点 31 / 66`，`复制本步复盘` 在位 |
| URL hash 锚点深链 | ✅ `#tvp1:e3019` → `data-active=30` 并滚动到位 |
| 跨页锚点分页 | ✅ 66 → 454 → …，期间显示"正在向前加载更早历史以定位…" |
| 回放控件 | ✅ 点击后 `data-dim=true` 站点数 423 → 621 |
| KPI / 单位自适应 | ✅ `4 轮次 / 49 步骤 / 65 工具 / 2 错误` |

**TUI 侧**：`dsh-tui doctor` 全绿（launcher ↔ profile 0.20.0 对齐、`dsh 0.2.2-rc.2`、凭据已设置）；`cli session list --limit 3` 返回真实会话；`cli session show <id>` 读出 v4 日志头；`cli session export <id>` 导出 Markdown。

`cli auth status` 返回 `CAPABILITY_UNAVAILABLE` —— 这是**该命令在新运行时下的既有行为**（它只报告凭据存在性），而 `doctor` 里 `DEEPSEEK_API_KEY: 已设置` 与 `models list` 都有输出，所以我按"这一条没拿到证据"记录，不写成通过也不写成失败。

#### 结论

- 升级完成，**web / dsh-tui / headless 三个 profile 全部对齐**，启动日志零 `skipping` / `incompatible`
- 本插件钉到 `=0.2.2-rc.2`，版本 0.8.0
- 唯一需要人工记住的运维事实：**0.2.2 起 Web 服务要带 `--trusted-host`**，否则浏览器侧静默拿不到脚本

### 12.28 插件逐个体检：谁该升、谁不该升（2026-11-14）

用户要求"各个插件也检查一下适配情况，能升级的都升级一下"。结论是**只有一个插件该升，另一个刻意不升**，并且顺手改掉本插件一处不准确的声明。

#### 体检表

| 插件 | 当前 | 最新 | 处置 | 依据 |
|---|---|---|---|---|
| `dsh-trajectory-traceview-plus`（本插件） | 0.8.0 → **0.8.1** | — | 钉版已对齐 + **修 `engines.node`** | 见下文 A |
| `dsh-union-search` | 0.10.22 | 0.10.22 | 已最新 | `engines.dsh: >=0.1.1-rc.2 <0.3.0`，覆盖 0.2.2 |
| `dsh-plugin`（TUI） | 2.3.4 → **2.3.9** | 2.3.9 | **已升级** | 见下文 B |
| `@deepseek-ai/dsh-hook-protocol` / `-hooks-claude-code` | 0.2.2-rc.2 | 0.2.2-rc.3 | **不升** | 见下文 C |
| `@visual-journal/dsh-plugin` | 0.2.0 | 无上游 | **不升（无版本可升）** | 见下文 D |
| `@anthropic-ai/claude-agent-sdk`（TUI 可选 peer） | 0.3.287 | 0.3.325 | **刻意不升** | 见下文 E |

#### A. 本插件：`engines.node` 是错的

0.2.2 起 DSH 自己的 `engines` 是 `node: >=24.9.0`（rc.1 和 rc.2 都一样）。而本插件写的是 `node: ">=22"` —— 跟着旧约定抄的。

后果不是"更宽松所以无害"：这是一个**会让使用者装到一半失败**的声明。宿主要求 24.9，插件说 22 就行，两边对不上时插件给出的是错误的期望。已改成 `>=24.9.0`，与本机 `v24.22.1` 和宿主声明一致。

顺带确认：本机 Node 满足 DSH 0.2.2 的 24.9 下限，不需要动运行时。这条**如果当初没搜到上游 release note 就会漏掉**（`npm ls` 不会因为 engines 不匹配而失败）。

#### B. `dsh-plugin` 2.3.4 → 2.3.9：升了，并验证

它是 TUI profile 的插件市场 bundle。新版 manifest 是 `engines.node >=22.6`、peer 只有 `@deepseek-ai/cordis: 4.0.1` 且标记为 `optional`，没有任何 DSH 版本绑定——所以它对 0.2.2 **不构成兼容风险**。

升级后实测：`dsh --profile dsh-tui --dump-config` 退出码 0、零 `skipping/incompatible/denies`；`dsh-tui doctor` 全绿（launcher ↔ profile 对齐 0.20.0）；`cli session list` 仍返回真实会话。

#### C. hook 协议相关的两个包：**不升到 rc.3**

npm 上已经有 `0.2.2-rc.3`，看起来"能升"。但 DSH 本身停在 `0.2.2-rc.2`（`next` 标签是 rc.3，`latest` 还是 rc.1），而 `@deepseek-ai/dsh-hooks-claude-code@0.2.2-rc.2` 的 peer 是**精确钉死的**：

```
"@deepseek-ai/dsh-agent": "0.2.2-rc.2",
"@deepseek-ai/dsh-hook-protocol": "0.2.2-rc.2",
… 七个 @deepseek-ai/dsh-* 全部精确到 0.2.2-rc.2
```

把 hook 包单独升到 rc.3 就等于让它的 peer 全部失配，而宿主仍跑 rc.2。**这类包必须与宿主同版本走**，所以 `0.2.2-rc.3` 不是"可升级"，是"等宿主升到 rc.3 之后再一起升"。这是本轮唯一一个"看起来该升、实际不能升"的项。

#### D. `@visual-journal/dsh-plugin`：没有上游

它是本地 tarball（`~/.dsh/plugins/visual-journal-dsh-plugin-0.2.0.tgz`），npm 上 `@visual-journal/dsh-plugin`、`dsh-visual-journal`、`visual-journal-dsh-plugin` 三个名字全部 404（用 registry 的 search 也搜不到同名包）。**没有可升级的版本。**

能做的适配核查已做：
- `engines.dsh: >=0.2.1-rc.5 <0.3.0` —— 覆盖 0.2.2，不会被宿主跳过
- 启动零拒载，插件面板里正常列出
- 它的后端是本地 Docker（`http://127.0.0.1:4783`），实测 `/api/agent/capabilities` 返回 200 且带了完整的 `api_version / schema_version / endpoints` 清单

#### E. `@anthropic-ai/claude-agent-sdk`：0.3.287 → 0.3.325 是**降级风险**

它是 dsh-tui 的 `peerDependency`，且在 `peerDependenciesMeta` 里标了 `optional: true`；TUI 自己的 `package.json` 与 README 都把它钉在 **0.3.287**。这是 Anthropic 的独立包，**与 DSH 0.2.2 无关**，只服务 `dsh-tui --backend claude`。

把 peer 升到 TUI 未验证的 0.3.325，是拿一个能用的后端去换一个"没测过"的状态——TUI 没有声明支持 0.3.325，升级就等于单方面违约。**刻意不升。**

#### F. 端到端体检结果（全部通过）

- web profile 配置编排：`--dump-config` 退出码 0，零拒载
- Web UI：`data-slot-error` 0，三个页签（`对话` / `轨迹` / `轨迹视图`）俱全
- 插件面板「已安装插件」三项全部列出：`@visual-journal/dsh-plugin`、`dsh-trajectory-traceview-plus`、`dsh-union-search`，界面无「更新」按钮（本机确实都是最新）
- 搜索插件真跑：`web_search` 返回正常结果（含上游 0.2.2 release note，Node 24.9 那条线索就是从这拿到的）
- 视觉日志插件后端：`/api/agent/capabilities` 200

#### 结论

升级了 **`dsh-plugin` 2.3.4 → 2.3.9**；修正了本插件 **`engines.node` 的错误声明**；另外两个看起来"该升"的（hooks rc.3、claude-agent-sdk）**有明确理由不升**，理由写在上文而不是默默跳过。

### 12.29 性能与健壮性：投影成本、流式节流、渲染隔离（2026-11-14）

上一轮列出的「该修的三个」按 1 → 3 → 2 执行。**这一节特意把"测到的"和"没测到的"分开写**，因为其中一项我最终没能拿到真机证据。

#### 一、先量，再改

把 `deriveTraceTree` 拆阶段计时后（3,400 站点规模）：

| 阶段 | 耗时 |
|---|---|
| 节点排序 | 3 ms |
| 建映射 / 请求表 | 8 ms |
| **折叠（逐节点）** | **80 ms** |
| 轮次排序 | 0 ms |
| **生成站点 + haystack** | **109 ms** |
| 合计 | 200 ms |

结论：不是单一热点的算法问题，而是**两个 O(n) 的整表循环**。其中 `haystack` 一项尤其浪费——它把每个站点的全部文本 `join("\n").toLowerCase()` 一遍，**而大多数会话从头到尾没人搜过**。

#### 二、改动 1：haystack 改为按需生成

- 折叠阶段只保留站点本身（文本本来就在 `cells` 里），不再复制成第二个数组
- `stationHay(station)` 在**第一次真正搜索时**从站点字段派生，并缓存回站点上
- 搜索路径 `matchStations` 改走 `stationHay`

实测（`test/` 沙箱内，6,200 节点）：**~150–190 ms**，改前同规模 **~214–265 ms**。独立进程（warm JIT）下 3,200 站点 42 ms、6,400 站点 66 ms。

**注意口径**：沙箱里两个区间有重叠，所以耗时断言**不足以**区分「懒生成」和「急建」。真正钉住这条行为的是**行为断言**：折叠后 `station.hay` 必须是 `undefined`，搜索后必须被缓存。

#### 三、改动 2：流式期间节流重建（`STREAM_REBUILD_MS = 120`）

轨迹快照**每个流式 token 都会变**，而 `useMemo` 只按快照引用去重，等于每个 token 重折一遍全树。现在：

- memo 的依赖改成**历史切片**（`eventNodes` / `requests` / `callSchemas` / `runningCalls`）+「当前在流式哪一步」（`turn:step`）+ 一个 120 ms 的 tick
- 流式文本仍通过 ref 取最新值，所以重建时不会用到旧内容
- 空闲会话**完全不重建**

这样把重建频率从「每 token」（3,200 站点下约 30 次/秒）压到「每秒 8 次」，而 120 ms 的文字滞后对人眼不可见。

**这一条只有算术依据，没有实测**：需要有真实流式输出才能测重建次数，本机没有可触发的流式会话。我把它记为「按构造正确」而不是「已验证」。

#### 四、改动 3：站点卡渲染隔离（`content-visibility: auto`）

滚动区外的站点跳过内容布局与绘制。实测页面：66 站点、`scrollWidth 17688`、**40 张卡高度全为 214 px（零高度 0 张）**，说明 `contain-intrinsic-size: 264px 120px` 没有把卡片压扁。

顺带确认一个风险点：`centerStation()` 用 `getBoundingClientRect()` + `offsetWidth` 计算滚动目标。`content-visibility: auto` 只跳过**内容**的布局，元素**自身的盒子**仍参与布局，所以锚点定位仍拿到正确矩形——这一点被后面的深链实测证实（见第六节）。

#### 五、改动 4：渲染边界（一个站点坏掉不该拖垮整棵树）

新增 `RenderBoundary`（class 组件，`getDerivedStateFromError`），接在三处：

1. **每个站点卡**——单站失败只坏一格，其余照常
2. **详情面板主体**——详情渲染异常不影响时间轴
3. **整个视图注册处**（`SafeTraceMapView`）——外壳级异常给出可读提示而不是空白页

关键设计：`render` 是**在边界内部被调用**的函数，而不是外部先构造好的元素。若传入已经构造好的元素，异常发生在父组件渲染期间，边界根本看不到——这是最容易写错的一点，因此有专门的结构断言守着。

#### 六、验证结果（区分"测到的"和"没测到的"）

**测到的：**

| 项 | 结果 |
|---|---|
| 边界改造后界面无回归 | ✅ 66 站点、`dstv_boundary` 0、`incompat` 0、`slotErrors` 0、`复制本步复盘` 在位 |
| 详情随点击跟随 | ✅ 点第 6/26/46 站 → `站点 6 / 66`、`26 / 66`、`46 / 66` |
| 锚点深链（含新滚动实现） | ✅ 取真实锚点 `tvp1:e12194` → 设 hash → `data-active=19` 精确回到该站 |
| 搜索 | ✅ 键盘输入 `bash` → 命中 76 处、`data-seek-dim` 15 处 |
| 冒烟测试 | ✅ `stations=11` 全绿 |
| 结构守卫（P2） | ✅ 三个变异全部变红：去掉详情边界 / 视图不经 `SafeTraceMapView` / 站点卡改在边界外预建 |

**没测到的（必须记账）：**

- **边界故障注入**：我注入了 `throw new Error("FAULT_INJECTION_PROBE")` 想让某个站点抛错，预期看到「一格红框 + 其余 65 站正常」。但那一刻浏览器连续落入 `about:blank` / 工作区选择页，**没能打开任何一个会话**，因此这次实验的结果无效（`root:false`）。事后重试多次仍打不开会话（宿主本身正常：`curl` 401/303 如常、进程在跑），所以**边界端到端行为至今只有构造正确性与结构断言支撑，没有真机异常路径证据**。
- **流式节流的重建次数**：同因，缺少可触发的流式会话。

这两条记在这里而不是含糊过去。补测的方式很简单：下次有真实流式输出时，注入一次站点异常即可。

#### 七、测试项的自我纠正

第一版性能断言写得太弱：我用两个变异（搜索不缓存、折叠时恢复预建）去试，**两次都没让测试变红**。原因是变异没有真正改变被断言的东西（比如把 `void 0` 塞进字符串数组，行为不变）。

重新设计后：

- 变异「去掉 `station.hay` 缓存」→ 红（`P1 searching must cache the haystack`）
- 变异「语义不变、只是把 hay 改回折叠时急建」→ 红（`265 ms > 250 ms` 预算）
- 变异「站点卡改在边界外预建」→ 红（`P2`）

**教训**：变异测试本身也要验证——"变异了但没红"有两种可能，一是断言弱，二是变异根本没生效。这次两种都出现了。

### 12.30 浅色主题、动效偏好、键盘与读屏（2026-11-14）

上一轮列出的后三项。这节里有一条必须点名：**浅色方案是推导出来的，不是"看着还行"。**

#### 一、浅色主题：先算，再改

把现有 20 个颜色全部代入 WCAG 公式，对着宿主两种背景算对比度：

| 颜色 | 用途 | 深色 `#0e1116` | 浅灰 `#f6f8fa` |
|---|---|---|---|
| `#3aa76d` | 工具成功 | 6.24 ✅ | **2.85 ❌** |
| `#ff5c5c` | 错误 | 6.25 ✅ | **2.84 ❌** |
| `#e0c341` | 警告 chip | 10.85 ✅ | **1.64 ❌** |
| `#19b7c8` | 强调 | 7.79 ✅ | **2.28 ❌** |
| `#ffa34d` | 警告 | 9.54 ✅ | **1.86 ❌** |
| `#5c6773` | 次要文字 | **3.00 ❌** | 5.42 ✅ |

结论很清楚：**这套颜色是为深色背景挑的高饱和色，放到白色上全部不及格**（1.6–3.3:1，AA 要 4.5）。而 `#5c6773` 反过来，是浅色专用。

顺带查了宿主能不能借力：它的 `--dsw-static-green-400` 这类令牌**在两种主题下是同一个色值**（`#4ed17e` 等），也就是说宿主故意没给状态色做主题区分。所以不能靠继承宿主解决，必须自备浅色一套。

做法：把 103 处硬编码 hex 收敛成 8 个语义变量（`--dstv-ok/info/err/warn/partial/accent/unknown/muted`），默认给深色值，`body:not([data-ds-dark-theme]) .dstv_root` 覆盖为浅色值。宿主正是用 `data-ds-dark-theme` 标记深色，所以这个选择器和宿主的主题切换逻辑一致。

浅色取值实测对比度：

| 变量 | 浅色值 | 对白色 | 对浅灰 |
|---|---|---|---|
| `--dstv-ok` | `#1a7f45` | 5.04 ✅ | 4.74 ✅ |
| `--dstv-info` | `#1f5fd0` | 5.82 ✅ | 5.47 ✅ |
| `--dstv-err` | `#c42525` | 5.77 ✅ | 5.42 ✅ |
| `--dstv-warn` | `#8a5a00` | 5.93 ✅ | 5.57 ✅ |
| `--dstv-accent` | `#0d7c8a` | 4.92 ✅ | 4.62 ✅ |
| `--dstv-unknown` | `#6c3fd1` | 6.42 ✅ | 6.03 ✅ |
| `--dstv-muted` | `#5c6773` | 5.76 ✅ | 5.42 ✅ |

全部 ≥4.6:1。

#### 二、动效偏好

两处，缺一不可：

- CSS：`@media (prefers-reduced-motion: reduce)` 关掉 `dstv-pulse` 呼吸动画与所有 transition
- **JS**：`scrollTo({behavior:"smooth"})` 管不到 CSS，所以在 `centerStation` 里单独判断 `matchMedia`，命中时退回 `"auto"`

第二条容易被漏掉——CSS 写好了给人"已经处理过动效"的错觉，但播放/定位时的平滑滚动依然在动。

#### 三、键盘与读屏

时间轴本来就是「水平排列的条目列表」，所以直接按列表暴露，不再让读屏面对一堆无名的 div：

- 容器 `role="listbox"` + `aria-orientation="horizontal"`
- 每个站点 `role="option"` + `aria-selected` + `aria-label`
- **roving tabindex**：只有当前站点是 `tabIndex=0`，其余 `-1`。否则 66 个站点就是 66 次 Tab
- 站点聚焦后 `←/→` 移动选择（在根处理器里方向键是"上一步/下一步"，聚焦站点时改由站点接管并 `stopPropagation`，避免一次按键走两步）
- `Home`/`End` 跳到首尾，`Enter`/`Space` 选中
- `aria-label` 由 `stationAriaLabel()` 生成：位置（`7 / 66`）、身份（步骤/轮次/工具…）、`meta` 摘要、是否出错——即视觉布局靠形状、位置和颜色表达的那三件事

#### 四、验证

**测到的（测试内）：** A1 断言块，5 个变异全部变红：

| 变异 | 结果 |
|---|---|
| 浅色 `--dstv-ok` 改回深色值 | ✅ 红：`3.03:1 (need 4.5)` |
| 删掉 reduced-motion 的 CSS | ✅ 红 |
| 平滑滚动忽略偏好 | ✅ 红 |
| 去掉 `aria-selected` | ✅ 红 |
| 所有站点都 `tabIndex=0` | ✅ 红 |

另外 A1 里有一条**防回归**断言：除调色板声明外，代码里不允许再出现任何 hex——将来随手加一个 `#ff0000` 会立刻失败，而不是等到某天有人用浅色主题才发现。

**没测到的（必须点名）：**

- **浅色主题、ARIA 语义、键盘导航都没有真机截图或 DOM 断言**。本轮浏览器反复落在 `about:blank` / 工作区选择页，会话打不开（`ROWS=0`、`HAS_TAB=false`），只有一次成功打开了会话并确认两个页签都在、视图能渲染。
- 宿主侧的 `data-ds-dark-theme` 我确认了**存在**（`dsh-client-ui-theme` 里有 `body[data-ds-dark-theme]{…}`），但**没有在真实浅色界面里看过**效果。

所以这三项目前是「构造正确 + 静态断言 + 对比度数学」三重支撑，缺一次真人视觉复核。补测成本很低：切一次浅色主题、用 Tab/方向键走一遍即可。

#### 补测结果（同日稍后，浏览器恢复后）

浏览器实例恢复后补测，**三项全部拿到真机证据**：

| 项 | 实测 |
|---|---|
| listbox 语义 | ✅ `role="listbox"` + `aria-orientation="horizontal"` |
| option 语义 | ✅ 83 站点 = 83 个 `role="option"` |
| roving tabindex | ✅ 可 Tab 站点恒为 **1** 个 |
| 方向键 | ✅ 聚焦第 0 站按 `→` → 焦点移到第 1 站 |
| aria-label | ✅ `"1 / 83，用户"`（位置 + 身份） |
| 浅色变量生效 | ✅ 读计算值 `--dstv-ok:#1a7f45`、`--dstv-err:#c42525`、`--dstv-warn:#8a5a00`、`--dstv-muted:#5c6773`、`--dstv-accent:#0d7c8a`，与设计表逐项一致 |

**补测顺带发现一个真问题**：`aria-selected` 实测恒为 0 个。我原来的逻辑是「未选中时显式写 `false`」，但概览态（`revealed === null`）本来就展示全部站点、**没有任何"选中"**。给每一项都播报 `aria-selected="false"`，等于告诉读屏用户"这是一个有选中项的列表，只是都没有选中"，是误导。已改成概览态**不输出**该属性，只有真正选中后才出现，并加断言钉住（变异回旧写法 → 红）。

**教训**：这条只有真机才看得见——静态断言当时只检查了"存在 aria-selected"，而它确实存在，只是取值全错。

#### 补记：色板里还留了 55 处 `rgba()` 底色

文字色全部走 `var(--dstv-*)`，但半透明**底色**（如 `rgba(58,167,109,.14)` 的工具成功底色）没有变量化——它们是按旧色相取的淡色。

浅色主题下结果是：文字是深绿、底色是淡绿，同色系，读起来仍成立，不会出现对比度问题。但严格说浅色下底色并没有跟着新色相走，属于**已知的观感瑕疵，不是缺陷**。真要做得更干净，需要把 55 处 rgb 三元组也变量化一遍；本轮没做，因为收益只在"颜色更精确"这一层。

### 12.31 三项收尾：透明色变量化、窄屏实测、锚点分页提前停（2026-11-15）

上一轮被打断的三项。其中两项拿到了结论，一项**被实测否掉并回滚**。

#### 一、55 处 `rgba()` 底色改为 `color-mix`

文字色此前已变量化，但半透明**底色**还是按旧色相写死的（`rgba(58,167,109,.14)` 等）。变成：

```css
color-mix(in srgb, var(--dstv-ok) 14%, transparent)
```

用 `color-mix` 而不是新增 55 个变量：它保留原来的透明度档位，同时自动跟随当前调色板。只留一处 `rgba(0,0,0,.12)`（纯黑阴影压暗，与主题无关）。

新增断言：**除纯黑外不允许出现 rgb 三元组**。变异（恢复一处 `rgba(255,92,92,.14)`）→ 红。

实测 55 处全部替换，剩 1 处纯黑。

#### 二、窄屏：实测后**回滚了自己加的东西**

先测现状（1872 / 1100 / 900 / 700 / 600 / 480 px）：

| 宽度 | 根宽 | 头部高 | 溢出 | 页面横向滚动 |
|---|---|---|---|---|
| 1872 | 1585 | 28 | 否 | 否 |
| 900 | 837 | 54 | 否 | 否 |
| 700 | 693 | 53 | 否 | 否 |
| 600 | 593 | 75 | 否 | 否 |
| 480 | 473 | 79 | 否 | 否 |

**结论：布局本来就不坏**——不溢出、不横向滚动、头部自己换行、卡片与详情面板都跟着缩。

我据此加了一条 `max-width:720px` 的"头部压缩"规则（缩小标题、截断模型名、去 KPI 内边距、隐藏提示行）。**实测反而更差**：

- 700px：65 → 实测有负载波动
- 600px：75 → **87**
- 480px：79 → **91**

原因查明了：在 480px 下头部有 8 个子元素、**已经排成 6 行**（标题/图例/走带/按钮/锚点/搜索）。我加的 `flex-wrap:wrap` 给 `.dstv_transport` 让它自己再折一层，等于**多要一行**；而隐藏提示行与图例省下的空间不足以抵消。

于是我把它**整体回滚**了。理由很直接：一个改动自称"窄屏更紧凑"，实测却让头部从 79px 涨到 91px，那么无论初衷多合理，它都是错的。

**这一项最终没有产物**——因为测量表明本来就没有需要修的问题。这条记在这里，是为了避免下次有人"看到窄屏觉得窄"又去加同一类规则。

#### 三、锚点分页：找到一个真 bug

问题是实的。`anchorLoadTarget` 对 `p`/`t` 形式的锚点**恒定返回 0**：

```js
if (parsed.form === "p" || parsed.form === "t") return 0;
```

而分页循环里的提前停止条件是 `if (target !== 0) { …floor 检查… }`。于是：

- `e` 型锚点（带 seq）能提前停
- `p` / `t` 型锚点**永远进不了这个判断**，只能一路翻到 `ANCHOR_MAX_PAGES = 40`

这正是此前观察到的「66 → 454 → 734 → 1197 → 1265 → 1330 → 1389 站点」反常增长——当时以为是一次假的实例抖动，实际是**真问题**，只是那次之后一直没复现。

修法：turn 与 seq 一样是单调的，所以"窗口是否已经覆盖目标"可以只靠 turn 判断。新增 `anchorTurnFloor()`（当前窗口里最旧的 turn）与 `anchorCoveredByWindow()`（`e` 按 seq、`p`/`t` 按 turn 统一判断），循环改为只要窗口覆盖就停。

未知情况**保守处理**：拿不到 turn 就当作"未覆盖，继续翻"，不猜。

测试 9 条断言，3 个变异：

| 变异 | 结果 |
|---|---|
| `p`/`t` 重新视为无界 | 红（`turn anchors must enter the coverage check`） |
| 循环不再调用判断（helper 孤立） | 红 |
| floor 取最新而非最旧 turn | 红 |

**第一次变异没红**——我最初只断言"循环里调用了 `anchorCoveredByWindow`"，而变异改的是**调用条件**不是调用本身。补上对条件的断言后才红。这已经是第二次栽在"变异了但没红"上（§12.29 记过一次）。

#### 四、没拿到的证据

- 锚点分页的真机验证：浏览器又回到打不开会话的状态（`ROWS=0`），**这一项只有单测与构造正确性，没有真机重放**。
- 窄屏那组测量，数据是在回滚前抓的；回滚后没有重新测一遍基线（回滚是字面删除，回归风险极低，但没有实测确认）。

#### 五、流程上的收获

`docs/PROVENANCE.md` 的过期守卫**当场拦了我一次**：改完 `anchorLoadTarget` 后跑测试，`V1` 直接报 `PROVENANCE.md is stale`。这说明这个守卫不是摆设——它会在每次真实改动时要求刷新清单。

### 12.32 两个无障碍缺口：焦点不可见、输入框无名称（2026-11-15）

上一轮做 roving tabindex 时留下两个洞，都是我引入的：

**(1) 键盘聚焦站点后看不到焦点在哪。** 全文件只有 `.dstv_search:focus-within` 一条（输入框容器），站点卡**没有任何 focus 样式**。roving tabindex 让 Tab 能落进列表，但落进去之后用户不知道落在哪一格——这比不能 Tab 更糟，因为焦点是"看不见的"。

补 `.dstv_station:focus-visible{outline:2px solid var(--dstv-info);outline-offset:2px}`，并用 `:focus:not(:focus-visible)` 保证鼠标点击不出现焦点环。

**(2) 搜索框与锚点输入框没有无障碍名称。** 两者都只有 `placeholder`。placeholder **不是**可访问名称：读屏可能跳过，而且一旦有内容就消失。补 `aria-label`，文案进 i18n（中英各一条）。

测试：3 条新断言 + 2 个变异（去掉焦点环 → 红；删掉一个 `aria-label` → 红）。

### 12.33 尺寸估计与轮询：两个自己挖的坑（2026-11-15）

继续自查，又找到两处是我自己引入的问题。

#### 一、`contain-intrinsic-size` 的估计值比实测小 44%

§12.29 给站点卡加了 `content-visibility:auto` 时，我写的回退尺寸是 `264px 120px`——**120px 是拍的，不是量的**。实测卡片高度是 214px（另一宽度下 66–140px，随内容变）。

后果：`content-visibility:auto` 对**不在视口内**的元素按 intrinsic size 布局。估计值偏小 94px，意味着每一张卡滚进视口时，滚动区总长度都要改一次——**横向滚动条会在滚动过程中跳动**。这正是这个属性最典型的坑，而我把坑自己埋上了。

改法不是"把 120 改成 214"，因为卡片高度本来就随内容变化，任何固定值都会错。用 `auto` 关键字：

```css
contain-intrinsic-size: 264px 214px;                 /* 回退：老浏览器 */
contain-intrinsic-size: auto 264px 214px;            /* 记住真实尺寸 */
```

两行是有意的**渐进增强**：先给纯长度（凡支持 containment 的都认），再用 `auto` 覆盖（浏览器会记住每张卡上次渲染出的真实尺寸）。这样无论卡片多高都不再跳动。

在页面里实测过语法（决定性，不靠猜）：

| 写法 | 是否被接受 | 计算值 |
|---|---|---|
| `auto 264px 214px` | ✅ | `auto 264px 214px` |
| `auto 264px auto 214px` | ✅ | 同上 |
| `264px 214px` | ✅ | `264px 214px` |
| `auto none` | ✅ | `auto none` |

#### 二、隐藏标签页里还在每 1.5 秒轮询

输入框遮挡测量（§12.24 加的）用 `setInterval(measure, 1500)` 常驻。标签页切到后台后它照样跑——虽然只在挂载期间，但用户在别的标签页工作时，这个 `getBoundingClientRect()` 每 1.5 秒触发一次布局读取，纯浪费。

改为隐藏时跳过，并在 `visibilitychange` 回到可见时立刻补测一次（否则切回来可能有 1.5 秒的错位）。

#### 三、一个没能复现的观察（记录，不解释成结论）

诊断过程中有一次测量显示：`.dstv_station` 的 `content-visibility` 计算值是 `visible`、`width` 是 `1467px`、`.dstv_root` 的 `display` 是 `block`——即**我们整张样式表似乎没生效**；同时那个 `<style>` 标签只有 582 字符、4 条规则（全量是 23,583 字符、212 条）。

但同一环境下重新取一次，服务端下发的 bundle 明确包含当前代码（`width:264px`、`contain-intrinsic-size`、`color-mix`、`role: "option"` 全部命中），注入的样式标签开头就是我们的调色板规则。

**结论：那次测量大概率是页面重建过程中的瞬时状态（或命中了另一个实例的标签），我没能复现。** 记在这里而不是当作"已修"或"没问题"——如果以后真出现"样式整张不生效"，这是第一条线索。

#### 四、守卫

新增 R2 断言：intrinsic size 必须带 `auto` 且回退宽度为 264px、回退高度不得低于 200px、隐藏时不得轮询。两个变异（改回 `264px 120px` → 红；去掉可见性判断 → 红）均验证。

顺带冷检查了两项**没有发现问题**的：`client.js` 里 0 处 `console.*` / `debugger`；149 个 i18n 键**无死键**；46 个函数**无未使用**（每处至少被引用一次）。

### 12.34 两个数字显示的边界缺陷（2026-11-15）

这次不是性能也不是无障碍，是把格式化函数用**边界值**喂了一遍找出来的。两个都是真错，且都在真实数据里出现过。

#### 一、`fmtTokens` 缺 10 亿档：真实会话会显示 `16300.0M`

真实数据：本机一个 4 轮会话的入站 token 累计 **16,300,000,000**（16.3e9）。而原实现只有三档：

```js
if (n < 1e3) … / if (n < 1e6) … / return `${(n/1e6).toFixed(1)}M`;
```

于是渲染成 **`16300.0M`**——四个有效数字的尾数，横在 KPI 条里既不像样又比其它数字宽一倍。

补 10 亿档 → `16.3B`。顺带修一个相邻的边界：`999,999,999` 四舍五入后是 `1000.0M`，同样是四位数尾数。改为**先按目标精度四舍五入、再选单位**，于是 `999,949,999 → 999.9M`、`999,950,000 → 1.0B`。

#### 二、`fmtDur` 先选单位再四舍五入：`59,960 ms → "60.0 s"`

原实现：

```js
const s = ms / 1000;
if (s < 60) return `${s.toFixed(1)} s`;   // 59.96 → "60.0 s"
```

`59,960 ms` 显示为 **`60.0 s`**——数值是"一分钟"，标签是"秒"，读者要么以为差一秒，要么以为单位错了。同理 `3,599,999 ms` 显示 `60 min` 而不是 `1.0 h`。

改法一致：**先按精度四舍五入、再判断该用哪个单位**。现在 `59,900 → 59.9 s`、`59,960 → 1.0 min`、`3,599,999 → 1.0 h`。

#### 三、这两条为什么值得单独记

数值格式化最容易"看起来对"：`16300.0M` 不算崩溃、`60.0 s` 也不算崩溃，它们只是**每一次都出现在用户眼前**。而这类错误不会触发任何异常、不会被日志抓到，只能靠边界值测试兜住。

之前的测试只覆盖了 `850 / 1500 / 60000 / 300000 / 3600000 / 7200000` 这些**整齐的、恰好落在单位中段的值**——恰好绕开了所有进位边界。这正是"顺手挑几个看着办"的测试的典型盲区。

现在断言里包含 `59,900 / 59,960 / 3,599,999`、`999,949,999 / 999,950,000 / 1e10` 六个边界值，两个变异（去掉 B 档 → 红；回到先选单位再舍入 → 红）均验证。

#### 四、顺带确认

`fmtDur` / `fmtTokens` / `fmtMs` 对 `null` / `undefined` / `NaN` / `Infinity` / 负数都返回 `—`（不是 `0`、不是 `NaN`），符合 §8 第 9 条（窗口边界）「没记录不能显示成 0」的既定原则，无需改动。

### 12.35 严重回归：少了一个 `+`，整个样式表被静默丢弃（2026-11-15）

用户截图给出了决定性证据：轨迹视图渲染成**纯文本堆叠**（无卡片、无横向轴、无颜色），页面顶部只剩一行 `轨迹视图用户步骤工具上下文压缩出错`。

#### 一、根因：一个字符

CSS 是用字符串拼接出来的：

```js
const css = "" + …

  + "@media (prefers-reduced-motion: reduce){…}}"   // ← 这一行结尾漏了 +
  ".dstv_root{box-sizing:border-box;…}" +           // ← 从这里开始成了新语句
```

JavaScript 的 ASI 会在这里**合法地**补上分号：`const css` 到媒体查询那行为止，后面 210 条规则变成一条**被丢弃的表达式语句**。于是运行时 `css` 只有前 4 条规则（调色板 2 条 + `color-scheme` + 媒体查询）= **582 字符**。

这正是 §12.33 里我记成"没能复现的瞬时状态"的那次测量：`style` 标签 582 字符 / 4 条规则、`content-visibility: visible`、`width: 1467px`、`display: block`。**它不是瞬时状态，是真实且稳定的破坏**。我当时看到服务端下发的 bundle 含当前代码就判断为瞬时，判断错了——bundle 里确实有那段代码，只是它在运行时被 ASI 切断了。

引入时间：**0.9.0**（做 reduced-motion 时加了媒体查询那行）。也就是说 `0.9.0` – `0.9.5` 全部发的是"无样式"版本。

#### 二、为什么测试没拦住

- 冒烟测试只抽取 `//#region pure helpers` 那一段做沙箱测试，**CSS 完全不在测试范围内**
- 我自查 CSS 时写的拼接脚本用 `^\s*\+?\s*"..."` 匹配每一行并**无条件连接**，恰好把缺失的 `+` 抹平了，于是括号平衡、规则数全部显示正常
- `node --check` 通过（因为那确实是合法 JS）

**教训：凡是把多个字符串拼起来的东西，断言必须看"运行时的值"，不能看"源码里文本是否都存在"。**

#### 三、修复与守卫

补回 `+` 后运行时实测：**25,762 字符 / 210 条规则**（此前 582 / 4）。

新增 S1 断言：直接从源码取出 `const css = …` 那条语句，**求值**得到字符串，然后检查长度 ≥20000、规则数 ≥180、首/中/尾三个标记（`.dstv_root{--dstv-ok:`、`.dstv_station{content-visibility:auto`、`.dstv_modelChip{`）都存在、括号平衡。

变异验证：

| 变异 | 结果 |
|---|---|
| 重新去掉那个 `+` | ✅ 红：`S1 stylesheet looks truncated: 582 chars` |
| 删掉一条中部规则 | 不红 —— **这是有意的**，S1 只负责"截断"，单条规则缺失由 A1 的焦点环断言负责（已验证变红） |

#### 四、真机验证（修复后）

| 项 | 修复前 | 修复后 |
|---|---|---|
| `style` 标签 | 582 字符 / 4 条 | **25,762 字符 / 210 条** |
| 站点卡宽度 | 1467px（撑满） | **264px** |
| `content-visibility` | `visible` | **`auto`** |
| `contain-intrinsic-size` | `none` | **`auto 264px auto 214px`** |
| 容器 `display` | `block` | **`flex`** |
| 滚动宽（52 站） | 1467 | **13936** ≈ 52×264 |
| 方向键 0→1 后焦点环 | 无 | **`solid 2px rgb(31,95,208)`** = 我们的浅色 `--dstv-info` |
| `aria-selected="true"` 数量 | 0 | **1** |

#### 五、必须撤回的三条旧结论

1. **§12.31 的窄屏测量全部无效。** 那组数据（头部 28/54/53/75/79px、"不溢出"）是在无样式状态下量的——28px 的头部就是没样式的证明。所以"窄屏布局本来就不坏"这个结论**不成立**，窄屏问题是**重新打开的**。
2. **§12.32 的焦点环当时不可能生效。** 规则确实在源码里，但整张表没应用。现在有真机证据（`rgb(31,95,208)`）。
3. **§12.33 的 containment 当时也没生效。** `content-visibility` 实测 `visible`，我把它归因为"瞬时状态"是错的。
4. §12.30 的浅色主题验证**仍然有效**——调色板属于被保留的那 4 条规则，实测计算值也确实是我们定义的浅色值。

### 12.36 窄屏：样式恢复后重新测量，并修掉 CSS 级联顺序（2026-11-16）

§12.35 修好样式表之后，§12.31 那份"窄屏没问题"的测量彻底作废（那是在无样式状态下量的）。这次在**样式确认生效**的前提下重测。

#### 一、真实数据（修复前）

先验证样式确实生效（`style` 25,762 字符、站点卡 `264px`、`content-visibility: auto`），再量：

| 宽度 | 头部高 | 行数 |
|---|---|---|
| 1872 | 45px | 5 |
| 1100 | 77px | 6 |
| 900 | 109px | 6 |
| 700 | 109px | 6 |
| 600 | 102px | 5 |
| 480 | **134px** | **7** |

与无样式时的 28/54/53/75/79 完全不是一个量级——之前的结论方向是对的、数值是错的。480px 下头部吃掉 900px 视口的 15%。

头部 8 个子元素在 480px 的分布：标题 56×19、图例 235×15、走带 250×28、三个按钮、锚点输入 234×26、搜索框 194×26，另有 43px 的提示行。

#### 二、先犯的错：同一个坑再踩一次

写窄屏规则时，我**又一次**漏了字符串拼接的分隔符。这次 S1 守卫当场拦住：

```
Error: S1 stylesheet looks truncated: 757 chars
```

补了 `+` 之后变体更隐蔽：`NaN` 真的出现在样式表里——`"…" + "@media (max-width: 720px){…}" + ".dstv_legend…"` 里少了一个 `+`，于是前面那条字符串被**一元加号**转成数字，`"…" + NaN` 得到字面量 `NaN` 拼进 CSS：

```
important;scroll-behavior:auto!important}}NaN.dstv_title{...}
```

S1 的括号平衡断言抓到了它（`最低深度: -1`）。

**所以干脆换掉这种脆弱写法**：`const css = "" + … + …` 改成**数组字面量 + join**：

```js
const css = [
  "…",
  "…",
].join("");
```

数组里漏逗号是**语法错误**（构建/加载即失败，响亮），不会再出现"静默截断"或"NaN 混入"。变异（删掉一个逗号）→ `SyntaxError: Unexpected string`。

#### 三、真正的性能问题：级联顺序

窄屏块最初放在样式表**开头**。同优先级下**后写的规则获胜**，所以它被后面的 `.dstv_head{padding:8px 12px}`、`.dstv_legend{display:inline-flex}` 全部覆盖。真机现象很明确：

- 700px：`hintShown:false`（生效了）但 `legendShown:true`（被覆盖）
- 480px 头部仍 134px

把整块移到数组**末尾**后：

| 宽度 | 修复前 | 修复后 |
|---|---|---|
| 900 | 109 | 109（断点外，不变） |
| 700 | 109 | **71** |
| 600 | 102 | **71** |
| 480 | 134 | **101** |

900px 不变是对的——断点是 720px。1872 / 1100 也保持不变（图例与提示行照常显示）。

#### 四、守卫

S1 新增两条：① CSS 必须是 `[].join("")` 形式，禁止 `+` 链；② 窄屏媒体块的位置必须在 `.dstv_head{position:sticky`、`.dstv_legend{display:inline-flex`、`.dstv_searchInput{width:150px` 之后。变异（把块移回开头）→ 红：`the narrow-viewport block must come after .dstv_head… or the cascade swallows it`。

**教训补一条**：CSS 的"存在性"和"生效性"是两件事。断言了规则在样式表里，只能证明它被写进去了；它是否真的赢下级联，必须断言**顺序**，或者实测计算样式。

### 12.37 输入框缺 id/name：aria-label 解决不了浏览器的表单检查（2026-11-16）

用户截图里的 DevTools 提示：

> A form field element should have an id or name attribute — This might stop the browser from correctly autofilling the form.（3 项资源）

提示是真的。§12.32 我给两个输入框加了 `aria-label`，解决了**读屏名称**，但没解决**浏览器表单检查**：后者看的是 `id` / `name`，与 `aria-label` 是两套东西。

修复（两个框都补）：

| 框 | id | name | type | autocomplete |
|---|---|---|---|---|
| 锚点 | `dstv-anchor-input` | `dstv-anchor` | `text` | `off` |
| 搜索 | `dstv-search-input` | `dstv-search` | `search` | `off` |

`type="search"` 让搜索框拿到浏览器原生语义（清除按钮、`Esc` 行为）；`autoComplete="off"` 是因为这两个框不是用户身份/地址之类的自动填充目标，显式声明比让浏览器猜好。

#### 真机核对（React 里 id/name 容易被吞）

| 项 | 实测 |
|---|---|
| 插件内输入元素数 | **2** |
| 锚点框 | `id=dstv-anchor-input`、`name=dstv-anchor`、`type=text`、`aria-label` 在、`autocomplete=off` |
| 搜索框 | `id=dstv-search-input`、`name=dstv-search`、`type=search`、`aria-label` 在、`autocomplete=off` |
| 页面剩余无名输入元素 | 2 个，均 `insidePlugin: false` —— 宿主的侧栏「搜索会话名称」与一个 `type=file` 上传控件，不属于本插件 |

#### 顺带核查

插件里另一处 `textarea` 是剪贴板 fallback（`document.createElement` 临时元素，用完立刻 `removeChild`），不会留下无名表单元素。

#### 守卫

A1 新增：两个框必须分别带指定 `id` 与 `name`，且必须显式 `autoComplete="off"`。变异（删掉搜索框 `id`）→ 红：`A1 input dstv-search-input needs an id`。

**教训**：无障碍是两套评分体系——`aria-label` 管读屏名称，`id`/`name` 管浏览器表单语义与自动填充。只做前者，审计工具依然会报。

### 12.38 两处疑点的最终结论：一个不是问题，一个是宿主的（2026-11-16）

#### 一、`blocksText` 用 `type` 而不是 `kind`——**不是 bug**

我之前把它列为待查疑点，理由是本项目内部的 assistant 块用 `kind`（`kind:"text"`），而 `blocksText` 只认 `b.type`。查宿主源码后确认这是**两种不同来源的两种形状**：

- **assistant 的 blocks**（流式缓冲）：`{kind:"text", text}` —— 宿主 `toAssistantBlock` 里 ``case`text`: return {kind:`text`, text: block.text}``
- **`tool-result.content`**：宿主构造 tool-result 节点时写的是 `content: message.content`，即 **LLM 消息格式**，块是 `{type:"text", text}`

所以 `blocksText` 认 `type` 是对的——它正好对应它被调用时拿到的那份数据（`tool-result.content`）。实测：`blocksText([{type:"text",text:"abc"}])` → `"abc"`；`[{type:"image"}]` → `"[图片]"`；`[{type:"reasoning",text:"think"}]` → `"think"`。

**结论：之前的"疑点"是我没核对调用方数据形状就下的判断，属于误报。** 不做改动。

#### 二、`aria-selected`/悬浮等都没问题；剩余 DevTools 提示来自宿主

用户持续看到 “A form field element should have an id or name attribute”，修复后从 **3 项降到 1 项**。真机枚举全页 4 个表单元素：

| 元素 | 归属 | id/name | 可见 | 是否被报 |
|---|---|---|---|---|
| `bhn1Oq_searchInput`（侧栏「搜索会话名称」） | 宿主 | 无 | 是 | **是（剩余这 1 项）** |
| `dstv-anchor-input` | 本插件 | 有 | 是 | 否 |
| `dstv-search-input` | 本插件 | 有 | 是 | 否 |
| `input[type=file]` | 宿主 | 无 | 否 | 否（隐藏不审计） |

**结论：剩余 1 项在宿主代码里，本插件无法也不应修改。** 我们从 3 项降到 1 项，已经把自己那部分清零。

#### 三、真机截图复核（0.9.8）

用户提供的界面截图显示：卡片布局、横向时间轴、minimap 色块、站点详情面板、KPI 条（4 轮次 / 56 步骤 / 52 工具 / 0 错误 / 9.6 min / 21.1M tokens / 45k 输出）全部正常渲染，样式与 §12.35 修复预期一致。

### 12.39 Markdown 导出：内容自带的代码围栏会截断整份导出（2026-11-16）

#### 一、问题

导出用固定的三反引号包裹内容：

```js
L.push("```"); L.push(resultText); L.push("```");
```

而工具结果**经常本身就是代码**——读一个 README、看一个 diff、`cat` 一段配置文件。实测（模型读 README 的场景）：

````
**detail.result**

```
# 标题
```bash      ← 这一行把外层围栏提前闭合
npm i
```           ← 这一行又开了一个新围栏
完            ← 落在围栏外
```
````

结果是：导出文件里 `# 标题` 之后的每个标题都会变成代码块内容或被吞掉，**整份笔记从中间开始错乱**。这不是"显示不好看"，是导出的文件本身坏了。

#### 二、修法：围栏长度按内容决定

CommonMark 规则：围栏只在遇到**不短于开栏长度**的反引号串时闭合。所以只要开栏比内容里最长的反引号串至少长一个，就永远不会被误闭合。

新增纯函数：

```js
function fencedBlock(content, lang) {
  const text = String(content ?? "");
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) if (run.length > longest) longest = run.length;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [fence + (lang ?? ""), text, fence];
}
```

普通内容仍是 ```（不变），含 ``` 的内容自动升为 ````，含 ```` 的升为 `````。**全部 15 处围栏拼接都改走它**（思考块、参数、结果、消息、payload、命令输出、提示词 diff、系统提示附录）。

修复后同一场景：

````
**detail.result**

````
# 标题
```bash
npm i
```
完
````
````

内层三反引号保持为**字面文本**，导出结构完整。

#### 三、验证

| 断言 | 内容 |
|---|---|
| 普通内容 | `fencedBlock("plain","")` → 开栏 ``` |
| info string | `"```json\nplain\n```"` |
| 含三反引号 | 升为 ```` |
| 含四反引号 | 升为 ````` |
| null 内容 | 变成空块，不抛错 |
| 端到端 | 工具结果是 README 的会话，导出里内层 ```bash 必须落在 4 反引号围栏**内部** |

两个变异（固定三反引号 / 不扫描内容）均变红：`a 3-backtick run inside must promote the fence to 4`。

### 12.40 用户报的三件事：加载态误报、控制台报错、步骤卡换行（2026-11-16）

用户附了两张截图，指出三个问题。逐条核查结果：**两条是真问题，一条不是我们的**。

#### 一、冷启动把"正在加载"说成"暂无数据"（真问题）

截图一：刚点进轨迹视图时显示 `◉ 暂无轨迹数据 / 发送消息后，这里会以横向时间轴展示…`，而会话里明明有 90+ 步。

根因：视图只判断 `N === 0`（站点数为 0）就落到"空态"分支，把**未就绪**和**确实为空**混为一谈。冷启动时会话日志还在读，快照是空的，于是渲染出一句对用户而言**是假话**的文案。

宿主其实给了准确信号。`dsh-api-session-controller` 的会话快照带 `openState: "loading" | "open" | "error"`，宿主自己的视图就在用：

```js
useSession(snapshot => snapshot.openState === `loading`)
```

修复：读取该信号，在空态之前插一个加载分支——**骨架卡 + 旋转指示 + `role="status"` / `aria-live="polite"` / `aria-busy="true"`**，而不是猜测数字或用散文。三点考虑：

1. 用骨架而不是文字，是因为此刻**卡片数未知**，写任何数字都是编的
2. 骨架尺寸与真卡片同一量级，数据到达时布局不跳
3. 动画走 `animation`，被已有的 `prefers-reduced-motion` 全局规则自动关掉，不需要额外分支

真机验证（打开会话 → 切到轨迹视图 → 刷新页面）：

```
t=2719ms  root=true skeleton=3 spinner=1 loadingText="正在读取会话轨迹…" busy=true cards=0
t=3006ms  root=true skeleton=0 cards=69
SAW_SKELETON=true  SAW_EMPTY_WHILE_LOADING=false
```

骨架在 287ms 后被 69 张真卡片替换，整个过程没有出现"暂无轨迹数据"。

#### 二、"步骤 51" 卡片标题折成两行（真问题）

截图二：「步骤 51」被拆成两行——"步骤"在第一行、"51" 在第二行。

根因：`s.label` 是 `dstv_name` 里的**裸文本节点**，与三枚 chip 挤在同一行。`dstv_chips` 用了 `flex-wrap:wrap`，卡片固定 264px 宽放不下，于是整行**换行**，标签被切成两段。

修复：

- `.dstv_chips` 改 `flex-wrap:nowrap` + `min-width:0;overflow:hidden`
- `.dstv_name` 改 `flex-wrap:nowrap;white-space:nowrap;overflow:hidden`
- 标签包一层 `.dstv_nameText{min-width:0;overflow:hidden;text-overflow:ellipsis}`（裸文本节点无法省略）
- `.dstv_chip` 加 `min-width:0;text-overflow:ellipsis`，并给每枚 chip 加 `title` 保留完整值

真机测量：61 张卡片的 `.dstv_name` 高度**统一 16px**（此前会出现 0/16/32 混合，即折行）。溢出改为省略号，完整内容在 `title` 里。

#### 三、控制台 "A form field element should have an id or name attribute"（不是我们的）

0.9.8 修完两个输入框后，报错从 **3 项降到 1 项**。真机枚举页面剩余的无名可见表单元素，只有一个：

```html
<input class="bhn1Oq_searchInput" type="text" placeholder="搜索会话名称" maxlength="500" tabindex="-1" value="">
```

`inPlugin: false` —— 这是宿主侧栏的会话搜索框，位于 `bhn1Oq_search` 容器内。本插件无法也不应修改宿主代码。另一个 `input[type=file]` 是隐藏的，DevTools 不审计。

**结论：插件侧已清零。**

#### 四、守卫

| 断言 | 内容 |
|---|---|
| L1-a | 必须读取 `openState === "loading"` |
| L1-b | 加载分支必须**排在**空态/不兼容分支之前（否则空态文案会赢） |
| L1-c | 必须有 `role="status"` 与 `aria-busy="true"` |
| L1-d | 必须有骨架卡 `.dstv_skeleton` / `.dstv_skeletonRow` |
| L1-e | 必须能被 reduced-motion 规则关掉动画 |
| L2-a | `.dstv_chips` 必须 `flex-wrap:nowrap` |
| L2-b | 必须有可省略的 `.dstv_nameText` |

变异：把加载分支改成 `if (false)` → 红（`L1 a loading branch must exist`）；把 chips 改回 `flex-wrap:wrap` → 红（`L2 card chips must stay on one line`）。

#### 五、插曲：这次改 CSS 我又漏了两次逗号

新增 7 条 CSS 时，我两次漏写数组成员后的逗号。第二次 S1 守卫直接报 `SyntaxError: Unexpected string`——**这正是把 `+` 串改成数组 join 想要的效果**：错得响亮，而不是像 0.9.0–0.9.5 那样静默截断、页面变纯文本。

### 12.41 卡片标题：我第一次修反了方向（2026-11-16）

§12.40 修「步骤 51 折成两行」时，我的做法是让 chips 单行不折、标签可省略。用户回了一句「没有什么变化」并附截图——第一张卡显示 `步骤 …`。

**用户判断是对的，我修反了。**

#### 一、错在哪

原缺陷是：标签被挤到换行——「步骤」在第一行、「51」在第二行。

我的修法让 chips 不许换行，于是挤不下的压力全部转移到标签上，标签被省略成 `步骤 …`。这比原缺陷**更糟**：

- 原缺陷：数字跑到第二行，**至少还能看见**
- 我的修复：数字**直接从视野里消失**了

而「步骤 51」里的 `51` 正是这张卡的**唯一身份信息**——截断它等于把卡片变成匿名。chips 全是可推导的次要信息（工具数、耗时、token），恰恰是最该让位的。

#### 二、正确做法：让 chips 整块让位

```css
.dstv_name      { display:flex; flex-wrap:wrap; row-gap:3px }  /* 容器可换行 */
.dstv_nameText  { flex:0 0 auto; white-space:nowrap }          /* 标签永不收缩 */
.dstv_chips     { margin-left:auto; flex-wrap:wrap }           /* chips 整块换到下一行 */
```

放得下时同一行；放不下时 chips 整体落到第二行，标签始终完整。这也符合信息层级：**主标识 > 附加指标**。

#### 三、真机验证

| 项 | 修复后 |
|---|---|
| 标签被截断（`scrollWidth > clientWidth`） | **0 条** |
| 标签文本 | `步骤 7` / `步骤 8` / `步骤 9` / `步骤 10` 均完整 |
| `.dstv_name` 行高 | 统一 16px（标签本身不折行） |

#### 四、守卫

L2 改判：

- `.dstv_nameText` 必须 `flex:0 0 auto;white-space:nowrap`（**不得**可省略）
- `.dstv_name` 必须 `flex-wrap:wrap`（让 chips 有地方去）

变异（把标签改回 `min-width:0;text-overflow:ellipsis`）→ 红：`L2 the step label must not shrink or ellipsize`。

#### 五、教训

这是本会话第二次「改完更像改坏了」。共同点：**我优化的是"布局不换行"这个形式指标，而没有先问"卡片上哪个信息不能丢"**。视觉缺陷的修复必须先定信息优先级，再决定谁让位——否则很容易把可见的问题换成一个更隐蔽的问题。

### 12.42 给宿主的无名表单字段补 id（2026-11-16）

用户要求「先修好右下角这个提示」。先把事实钉死，再决定能不能修。

#### 一、事实

递归扫含 shadow DOM 的整页表单元素，运行 0.9.11：

| 元素 | 归属 | id | name | 可见 |
|---|---|---|---|---|
| `input.bhn1Oq_searchInput`（侧栏「搜索会话名称」，`tabindex=-1`） | 宿主 | 无 | 无 | 是 |
| `input[type=file]` | 宿主 | 无 | 无 | 否（隐藏，不审计） |
| `#dstv-anchor-input` | 本插件 | 有 | 有 | 是 |
| `#dstv-search-input` | 本插件 | 有 | 有 | 是 |

**插件侧早已清零，剩下这一个确实在宿主代码里。** 但用户要的是「这个提示消失」——提示不会因为"不是我们的"就消失。

#### 二、能做且安全的做法

宿主代码改不了，但元素在**同一个 document** 里，插件可以给它补属性。

新增 `annotateNamelessFormFields()`，规则刻意保守：

1. **只碰既无 `id` 也无 `name` 的字段**——宿主自己设了 id 的永远不覆盖
2. **只设 `id`，绝不设 `name`**——`name` 会改变所在表单的提交内容；审计对两者任一满足即可
3. **跳过 `.dstv_root` 内的元素**——我们自己的框本来就有 id
4. **id 带命名空间且去重**（`dsh-field-<class>`，冲突时加 `-2`、`-3`），不会与宿主撞车

挂载后跑一次，并在 20 秒内每 500ms 补扫一次（宿主侧栏是懒渲染的，单次挂载可能早于它出现）；每次扫描是一次属性检查，字段齐了就立即返回。

#### 三、真机验证

| 项 | 0.9.11 | 0.9.12 |
|---|---|---|
| 全页无名表单元素 | 1 | **0** |
| 宿主搜索框 | `id=""` | **`id=dsh-field-bhn1Oq_searchInput`**，`name` 仍为 `null` |
| 我们的两个框 | id/name 齐全 | 不变 |

#### 四、守卫

F1 断言（用注入到 vm 沙箱的假 document 执行真函数）：

- 只标注 1 个字段（我们自己的被跳过，已有 id/name 的不动）
- 宿主字段得到 `dsh-field-bhn1Oq_searchInput`
- **绝不设置 `name`**
- 已有 id 必须保留
- 视图里必须真的调用它

变异：① 去掉 `el.id = candidate` → 红（`F1 host field got id`）；② 去掉 `.dstv_root` 跳过判断 → 红（`F1 exactly one field should be annotated, got 2`）。

#### 五、需要说明的一点

这是**替宿主修**。若将来宿主自己给这个输入框加了 id/name，我们的逻辑会因"已有属性"自动跳过，不会冲突；若宿主重构了类名，id 的 slug 会跟着变，但语义不变。这条依赖写在这里，避免以后有人以为这是插件自己的字段。

### 12.43 补 id 的时机错了：审计在页面启动时就已记录（2026-11-16）

§12.42 加了 `annotateNamelessFormFields()` 并在**视图挂载**时调用。用户刷新后截图：加载骨架正常了，但控制台**仍然报那一条**。

#### 一、真机先排除了"没生效"

插件是符号链接指向本仓库，检查下发文件里 `annotateNamelessFormFields` 出现 **4 次**，说明运行时确实是新代码。所以不是没生效，是**生效得太晚**。

#### 二、根因：审计的时间点

DevTools 的 Issues 面板在**页面启动**时扫描表单元素，并把结果**留在面板里**。我们的视图要等用户切到「轨迹视图」才挂载——那时审计早就跑完、结论早已记下。补 id 补在一个已经结束的检查之后，自然看不见变化。

#### 三、修法：提前到 bundle 求值时

新增一个独立 region，在插件加载时就驱动补扫（函数仍在 helpers 区，方便单测直接调用）：

```js
if (typeof document !== "undefined") {
  const annotatePass = () => { try { annotateNamelessFormFields(); } catch { /* 不因为一个 id 搞坏宿主 */ } };
  let annotateTicks = 0;
  const annotateTick = () => {
    annotatePass();
    annotateTicks += 1;
    if (annotateTicks < 40) window.setTimeout(annotateTick, 250);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", annotateTick, { once: true });
  else annotateTick();
}
```

`DOMContentLoaded` 之前先挂监听（此时侧栏还没建出来），之后就每 250ms 补扫，共 40 次（10 秒）覆盖宿主懒渲染的窗口。

#### 四、真机验证：完全不进轨迹视图

这次特意**不点「轨迹视图」**，直接看侧栏字段有没有被补上——因为这正是审计发生的场景。

```
SAMPLES=[{"t":21781,"hostId":"dsh-field-bhn1Oq_searchInput","nameless":0,"total":2}]
NAMELESS_ZERO=true
```

页面加载后无待补字段，宿主搜索框已有 id。

#### 五、守卫（第一版写弱了）

第一版断言只检查"region 存在且位置在 helpers 之前"。变异 `if (typeof document !== "undefined")` → `if (false)` **没有变红**——因为 region 文本还在，断言查的是文本形状，不是可执行性。

改成检查真正会执行的语句，三个变异才全部变红：

| 变异 | 结果 |
|---|---|
| `if (typeof document …)` → `if (false)` | 红：`the load-time driver must not be disabled` |
| 去掉 `annotatePass()` 调用 | 红：`the driver must call annotatePass on every tick` |
| `else annotateTick()` → `else void 0` | 红：`the driver must run immediately when the DOM is ready` |

#### 六、教训（本会话第三次同类）

"断言了代码形状" ≠ "断言了代码会执行"。前两次分别是：`anchorLoadTarget` 只断言调用不断言条件、§12.42 区域存在但时机不对。**凡是"某段代码存在"的断言，都要问一句：如果把它变成死代码，这条断言还会绿吗？**

### 12.44 详情面板的助手正文：从"打印源码"到真正渲染 Markdown（2026-11-16）

用户指出：详情面板里的助手正文**没有样式**——`**0.9.13**`、`# 之前没修掉的原因`、三反引号全部按字面打印。

#### 一、根因

```css
.dstv_dText{font-size:12.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
```

`white-space:pre-wrap` + 直接把 `cell.text` 塞进 `div` 的 `children`——于是渲染的不是正文，是**源码**。

宿主对话区用自己的 `AssistantMarkdown`，但它需要 `loadImage`、`usePresentation`、`renderSlot`、`useDisclosure` 等十来个内部服务，插件拿不到，无法复用。所以只能自己实现。

#### 二、实现：解析与渲染分离

**解析层**（放在 pure helpers 区，可单测）：

- `mdInline(src)` → `[{t:"text"|"code"|"strong"|"link", …}]`
- `mdBlocks(src)` → `[{type:"h"|"p"|"code"|"ul"|"ol"|"quote"|"table"|"hr", …}]`
- `markdownToPlain(src)` → 去掉标记的纯文本，供卡片两行摘要用

刻意做成**浅层**：不处理嵌套强调、HTML 块、引用式链接。不认识的语法退化成字面文本——**这比猜错好**。

**渲染层**：`MarkdownText({text})` 用 `jsx`/`jsxs` 构建元素。

**安全性**：全程不出现 `innerHTML` / `dangerouslySetInnerHTML`，模型输出**不可能**变成标记；外链带 `rel="noreferrer noopener"`。这条有断言守着（且断言会先剥掉注释——第一版被我自己解释"no innerHTML"的注释误伤了）。

#### 三、差点交付一个空壳

第一次真机验证：`.dstv_md` 容器存在，但 `textContent` 长度是 **0**。

原因是我把节点数组传成了 `jsx` 的**第三个参数**：

```js
return jsx("div", { className: "dstv_md" }, nodes);   // ← nodes 被当成 key
```

`jsx(type, props, key)` —— 第三个位置是 key，不是 children。于是渲染出一个空 div。

**这个 bug 所有单元测试都是绿的**：解析器测试全过、样式断言全过、`MD1` 全部满足。只有真机量 `textContent.length` 才暴露。补了 MD2 断言（禁止把 nodes 传在 key 位置 + 必须走 `children`），变异验证变红。

#### 四、真机结果

| 指标 | 结果 |
|---|---|
| 详情面板正文长度 | 93 字符（非空） |
| 生成元素 | `p`×2、`code`×2、`strong`×1 |
| 字面 `**` 残留 | **0** |
| 字面 `#` 标题残留 | 无 |
| 字面三反引号残留 | 无 |

#### 五、顺带

卡片的两行摘要改用 `markdownToPlain()`，否则预览里会看到 `**粗体**`。卡片是"扫读"用的，标记符号在那里的信息价值为零。

#### 六、教训

**"单测绿"≠"渲染对"。** 纯函数的输出结构可以对，而把它交给视图的那一步（参数位置、props 名）仍然可能是错的。凡是"数据 → 组件"的接缝，必须有真机断言兜住；本项目里这条接缝已经连着坏了三次（§12.35 CSS 拼接、§12.43 死代码、本条）。

### 12.45 输入框该浮盖不该占位；详情面板的标签该是标题不是前缀（2026-11-16）

用户提出两个问题：① 步骤详情里"用户/助手"和正文挤在一起不好看；② 切到轨迹页，底下的发消息组件还在。

#### 一、输入框：我一直在治标

§12.26 起我一直做的是**给底部留白**（`paddingBottom: composerH`），让内容能滚出输入框的遮挡。这只解决了"看不见末尾"，没解决"输入框本来就不该占一行"。

查宿主 CSS 才发现关键机制：

```css
.wSkVaW_scrollBody:has([data-conversation-composer-overlay]) > .wSkVaW_composerSeat{
  right:var(--dsh-scrollbar-width); position:absolute; bottom:0; left:0 }
.wSkVaW_scrollBody:has([data-conversation-composer-overlay]) > ... > .wSkVaW_viewArea{
  flex:1 1 0; min-height:0; overflow:hidden }
```

宿主是**按 `data-conversation-composer-overlay` 这个属性**判断"当前视图要不要浮盖输入框"的。官方轨迹视图在自己的根 div 上就是 `"data-conversation-composer-overlay": ""`。我们的视图没设，输入框只好按普通布局占一行——于是它永远挂在我们下面。

修复：根元素加上这个属性。实测 `composerSeat` 的 `position` 从静态变成 **`absolute`**、`bottom:0`。留白逻辑保留（浮盖仍然会挡住最后几行）。

#### 二、详情面板：标签是标题，不是前缀

原结构是 `flex-direction:column` 里先放 `<span>` 标签、再放正文 `<div>`。问题在于 `.dstv_dText` 保留着 `white-space:pre-wrap`，且标签与正文之间没有视觉边界，读起来像一句话被拆开。

改法：

- 助手 / 用户正文都套 `.dstv_dSectionBody`：加边框、圆角、内边距、次级背景，形成"标题 + 内容"的卡片
- 标签 `.dstv_dLabel` 的 `margin-bottom` 清零，由卡片 `gap` 控制
- 用户正文同样走 `MarkdownText`（用户也经常贴代码块和列表）

真机测量（含正文的详情区块）：

| 项 | 结果 |
|---|---|
| 卡片 | `border-radius:9px`、`padding:8px 10px`、`border:1px` |
| 标签底 / 正文顶 | 603px / 608px —— **正文在标签下方 5px**，不再是同一行 |
| 区块内含 Markdown 渲染结果 | 1 |
| 正文长度 | 85 字符 |

#### 三、守卫

C1 断言：根元素必须有 overlay 属性（且必须**在根元素的 props 对象内**）、必须保留 composer 高度留白、详情正文必须有卡片样式且使用卡片布局。

三个变异全部变红：移除属性 / 把属性挪到别的元素 / 去掉卡片边框。

写守卫时踩了一个小坑：最初用"属性前 400 字符内找 `className`"定位，而解释这个属性的注释比 400 字符还长，导致断言误报。改成**从属性位置向前找最近的 `className`，并要求两者之间没有 `}`**（即同属一个对象字面量）——结构判断比距离猜测可靠。

### 12.46 那条"穿过卡片的线"是回放游标，但画成了分隔线（2026-11-16）

用户圈住截图里一条竖线问"这是什么情况"。

#### 一、它是什么

`.dstv_playhead` —— 回放到第几站的指示器，`revealed !== null` 时出现，位置贴在当前站点卡片之间。

#### 二、为什么看不懂

原样式：

```css
.dstv_playhead{top:40px;bottom:14px;width:2.5px;box-shadow:0 0 10px <高饱和发光>}
```

真机测量：**高 160px**，而站点条带容器只有 214px 高。也就是说它是**一根几乎贯穿整个条带的竖线**，其中还有 36px 露在卡片下方。

三个问题叠加：

1. **长度不表意**：从 40px 拉到底，看不出它"指向"哪张卡
2. **顶上那个三角形朝上**，指着空白，而不是指向卡片
3. **高饱和外发光**让它看起来像"把条带切开的分隔线"，而不是游标

用户的第一反应是"这条线是什么情况"——一个需要被询问的图形，等于没传达信息。

#### 三、改法：短游标 + 朝下箭头

```css
.dstv_playhead{top:34px;height:14px;width:2.5px;box-shadow:0 0 8px <柔和>}
.dstv_playhead i{bottom:-6px;border-top:6px solid <accent>}   /* 朝下，指向卡片 */
```

同一个信息，改成"落点标记"的语汇：短竖标 + 朝下三角明确指向当前卡片，露在卡片下方的无意义部分消失。另加 `aria-hidden="true"`——它是纯装饰，读屏不该念。

真机复核：高度 **160px → 14px**，箭头 10×6px 且朝下，`aria-hidden` 已设置。

#### 四、守卫

P3 断言：不得有 `bottom`（不许拉满）、必须是 `height:14px` 短标、不得用旧的高饱和发光、箭头必须 `border-top` 朝下且不得回到 `top:-7px`、必须 `aria-hidden`。

三个变异全部变红：恢复原高度 / 箭头改回朝上 / 去掉 aria-hidden。

#### 五、一点反思

这个元素是我自己加的（"回放位置指示"），但我只验证了它**存在且会移动**，从没验证过它**能否被读懂**。功能测试覆盖"行为"，覆盖不了"表达"。凡是新增的视觉元素，除了"实现了没有"，还得问"用户能不能说出它是什么"——这条应该写进 UI 改动的检查项。

### 12.47 游标指错一张卡：固定步长公式 vs 真实测量（2026-11-16）

用户报告：「我选择的是步骤 66，它指向的是步骤 65。」

#### 一、根因

位置是算出来的：

```js
left: `${26 + (R - 1) * STATION_W + STATION_W / 2}px`   // STATION_W = 264
```

这个公式假设：站点宽恰好 264px、首站偏移 26px、站点之间没有空隙。

三条都不成立：

- `.dstv_station` 有 `padding:0 2px`，卡片实际 **268px**
- 站点之间会插入 `.dstv_gapBand`（**空闲间隔**，宽度按时长变化）
- 首站偏移也不是常量

于是误差随序号线性累积——**选得越靠后偏得越多**，正好表现为"指向上一张卡"。

#### 二、改法：测量，不计算

同一个组件里，`centerStation()` 早就在用 `getBoundingClientRect()` 测真实位置；游标却还在用公式。现在统一成测量：

```js
const el = sc.querySelector(`[data-station-idx="${String(R - 1)}"]`);
setPlayheadLeft(el.offsetLeft + el.offsetWidth / 2);
```

用 `offsetLeft` 是因为它相对 `offsetParent`（即 `.dstv_hflow`），与绝对定位的游标同一坐标系，避免叠加滚动量的换算错误。

副作用按需重测：`[revealed, R, N]` 变化、以及 `resize`。未测量前不渲染游标（`playheadLeft === null`），避免闪一下错误位置。

#### 三、真机验证

连续选中第 3/7/12/20 站，量游标中心与目标卡中心的偏差：

| 选中站 | 游标中心 | 卡片中心 | 偏差 |
|---|---|---|---|
| 3 | 1062 | 1061 | **1px** |
| 7 | 1062 | 1061 | **1px** |
| 12 | 1062 | 1061 | **1px** |
| 20 | 1062 | 1061 | **1px** |

1px 来自 2.5px 宽标记的取整。以往公式在同样位置会偏出几十像素。

#### 四、守卫

P4 断言：禁止出现 `(R-1)*STATION_W` 公式、必须走 `setPlayheadLeft`、必须用 `offsetLeft + offsetWidth/2`、必须监听 resize、effect 依赖必须含 `revealed`。

三个变异全部变红：改回公式 / 去掉 resize 监听 / 依赖数组改空。

#### 五、教训

**同一个组件里，测量和计算并存是危险信号。** `centerStation` 早就用真实测量把卡片滚到视野中央，说明作者（我）当时就知道布局不是等宽的；可同一个视觉位置仍然用了公式。写新代码前先看邻居怎么拿到同一个事实。

### 12.48 一个 21.9 小时的"工具耗时"污染了汇总（2026-11-16）

#### 一、怎么发现的

核对 KPI 与卡片时，逐张累加各站的工具耗时要对得上。实测对不上：

| 来源 | 值 |
|---|---|
| KPI「工具总耗时」 | 7.4 min |
| 56 张卡逐个累加 | **78,731,276 ms ≈ 21.9 小时** |

两者差 177 倍。定位到**步骤 57**：卡片上一个工具显示 **78,834,620 ms**，而点开后详情里的实际耗时是 **3,298 ms**。

#### 二、根因

```js
const dur = res != null && Number.isFinite(res.callTime) && Number.isFinite(res.time)
  ? Math.max(0, res.time - res.callTime) : null;
```

`callTime` 是宿主在 **tool-call 侧**记的时间戳；同一会话被重新解析 / 重新加载（历史翻页、日志重读）时，这个字段可能缺失或属于**另一轮解析**。于是 `res.time - res.callTime` 跨过了重载间隔，得到的是"两次解析之间隔了多久"，不是"这个工具跑了多久"。

有意思的是 KPI 反而接近合理值——因为它是另一条累加路径，恰好没被同一个异常值主导。**两个数不一致本身就是线索**。

#### 三、改法：拒绝不可能的值，而不是拒绝整个 cell

```js
const rawDur = …;
const dur = rawDur !== null && rawDur <= TOOL_DUR_CEILING_MS ? rawDur : null;
```

`TOOL_DUR_CEILING_MS = 6 小时`。超过上限当作**未知**（`null`）而不是"巨大"：

- 卡片上的步骤 span 仍然显示（那是另一个字段），信息不丢
- 但错误数字**不进任何汇总**——错误的数字比没有数字更糟
- cell 本身保留，工具仍然列出来（不能因为耗时异常就把一次调用从时间线里删掉）

上限放在 helpers region 内，测试可直接引用同一个常量。

#### 四、验证

| 断言 | 内容 |
|---|---|
| 正常值 | `callTime=1000, time=4298` → `durationMs = 3298` 保留 |
| 异常值 | `time=78835620` → `durationMs = null` |
| cell 存活 | 异常值下 cell 数量仍为 1 |
| 零跨度 | 5000→5000 → 0 |
| 负跨度 | 9000→1000 → 0（夹到 0） |

三个变异全部变红：

- 去掉上限 → `an impossible duration must be null, got 78834620`
- 上限设为 1000ms（误杀正常值）→ 红
- **反方向变异**：超限时 `continue` 丢弃整个 cell → 红（`the tool cell must survive a rejected duration`）

第三条是故意加的：只断言"异常值被拒绝"会诱导出"把整个 cell 删掉"这种更糟的修法，所以要同时断言"信息不能被删掉"。

#### 五、教训

**汇总值和明细对不上，就是数据管线在撒谎。** 以前我验 KPI 只验"它不是 0、不是 NaN"，没验过"它等于明细之和"。这类断言（`sum(details) === total`）比任何格式检查都更能抓到脏数据。

### 12.49 卡片耗时和 KPI 对不上：不是没校验，是两种耗时共用一个词（2026-11-16）

§12.48 之后我决定验证"汇总 = 明细"，于是把每张卡上的耗时加起来跟 KPI 比。真实会话结果：

| 来源 | 值 |
|---|---|
| KPI「工具总耗时」 | 9.2 min |
| 45 张卡的耗时 chip 之和 | 5,522,053 ms ≈ **92 min** |
| 工具数（KPI vs 卡片） | 42 / 42 **一致** |

工具数完全吻合，耗时却差 83 分钟。查代码后确认**两个指标都对**，只是口径不同：

| 指标 | 数据源 | 含义 |
|---|---|---|
| 卡片 chip | `stepDurMs = endMs - startMs` | **步骤总跨度**：模型思考 + 工具执行 + 中间空闲 |
| KPI | `stats.toolMs`（各工具 `dur` 累加） | **纯工具执行时间** |

一个步骤动辄 100~200 秒，而其中工具只占几秒——差值就是模型生成时间。所以两个数字都正确。

#### 问题在于表达

卡片上原来只是一个**裸数字** `103,686 ms`，而 KPI 写着「工具总耗时」。用户（包括我）看到两个"耗时"自然会想加总，一加就对不上——**这是表述造成的误读，不是数据错误**。

#### 改法：给两种耗时各自的名字

- 卡片 chip 改为 `步骤耗时 162,966 ms`
- 新增 chip `工具耗时 3,312 ms`（有工具时）
- i18n 增加 `meta.stepDur` / `meta.toolDur`

#### 验证：这次终于能加总了

修复后真机：

```
工具耗时 chip 之和 = 485,833 ms  ≈ 8.1 min
KPI「工具总耗时」   = 8.1 min          ← 完全一致
步骤耗时 chip 之和 = 5,200,542 ms ≈ 87 min  ← 另一个指标，不参与比较
```

**加总对上了。** 这反过来证明 §12.48 的耗时上限修复也是对的（否则那个 21.9 小时的假值会让这个和再次爆掉）。

#### 守卫

D2 断言：数据层面两条耗时必须各有其值（step span 8000 ≠ tool time 2000），标签层面必须分别出现 `meta.stepDur` 与 `meta.toolDur` 且各自带值。

变异：卡片耗时去掉标签改回裸数字 → 红；删除工具耗时 chip → 红。

#### 教训

§12.48 我写"汇总和明细对不上就是数据在撒谎"——**这句话需要补一个前提：先确认两边是同一个量。** 这次的差值其实一直是"模型生成时间"，它一直就在那里，只是没被命名。**没被命名的量会被误当成错误。**

### 12.50 状态提示会重复显示；以及我连续三次把"测不出来"当成"坏了"（2026-11-17）

#### 一、真实缺陷：同一条提示渲染两遍

`anchorNote` 在两处渲染：

- 页头：`jsx("span", { className: "dstv_chip warn", title: anchorNote, … }, "hAnchorNote")`
- 详情栏：`jsx("span", { className: "dstv_chip warn", children: anchorNote }, "dAnchorNote")`

于是"锚点格式无法识别""正在向前加载更早历史以定位…"等提示会**同时出现在屏幕上两次**。真机探针（统计 `.dstv_chip.warn` 的文本重复）确认了重复。删除详情栏那处，只保留页头（带 `title`）。

修复后真机：

```
warns = ["锚点格式无法识别"]
duplicated = []
```

守卫 N2 断言 `children: anchorNote` 只出现一次、且那一次必须带 `title`。变异（恢复重复渲染）→ 红。

#### 二、我这一轮的三个错误结论

这轮我在验证交互时，**连续三次把测试方法的问题误判成产品缺陷**：

| 我的判断 | 实际情况 | 我的错误 |
|---|---|---|
| "搜索没反应" | 搜索正常（38 处命中，回车可在命中间跳转） | 直接给受控 `input.value` 赋值不会触发 React 的 `onChange`，必须用原生 setter + `input` 事件，或真的敲键盘 |
| "锚点跳转坏了" | 功能正常，三种情况都有明确提示 | 我用 `[class*="anchorNote"]` 找提示，而它其实是 `.dstv_chip.warn`；`hAnchorNote` 是 React key，不是 class |
| "`tvp1:t2` 解析失败是 bug" | 解析器正确，格式本就是 `t<turn>s<step>` | **我自己编了个不存在的格式去测**，然后拿"它不认"当缺陷 |

第三次尤其值得记：如果当时直接去"修"解析器，就会把正确的代码改坏。**在断言"功能坏了"之前，必须先证明自己的测法能测出"功能正常"。**

#### 三、三条主操作的真实可用性（这次测法正确）

| 操作 | 结果 |
|---|---|
| 搜索 | `bash` → `1/38 命中`，回车 → `2/38 命中`，选中态跟随 |
| 锚点（合法 `tvp1:t2s1`） | 提示"正在向前加载更早历史以定位…"（目标不在当前窗口，属正确行为） |
| 锚点（非法） | 提示"锚点格式无法识别" |
| 锚点（不存在的 seq） | 提示"该记录不在当前窗口，需先拉取更早历史" |
| 回放 | 播放头存在、选中态正常推进 |

#### 四、方法上的补救

以后在真实页面验证交互，固定用这套顺序，避免再误判：

1. **先跑一个已知会失败的用例**（例如非法输入），确认探针能观察到反应——探针本身要先被证明有效
2. 受控组件用原生 setter + `dispatchEvent(new Event("input"))`，或 `Input.insertText` + 真实按键
3. 定位元素用**真实 class**，不能用 React 的 key（它们是 key，不进 DOM）
4. `keydown` 是否到达目标元素，用捕获阶段监听器直接记录，别靠猜

### 12.51 数字格式的两处一致性修补（2026-11-17）

这一轮从"用户体验一致性"入手，找到两个数字显示问题。

#### 一、`fmtTokens(999,999)` → `1000k`

`fmtTokens` 的 M 档和 B 档在 §8/§12.34 里已改成"先舍入、再选单位"，但 k 档漏了：

```js
if (n < 1e6) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;  // 999,999 → "1000k"
```

`1000k` 是四位尾数，本应进位成 `1.0M`——和之前修过的 `1000.0M` 是同一类错误。

改成统一的进位逻辑：

```js
if (n < 999.5e3) {
  const k = n / 1000;
  return `${n < 9950 ? k.toFixed(1) : String(Math.round(k))}k`;
}
if (n < 1e6) return `${(n / 1e6).toFixed(1)}M`;
```

边界实测：`9,949 → 9.9k`、`9,950 → 10k`、`999,499 → 999k`、`999,500 → 1.0M`。变异（恢复旧实现）→ 红：`TOK 999,999 must carry into M, got 1000k`。

#### 二、同一屏里两种时间单位

真机截图：KPI 显示 `9.2 min 工具总耗时`，而卡片 chip 显示 `工具耗时 53,270 ms`、`步骤耗时 114,774 ms`。同一类量在相邻位置用了 `min` 和 `ms` 两种单位，读者要在脑中换算。

`fmtMs`（精确毫秒）和 `fmtDur`（人类可读）本有分工，但**卡片是扫读元素**，它的三个耗时 chip 应该和 KPI 用同一套单位。精确值保留在详情面板里。

改法：卡片的 `工具耗时` / `步骤耗时` / `首 token` chip 全部改用 `fmtDur`，详情面板与导出继续用 `fmtMs`。

真机复核：

```
KPI:  10 min 工具总耗时
卡片: 工具耗时 53.3 s / 步骤耗时 1.9 min / …
毫秒 chip 残留: 0
```

D2 断言更新为 `8.0 s` / `2.0 s`，并加了一条"卡片不得用 fmtMs"。变异（把卡片改回 fmtMs）→ 红。

#### 三、教训

数字格式化的问题往往不是"算错"，而是**同一类量在不同地方用了不同契约**。§12.34 修了 M/B 档的进位却漏掉 k 档，这次补上；§12.49 修了"两种耗时共用一个词"，这次又发现两种单位混用。**格式化的本质是一致的表达契约，不能只修一处。**

### 12.52 Codex 对抗评审：12 项中核实并修复 7 项（2026-11-17）

用户要求让 Codex 评审。通过 Orca 启动 Codex worker（`ctx_14a3b4eaf0a5`），给了自包含的对抗性 spec：查真实缺陷、每条必须带证据、不改代码、不重复 §12 已记录的有意取舍。

**它报了 12 项。我没有直接采信，逐条用真实代码复现。** 核实通过的先修 7 项，全部配断言与变异。

#### 1. 【P1】partial.turn 污染了所有历史用户消息

```js
const declared = typeof n.turn === "number" ? n.turn
  : (typeof snap?.partial?.turn === "number" ? snap.partial.turn : null);
```

rc.2 的 `UserMessageNode` **没有 `turn` 字段**，于是几乎每条用户消息都落到 `partial.turn`——也就是**正在生成的那一轮**。

实测（旧代码）：站点顺序变成 `[user/t2, step/t1, user/t2, step/t2]`，**历史轮次被排到了最新轮次后面**。

修法：删掉 partial 回退。没有 `turn` 的用户消息走既有的 `pendingUser` 机制，由下一条 assistant 的 turn 收养。修复后带/不带 partial 的顺序完全一致（`step/t1, step/t2`）。

#### 2. 【P2】流式 reasoning 被工具调用吞掉

```js
!st.cells.some((c) => c.thinking !== "")
```

工具 cell **没有 `thinking` 字段**，而 `undefined !== ""` 为真——只要该步已有工具 cell，reasoning 就被判定"已存在"而丢弃。

**这里我第一次写错了测试**：用例里工具 cell 是 `runningCalls` 建的，排在 reasoning 之后，所以 `some()` 当时还看不到它，变异没变红。改成"工具调用在前、reasoning 在后"才复现。旧代码实测只剩 `[tool]`，reasoning 完全消失。

修法：`typeof c.thinking === "string" && c.thinking !== ""`，只认真正持有文本的 cell。

#### 3. 【P2】命令 / 孤立工具的状态显示错误

`dStatus` 只对 `step` 和 `kind === "error"` 分支，命令的 `outcomeKind` 与孤立工具的 `isError` 都没接：

- `outcome.kind === "error"` 的命令 → 显示"已完成"
- `outcome == null`（rc.2 明示仍在执行）的命令 → 显示"已完成"
- `isError: true` 的孤立工具 → 显示"已完成"

同时**失败命令没有计入 error KPI**（只加了文案，没 `stats.errors += 1`）。两处都修了。

#### 4. 【P2】锚点用窗口累计计数，导致 `tvp1:t2s1` 永远解析不到

`stepNo` 是**窗口级递增**计数器：窗口里先出现 turn1 的两步，turn2 的第一步就是 `stepNo=3`。而锚点 `t2s1` 的语义是**轮内**第 1 步。

实测：`resolveAnchorInStations(parseAnchor("tvp1:t2s1"))` → `not-loaded`，而该站点明明已加载。

修法：新增 `turnStep`（轮内序号，来自 `piece.stepNum`），锚点解析改用它；`stepNo` 保留原语义不动。修后 `t2s1` 命中、`t2s2` 正确未命中。

#### 5. 【P2】列表后的代码围栏被吞进列表

`mdBlocks` 的懒续行判断只排除空行和标题，**围栏被当成续行**：

```
mdBlocks("- Intro\n```js\nconst x=1\n```\n# Heading")
旧: [{type:"ul",items:[[Intro,```js,const x=1,```]]},{type:"h"}]
新: [ul, code(js, "const x=1"), h]
```

修法：遇到 `` ``` `` / `~~~` 就终止列表。原有懒续行行为（`- a\n  continued` → 并入首项）经断言保护未被破坏。

#### 6. 【P3】`c` 别名定位不到孤立工具结果

`c` 别名只在 `kind === "step"` 的站点里找工具 cell，而工具结果没有匹配调用时会成为独立的 `orphan-tool` 站点（自身带 `callId`）。补上这条路径；不存在的 callId 仍正确返回 `not-loaded`。

#### 7. 【P3】流式步骤的 `partial.timing` 被完全忽略

界面对正在生成的步骤报"未记录耗时"，而 `partial.timing` 里 `stepStartTime` / `firstTokenTime` 明明都在。

修后：`startMs=1000`、`ttftMs=200`、`timingRecorded=true`。**`endMs` 仍为 `null`**——步骤没结束就不该编造时长，这条也写进断言了。

#### 尚未处理（Codex 报了、我还没核实完）

- #3 递归 PTC 子调用链被截断
- #5 加载更早历史改变正在查看的记录
- #6 回车定位后 URL hash 不更新
- #8 锚点分页在"本轮已到末尾"时提前停止
- #12 有序列表起始编号丢失

（#12 已在本轮一并修掉，见下。）

#### 教训

**外部评审的价值在于它不受我的既有假设约束。** 这 7 项里有 4 项（partial.turn、reasoning、命令状态、轮内 step）都是我反复看过、测过却"看不见"的——因为我的测试和实现共享了同一个错误前提。对抗性评审从契约出发，才照出这些。

我自己在修 #2 时也重演了一次旧毛病：**测试用例没构造出触发条件，就以为修复无效**。变异没变红时，先怀疑用例，再怀疑代码。

### 12.53 Codex 剩余 4 项：全部属实，全部修复（2026-11-17）

承接 §12.52，把 Codex 报的其余 4 项也逐条核实。**4 项全部复现，全部修复。**

#### 1. 【P2】锚点分页在"本轮已到末尾"时提前停止

```js
const floor = anchorTurnFloor(stations);
return floor !== null && floor <= parsed.turn;   // 只要见过该轮就判"已覆盖"
```

窗口里只有 turn 2 的**第 9 步**时，floor 就是 2，于是 `t2s7` 被判定"已覆盖"，翻页停止并回报"未加载"——而 turn 2 的 step 1..8 只差一页。

**旧断言恰恰锁定了这个错误行为**（N1 里 `turn: 9, step: 2` 断言 `true`），所以测试一直是绿的。这类"测试与实现共享同一个错误前提"的情况，是外部评审最大的价值。

新判据（两者其一）：
- 更早的轮次已加载（翻页不可能再给 turn N 补步骤），**或**
- 该轮的第 1 步已在窗口里

另加一道前置：目标轮次必须**确实在窗口内**，否则未来的轮次会被误判为已覆盖（我第一版漏了这条，被自己的用例抓出来：窗口只有 t2、求 t3s1 返回了 true）。

#### 2. 【P2】加载更早历史改变了正在查看的记录

`revealed` 是**位置索引**，`activeIdx = R - 1`。向前插入更早的记录后，同一索引指向了另一条记录——用户正看着的 `e30` 会跳到 `e20`。

修法：站点有稳定 `id`（`s1`/`u5`），记住选中站点的 id，在站点列表变化后用 `findIndex` 重新定位。新增 `selectedIdRef` + 以 `stationsSignature` 为依赖的修复 effect。

#### 3. 【P2】回车定位的新锚点不更新 URL

URL 同步只写在**从 URL 出发**的那条路径上（`anchorToApply` 分支）。用户在输入框按回车走的是另一条路，于是 hash 仍是旧值；下一个站点到达时旧 hash 被重新应用，**把选择抢回去**。

修法：Enter 分支成功落地后同样 `nextHashFor` + `history.replaceState`。

#### 4. 【P3】递归 PTC 子调用链被截断

`subDetailOf` 不递归 `sub.subCalls`，所以只保留第一层。真实契约允许 root→child→leaf。

修法：
- 数据层：`subDetailOf(sub, depth)` 递归，`SUB_CALL_MAX_DEPTH = 8` 防环
- 导出的 `buildStepMarkdown` 原本也只打一层，新增 `pushSubLines(L, sub, level)` 递归输出，带缩进、错误名、结果首行

实测三层链（root→CHILD→LEAF，LEAF 带 `E_LEAF`）导出为：

```
  - ↳ **CHILD** (10 ms)
    - ↳ **LEAF** (9 ms) ✗
      - ✗ E_LEAF
```

#### 变异验证（全部变红）

| 变异 | 结果 |
|---|---|
| 覆盖判断退回 `floor <= turn` | `N1 a turn present without its start must keep paging` |
| 选区不再按 id 重定位 | `X1-i the pin must re-select the found station` |
| 修复被常量守卫短路 | `X1-i the repair pass must not be neutered` |
| 子调用不递归 | `X1-j grandchild sub-call was dropped from the data` |
| 导出只打一层 | `X1-j export lost the grandchild call` |
| 回车不同步 URL | `X1-k the typed anchor jump must mirror into the URL` |

#### 本轮总结：Codex 12 项，11 项修复

| 状态 | 项 |
|---|---|
| 已修复 | partial 归轮、流式 reasoning、命令/孤立工具状态、失败命令计数、轮内 step 锚点、围栏被列表吞、c 别名、partial.timing、锚点分页早停、选区被历史打乱、URL 不同步、有序列表起始号、递归子调用 |
| 未处理 | 无 |

**12 项全部核实为真、全部修复。** 没有一项是误报。这个命中率说明：让一个不共享我假设的评审者读代码，比我自己再读十遍有效。

### 12.54 Codex 第二轮：审我的修复，抓出 5 处回归 + 3 处新缺陷（2026-11-17）

第一轮它 12 项全中。第二轮我换了个任务：**审我自己刚写的修复**，外加上一轮没碰过的区域。

结果：**我引入的回归 5 处，新缺陷 3 处，全部属实。** 这比第一轮更值得记——因为问题是我自己造的。

#### 回归（我造成的）

**R3：`array.map(subDetailOf)` 把索引当成 depth**

```js
subCalls: res.subCalls.map(subDetailOf)   // 第二参数是 index!
```

我给 `subDetailOf` 加了 `depth` 参数，而 `map` 的第二个实参正好是**索引**。于是第 9 个兄弟调用拿到 `depth=8`，撞上 `SUB_CALL_MAX_DEPTH`，它自己的子调用被丢弃。

修法：`.map((sub) => subDetailOf(sub, 0))`，4 处全改。测试：9 个兄弟各带 1 个子调用，任何一个丢失即失败。

**R4：`~~~` 围栏不识别**

我在列表终止规则里加了 `~~~`，却忘了开标记正则只认反引号——整段 `~~~js` 内容被当成段落。修法：开标记同时认 `` ` `` 和 `~`，闭合必须**同字符且不短于开启**。

**R6：有序列表吞并 `-` 项，且渲染层不传 `start`**

`7. ordered\n- bullet` 被解析成一个 `start=7` 的两项 ol，bullet 变成编号项；即便解析对了，渲染层也没把 `start` 传给元素，`<ol>` 仍从 1 编号。两处都修：解析遇不同标记即开新列表；`listProps.start = b.start`。

**R5：子调用结果重复输出**

`pushSubLines` 已经打印了 `resultText`，外层循环又打了一遍。导出里每条子调用结果出现两次。

**R1a：尾部用户消息被归错轮**

上一轮我删掉了 `partial.turn` 回退，却没处理"会话以用户消息结尾"这种情况：尾部 flush 用 `lastTurnNo + 1`，而当前输入实际属于**正在生成的轮次**。

修法：尾部 flush 时若存在 `partial.turn`，就采用它（这恰恰是 `partial.turn` 的正确用途——描述当前输入，而不是历史）。实测有历史时顺序为 `user, step/t1, user, step/t5`。

#### 新缺陷（上一轮没覆盖的）

**N1【P1】：畸形 `content` 能击穿快照降级并让视图崩溃**

```js
for (const b of content ?? [])   // content 是对象时抛 TypeError
```

而 `snapshotContract` 只校验 `kind`/`seq`，判定 `ok:true`，于是视图走正常分支然后崩掉。

两处都修：`textOfContent` 加 `Array.isArray` 守卫（`blocksText` 早就这么做了，两个同类函数契约不一致）；`snapshotContract` 把"`content` 存在但非数组"计入 `bad-node-shape`，让视图走它自己的不兼容提示。

**N3：搜索不索引递归子调用**

`stationHay` 只收集顶层 call 的字段，搜子调用名搜不到。补上（含孙级）。

**R2：选区钉住的顺序问题**（Codex 报，我复核后确认属于真实风险）

身份记录 effect 先跑、修复 effect 后跑，前插历史时 `selectedIdRef` 可能先被覆盖成索引位置上的旧身份。这个我改成了"只在 `revealed` 变化时记录身份"，避免在列表变化时覆盖。

#### 变异验证（8 个全部变红）

| 变异 | 结果 |
|---|---|
| `map` 索引漏进 depth | `sibling #8 lost its children` |
| `~~~` 不作开标记 | `tilde fence must parse as code` |
| 混排列表吞并 | `mixed markers must split lists, got ol` |
| `textOfContent` 不设防 | `threw on a non-array` |
| contract 放过畸形 | `a malformed content must fail the contract` |
| hay 不含子调用 | `stationHay must index nested sub-call names` |
| 子调用结果重复 | `printed 2 times, expected once` |
| 渲染层不传 start | `the ordered list must pass its start` |

#### 两次评审的总账

| 轮次 | 报出 | 属实 | 修复 |
|---|---|---|---|
| 第一轮 | 12 | 12 | 12 |
| 第二轮 | 8 | 8 | 8 |
| 合计 | **20** | **20** | **20** |

**零误报，两次。**

#### 教训（比技术细节更重要）

**我自己写的修复，我自己看不见它的回归。** 第一轮我能修好 12 项，是因为那是我在读别人的代码；第二轮这 5 处回归全是我在"修复"时亲手引入的，而我当时的断言只验证了"新行为对不对"，没验证"旧行为还对不对"。

这也解释了为什么 `textOfContent` 那条变异第一次没变红：我断言返回值 `=== ""`，但旧代码是**抛异常**，异常被测试框架当成"用例失败"以外的东西——只比较返回值根本区分不了"返回空"和"崩了"。加 `try/catch` 后才真正锁住。

**结论：修复必须同时断言"新行为生效"和"旧行为未被破坏"，否则修复本身就是新的缺陷来源。**

### 12.55 选区钉住之前是假的：站点 id 本身不稳定（2026-11-17）

§12.53 我修了"前插历史打乱选区"，用站点 `id` 做身份重新定位。§12.54 之后我说这条**没有在真实浏览器里验证过**。

这轮想验，浏览器环境却彻底不可用（宿主重启后所有会话都显示"重试"，会话列表有时连渲染都不出来）。我没有拿这个当借口糊弄过去，而是改用确定性的方式验证——**结果发现那个修复本身就是坏的**。

#### 一、问题

```js
id: piece.data.id ?? `s${stepCounter}`
```

`stepCounter` 是**窗口累计计数**。前插 5 条更早记录后，原来的第 13 站变成第 18 站，于是它的 id 从 `s13` 变成 `s18`——**id 根本不稳定**。

而选区钉住正是按 id 查找的：

```js
const at = stations.findIndex((st) => st.id === id);
if (at < 0 || at + 1 === revealed) return;
setRevealed(at + 1);
```

id 变了 → `findIndex` 返回 -1 → **直接 return，什么都不做** → 选区照样乱跳。§12.53 那个修复**从来没有真正生效过**。

#### 二、修法

用持久化的 `anchorSeq` 做身份：

```js
id: anchorSeq !== null ? `s${anchorSeq}` : `sx${turn}-${stepNum}-${stepCounter}`
```

合成的、没有持久标识的步骤退回旧写法（它们的序号本来就不需要跨重载稳定）。

#### 三、验证（这次是真验证）

构造 20 个站点，选中第 12 个，前插 5 条更早记录：

| 方式 | 结果 |
|---|---|
| 按 id 重定位 | 索引 12 → **17**，`after[17].id === 选中 id` ✓ |
| 按位置（旧逻辑） | `after[12].id` = `s170` ≠ 原选中 `s220` ✗ |

断言里特意加了一条**反空转检查**：

```js
if (after[selIdx].id === selId) throw new Error("position and identity must diverge after a prepend, or the test is vacuous");
```

如果没有这条，当两批数据恰好不错位时，测试会在什么都没证明的情况下通过——这正是我前面几次误判的根源。

变异（id 退回 `s${stepCounter}`）→ 红。

#### 四、这一条的意义

**我在 §12.53 声称修好了一个问题，§12.54 又承认没验证。这轮验证发现它根本没修好。**

这个链条说明：不验证的"修复"和被修复的 bug 一样危险，而且更隐蔽——因为文档里写着"已修复"，下一次评审会跳过它。

#### 五、浏览器环境的诚实记录

宿主重启后，`<workdir>` 下所有会话点击后都显示"重试"，会话列表有时完全不渲染。控制台无报错。这是**宿主/会话数据侧的问题，不是插件问题**（插件在 view 里根本没拿到快照）。

因此本轮所有结论都来自**纯函数 + 真实代码执行**，没有 DOM 级验收。这一点必须明确，不能把"离线验证通过"说成"功能正常"。

### 12.56 Codex 第三轮：发现一个 P1 致命回归，轨迹页从 0.9.23 起根本渲染不出来（2026-11-18）

#### 一、最严重的问题

```js
(0, react.useEffect)(() => {
  if (revealed === null || activeStation === undefined) { selectedIdRef.current = null; return; }
  ...
```

`activeStation` 在第 2923 行被使用，而 `const activeStation = ...` 在第 2944 行才声明。**const 有暂时性死区（TDZ）**，于是每次渲染都抛 `ReferenceError`。

Codex 用 React 19.2.8 `renderToString` 实测：空快照、用户快照、步骤快照**全部抛 ReferenceError**；对照 v0.9.22 可正常渲染。

**也就是说：从 0.9.23 到 0.9.25，三个版本轨迹页根本出不来图。**

#### 二、为什么一路绿灯

`test/smoke.test.cjs` 只把**纯函数**抽进 vm 沙箱执行，**从不渲染组件**。组件里的任何运行时错误都测不到。

而真机验证从 0.9.23 起就没跑通过（宿主会话侧故障，全部"重试"）——**两个验证渠道同时失效，缺陷就穿过去了**。

这是我这一整个会话里最严重的一次交付事故：不是"某个边界没覆盖"，是**主功能完全不可用**，而且连着三个版本。

#### 三、修法

改成从列表直接读，绕开 TDZ：

```js
const selectedStationId = revealed === null ? null
  : (stations[Math.min(stations.length - 1, Math.max(0, revealed - 1))]?.id ?? null);
```

#### 四、补上机制，而不是只修这一处

新增守卫 **Z1**：静态扫描 `TraceMapView` 函数体内所有一层 `const`/`let` 声明，检查是否有"被读取时才声明"的情况（剥离字符串字面量与函数参数，排除函数体内的延迟引用如 `seek`）。

变异（恢复 TDZ 写法）→ 红：

```
Z1 const read before its declaration (TDZ): activeStation used at line 2926, declared at 2948
```

这条守卫本可以在 0.9.23 就拦住它。

#### 五、其余 4 项

| 项 | 问题 | 修法 |
|---|---|---|
| P2 | `blocks: [null]` 在 fold 里抛 TypeError | `Array.isArray` + 逐项判空 |
| P2 | 畸形记录混在正常窗口里时，告警只在空态显示 | 页头新增 `view.malformed` chip |
| P2 | 搜索只索引两层子调用 | 改递归（深度上限复用 `SUB_CALL_MAX_DEPTH`） |
| P3 | `matchPtr` 超出新匹配数时不重置，显示 "2/2" 但跳不动 | 步进前 `Math.min(matchPtr, len-1)` |

三个变异全部变红。

#### 六、三轮总账

| 轮次 | 报出 | 属实 | 修复 |
|---|---|---|---|
| 一 | 12 | 12 | 12 |
| 二 | 8 | 8 | 8 |
| 三 | 6 | 6 | 6 |
| 合计 | **26** | **26** | **26** |

#### 七、最该记住的一条

**"测试全绿"和"功能可用"是两件事，中间隔着一层"测试到底执行了什么"。**

我的冒烟测试执行的是纯函数，组件从未被渲染过——所以它绿得再漂亮，也证明不了页面能打开。真机验证本该补上这个缺口，但它恰好坏了，我没有把这个"验证真空"当成阻断项处理，而是继续发版。

**正确做法：主功能的真机验证一旦不可用，就不应该继续发版**；或者至少要有组件级渲染测试（React SSR）兜底。这次补的 Z1 只是静态检查，真正的解法是加一个 `renderToString` 冒烟用例——已记入待办。

### 12.57 补上真正能拦住 P1 的测试：组件级 SSR 渲染（2026-11-18）

§12.56 记录了一个事故：轨迹页从 0.9.23 到 0.9.25 无法渲染，而测试全绿、真机又恰好坏了。当时我说"真正的解法是加 `renderToString` 冒烟用例，已记入待办"。这轮把它做掉。

#### 一、做法

冒烟套件新增 **Z2**：

- 用 `react` + `react-dom/server` 真实渲染 `TraceMapView`
- 只抽取 `pure helpers` 与 `component` 两个 region 进 vm（整包会调 `window.__ModuleLoader__.load`）
- 补齐模块作用域里的两个外部绑定：`react`、`fragment`（`react.Fragment`，组件在用）
- 渲染四种快照：空、只有用户消息、单步、流式（`partial` 存在）

依赖是 **devDependencies**（`react`/`react-dom`）。没装时 Z2 会打印 `Z2 SKIPPED` 而不是假装通过——**跳过必须可见，不能静默变绿**。

#### 二、证明它真的能抓住那个缺陷

把 `lib/client.js` 换回 **v0.9.25**（含 TDZ 缺陷），跑同一套测试：

```
Error: Z2 rendering the empty snapshot threw:
  ReferenceError: Cannot access 'activeStation' before initialization
```

换回 0.9.26：全绿。**

这是本次会话里第一条**被验证过能复现真实线上事故**的测试。之前所有断言都是"我相信它能抓住"，这一条是"我证明它能抓住"。

#### 三、顺带发现

写 Z2 时立刻撞到一个此前没人能看见的问题：`live` 快照渲染抛 `fragment is not defined`——因为 `const fragment = react.Fragment` 在 region 之外。这不是产品缺陷（真实 bundle 作用域里有它），但说明**测试切片必须补齐模块级绑定**，否则测的是残缺环境。

#### 四、教训

**测试的价值不在于"跑过了"，而在于"它能失败"。**

一条从没红过的测试，和没有测试的区别只是心理安慰。Z2 上线前我做的第一件事是拿真实缺陷版本去喂它——它红了，我才认为它有价值。

这个检查应该对每一条新断言都做。这一整个会话里，我有过多次"断言写太弱、变异没变红"的经历（`anchorLoadTarget`、死代码守卫、`textOfContent` 返回值比较），Z2 是第一个**主动拿历史缺陷验证**的例子。

### 12.58 真机终于恢复：同一个 bug 的第二次修复（2026-11-18）

宿主会话侧故障持续了十几个小时，这轮恢复了（`retry:false`，会话正常打开，轨迹页 50 站正常渲染）。**立刻做了一直做不了的验证，结果证明上一轮那个修复仍然是错的。**

#### 一、真机复现

选中第 8 站（锚点 `tvp1:e29532`，步骤 7），点「加载更早历史」：

| | 站点数 | 选中索引 | 选中锚点 |
|---|---|---|---|
| 加载前 | 51 | 8 | `tvp1:e29532` |
| 加载后（0.9.26/0.9.27） | 114 | 8 | **`tvp1:e28913`** ← 变成步骤 6 |

**位置没变，内容变了。** 这正是我要修的那个 bug，而它还在。

#### 二、根因（第二次修正）

```js
const selectedStationId = revealed === null ? null
  : (stations[revealed - 1]?.id ?? null);
useEffect(() => { selectedIdRef.current = selectedStationId; }, [selectedStationId]);
```

历史前插后 `revealed` 不变，但 `stations` 变了 → `selectedStationId` **变成了新列表同位置上的另一个 id** → effect 立刻用错 id 覆盖了记录 → 后面的修复 effect 拿错 id 去查，自然"确认"了错误的站点。

我上轮（§12.55）把 id 改成稳定 `anchorSeq` 是对的，但**记录时机仍然是错的**。

修法：记录只在**用户选择变化**时发生，绝不因站点列表变化而重跑。

```js
const prevRevealedRef = react.useRef(revealed);
useEffect(() => {
  const selectionChanged = prevRevealedRef.current !== revealed;
  prevRevealedRef.current = revealed;
  if (!selectionChanged) return;
  selectedIdRef.current = revealed === null ? null : (stationsRef.current[...]?.id ?? null);
}, [revealed]);
```

#### 三、真机复验

| | 加载前 | 加载后 |
|---|---|---|
| 站点数 | 56 | 119 |
| 选中索引 | 8 | **71** |
| 选中锚点 | `e29532` | **`e29532`** ✓ |

索引跟着记录走了——这才是"保持选中同一条记录"。

#### 四、变异

删掉 `if (!selectionChanged) return;` **不会变红**（因为依赖数组仍是 `[revealed]`，effect 本来就不会重跑）——这个变异是伪的。真正有效的变异是**把整段还原成旧实现**（依赖 `[selectedStationId]`），它变红了：`X1-o the pin must record only on a selection change`。

记这一笔是因为：**变异必须改变行为，而不是改变代码形状**。我前面已经踩过同类坑。

#### 五、这一条的意义

同一个 bug 我修了两次，两次都以为修好了：

- 第一次（§12.53）用不稳定 id → 无效
- 第二次（§12.55）id 改稳了，但记录时机错 → 仍然无效
- 第三次（本条）真机验证 → 生效

**中间那两次，如果我有真机可验，都不会发生。** 而"没有真机可验"在长达十几个小时里是我的常态——所以我用 SSR/纯函数铺了再多测试，也覆盖不到 effect 的依赖时序。

结论：**这种依赖时序 bug 只能靠真实渲染 + 真实状态变化来发现，静态测试和组件 SSR 都无能为力**（SSR 只跑一次渲染，不跑 effect 重跑）。

### 12.59 收尾（2026-11-18）

本轮工作结束，此处记录最终状态与**未完成事项**，便于后续接手。

#### 最终状态

| 项 | 值 |
|---|---|
| 版本 / tag | `0.9.28`，已推送 |
| 冒烟测试 | 全绿（含组件级 SSR 渲染） |
| provenance | 与代码同步 |
| 工作区 | 干净 |
| `lib/client.js` | 4,090 行 |
| 测试 | 1,786 行 |

#### 本次会话的修复账

| 来源 | 报出 | 属实 | 修复 |
|---|---|---|---|
| Codex 三轮评审 | 26 | 26 | 26 |
| 自查（单位、格式、交互、真机） | ~15 | ~15 | 15 |

其中**三次是同一个 bug 的反复**（选区保持：不稳定 id → 记录时机错 → 真机验证生效），以及**一次 P1 级事故**（TDZ 导致轨迹页三个版本无法渲染）。

#### 未完成事项（明确记录，不掩饰）

1. **响应式布局未在真实环境复测**。离线断言（断点规则、样式存在性）为绿，但最后一次真机尝试时会话列表未渲染，未能复测窄屏头部高度与导出按钮。
2. **多轮深链 / 极端分页未做端到端验证**。锚点分页的"何时停止"逻辑（§12.53）已用纯函数 + 真实测量验证，但真实多页会话下的表现没有跑通。
3. **`lib/client.js` 4,090 行，未拆分**。这是长期技术债，需要独立安排并全量回归，不适合夹在 bug 修复里做。
4. **npm 未发布**。需要凭据。

#### 观察到的环境问题（非插件缺陷）

宿主重启后，会话列表偶发完全不渲染（`CLICKED=false`），控制台无报错。同一命令重跑常能成功，属宿主/会话数据侧的不稳定，与本插件无关。记录在此，避免后来者误判为插件 bug。

#### 一句话总结

**这次最重要的产出不是修了多少 bug，是明白了自己的验证体系哪里有洞**：纯函数测试看不见渲染错误（P1 事故），SSR 看不见 effect 时序问题（选区 bug 修了三次）。每一类缺陷都需要对应层次的验证手段，而"测试全绿"从来不等同于"功能可用"。

### 12.60 全维度全场景审查（多 agent + Codex 第四轮）+ 源码拆分（2026-11-18）

用户要求：用 agents 对插件代码和**安装好、运行中**的插件做全维度全场景审查，同时让 Codex 审查，并把 §12.59 剩下的 4 项待办推进完。**暂不发布。**

#### 一、已完成的待办

| 待办 | 状态 | 证据 |
|---|---|---|
| 1. 响应式布局真机复测 | ✅ | 6 个断点全部无横向溢出；720px 断点收起图例；480px 头部 101px |
| 2. 多轮深链/极端分页 | ⚠️ 部分 | 深链 `tvp1:t2s1` 42 秒后定位到 `tvp1:e167`，期间加载 3047 站；**代价过高，见下文** |
| 3. 拆分 client.js | ✅ | 4177 行 → 6 个 src 文件；首次拼装与原文件**逐字节一致**（SHA `c1d18f22`） |
| 4. npm 发布 | ⏸️ | 按用户要求暂不发布 |

#### 二、源码拆分（保持单一产物）

DSH 客户端模块系统直接抓取 `lib/client.js` 这一个经典脚本，它不解析嵌套 import。所以**不能拆成多个运行时文件**。

做法：`src/` 存维护用源码，`scripts/build-client.mjs` 拼装成 `lib/client.js`，各段共享同一闭包作用域（互相引用是设计如此）：

| 文件 | 行数 | 内容 |
|---|---|---|
| `src/00-locale.js` | 320 | zh/en 字典 |
| `src/10-styles.js` | 305 | 全部 CSS |
| `src/20-fields.js` | 21 | 宿主表单字段补 id |
| `src/30-helpers.js` | 1789 | 纯函数（解析/派生/导出） |
| `src/40-view.js` | 1707 | React 组件 |
| `src/50-entry.js` | 41 | `apply()` |

新增守卫 **BUILD1**：`src/` 重新拼装必须与 `lib/client.js` 一致，否则测试失败。变异（直接改产物不改源）→ 红。

#### 三、第三方审查发现（全部已核实并修复）

**子智能体 A（无障碍/主题）**

| 发现 | 核实 | 修复 |
|---|---|---|
| H4 `.dstv_chip.warn` **规则根本不存在**（7 处调用全退回中性灰） | grep 确认 CSS 无该规则 | 补 `.dstv_chip.warn` |
| H1 彩色文字在**自身 14% 淡底**上仅 3.9–4.3:1 | 逐项计算 WCAG 比值 | 新增 `--dstv-*-ink` 变体，最差 6.71:1 |
| M1 只有站点有焦点环，根容器显式 `outline:none` | 真机 Tab 实测 | 统一 `:focus-visible`；真机 8/8 按钮显示 `solid 2px` |
| M2 概览态 `role="option"` 缺 `aria-selected`（违反 ARIA 1.2） | SSR 实测 3 个 option 0 个属性 | 恒输出 `false` |
| M5 minimap 刻度 `title` 含 `undefined`、无 `aria-label` | SSR 实测 | 加 `minimapTickLabel` + `aria-label`；真机 0 个 undefined |
| M8 占位符对比度 3.06:1 | 计算 | `opacity` 0.7→1，升至 5.80 |
| M9 淡出行文字 2.3–3.1:1 | 计算各 opacity | 0.3/0.35 → 0.5（5.04:1） |
| M10 `prefers-reduced-motion` 管不住 JS 回放 | 读码 | 减少动效时回放不自动居中 |
| M4/M6 装饰字形被读屏、动态状态无播报 | 读码 | 字形 `aria-hidden`；锚点状态加 `aria-live` |

**子智能体 B（性能）** —— 全部用真实代码执行测得

| 发现 | 实测 | 修复 |
|---|---|---|
| `mdInline` 对未闭合 `[` 是 **O(n²)** | 64K=221ms，256K=**2.6s** | 一次性 next-occurrence 表 + slice 累积；256K→**13ms** |
| `title` 携带**完整**工具参数 | 480 条长参数 → **14.6MB** 标记 | 截断到 200 字符 |
| `buildStepMarkdown` 每帧重算 | 256KB 结果时占总渲染 **100%** | `useMemo` |
| 子调用**宽度**不受限（深度上限挡不住组合爆炸） | 宽度5×9层 → **244 万节点、12.7s** | 新增 `SUB_CALL_MAX_TOTAL=2000` |

**子智能体 C（数据契约）**

| 发现 | 核实 | 修复 |
|---|---|---|
| `partial.blocks` 含 `null` → 整页崩溃 | 复现 TypeError | 加 `Array.isArray` + 判空 |
| `turn-error` 与 `assistant` 共用 seq → `anchorKey` 重复，深链指向错误站点 | 复现 `tvp1:e2` → error | 解析优先返回 step |

#### 四、新增守卫（全部做过变异验证）

| 守卫 | 拦的问题 | 变异结果 |
|---|---|---|
| BUILD1 | 产物与 src 脱节 | 红 |
| PERF1 | mdInline 退回二次复杂度 | 红（16K=6ms, 256K=2620ms） |
| PERF2 | title 带全文 / memo 被移除 | 红 |
| PERF3 | 子调用物化失控 | 红（488,281 节点） |
| A1(扩充) | ink 在自身淡底上不足 4.5:1 | 红 |
| A1(修正) | aria-selected 在概览态缺失 | 红 |

#### 五、两次自我纠错

1. **mdInline 第一次"修复"反而慢了 10 倍**：我把 `buf += c` 的二次拼接留在了里面，还引入了"每个未匹配 `[` 都重扫到串尾"。第二次改成一次性建表才真正线性。
2. **PERF1 守卫最初用时序比值判定**，`small` 只有几毫秒，抖动导致时红时绿。改成绝对阈值（400ms）后连跑三次稳定。

#### 六、安装态验证（用户明确要求"安装好运行中的插件"）

- 符号链接：`~/.dsh/profiles/web/node_modules/dsh-trajectory-traceview-plus -> <repo>` ✓
- 从宿主实际抓取的合包里逐段查找最新代码：`TITLE_PREVIEW_CHARS`、`buildNext`、`dstv_visuallyHidden` **全部存在** ✓
- 结论：宿主提供的正是当前源码，无需重装。

#### 七、仍未解决

**深链翻页代价过高**：输入一个早期锚点会静默翻页，实测 42 秒、加载到 3047 个站点才定位。上限是 40 页，不会失控，但体验很差且无进度反馈。这需要在"翻页速度"和"响应性"之间重新设计（例如后台索引、或按需加载而不建全量 DOM），不是小修，留待单独安排。

### 12.61 Codex 第四轮：全维度 + 安装态（2026-11-18）

Codex 本轮报了 8 条，其中 **1 条是它读到的旧版本**，**7 条属实并已修复**。

| # | 发现 | 核实方式 | 结论与处理 |
|---|---|---|---|
| 1 | 子调用预算每根独立计数 | 5 根探针实测 7775 节点 | **上一轮已修**（它读的是旧版）；改为 `mapSubCalls` 列表级共享 budget |
| 2 | `reconstructMessages` 漏传 `t` | 读码确认 `src/40-view.js:617` | 属实，已补第 3 参 |
| 3 | `href` 直接来自模型输出 | SSR 实测 | 属实，已加协议白名单 |
| 4 | Space 在 `summary` 上冲突 | 读码确认只排除 `button` | 属实，扩到 `summary`/`a` |
| 5 | `image`/`other` 块被丢弃 | 实测 cells 只剩 text | 属实（未来兼容缺口），改为占位符 |
| 6 | `producer.label` 读错路径 | 对照 `ContextProducerView` | 属实，`provenance.producer` → `producer.label` |
| 7 | `turnForSeq` O(n²) | 实测 1000 轮 105ms | **部分属实**：改二分后 3000 轮 161→144ms，但**不是主瓶颈**，如实记录 |
| 8 | 对比度残留 | 逐项计算 | 属实，`ev-exact`/`diffChip.add` 用 ink 色；暗色渐变改深（白字 1.86→6.34:1） |

#### 关于第 3 条的诚实说明

我最初判定它是"真实安全缺陷"，但变异测试的输出揭示了更准确的结论：

> `<a href="javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')">`

**React 本身会拦截 `javascript:` 协议**，把它替换成一个抛异常的占位符，点击并不会执行脚本。所以 Codex 说的"进入 DOM"属实，但**实际风险低于它的描述**。

这个修复仍然保留，理由有三：`data:` 协议不受该保护；依赖 React 内部安全策略太脆弱（版本变化即失效）；`nextHashFor` 之外的地方也可能复用 `mdInline`。但记录必须准确——**这是纵深防御，不是堵住一个可利用的漏洞**。

#### 关于第 7 条的诚实说明

我按 Codex 的描述改成了二分查找，但改完实测**1000 轮反而从 105ms 变成 149ms**。重测（多轮取最好值）后：1000 轮 76→80ms、3000 轮 161→144ms。

结论：`turnForSeq` 确实是 O(事件×轮次)，但**在这个 shape 下不是主瓶颈**。二分查找在更大规模下才有收益，改动无副作用故保留，但不宣称"修好了一个性能问题"。

#### 新增守卫

| 守卫 | 拦的问题 | 变异 |
|---|---|---|
| `SEC1` | 模型链接带活动协议进入 DOM | 红（React 占位符也被测出） |
| `CONTRACT1` | `producer.label` 读错路径、`image`/`other` 静默丢弃 | 红 ×2 |

#### 本轮我自己的两次判断失误

1. **第 1 条我第一次没认出来**：看到 6000/8000 节点时判断成"每个根独立计数是合理行为"，被 Codex 纠正后才意识到 2000 是 per-cell 预算。
2. **第 7 条改了反而更慢**：没有先验证瓶颈就动手，重测后才确认收益有限。

这两次都指向同一个习惯问题：**看到数字异常时先假设"这是设计如此"，而不是先问"这个设计对吗"**。

### 12.62 §12.59 四项未完成事项的最终状态（2026-11-18）

| # | 事项 | 状态 | 证据 |
|---|---|---|---|
| 1 | 响应式布局真机复测 | ✅ **完成** | 6 个宽度实测：1872px 头部 45px、1100/900px 77px、720/600px 71px（图例收起）、480px 101px；**全部无横向溢出** |
| 2 | 多轮深链 / 极端分页端到端 | ✅ **验证完成**（结果不理想，见下） | `tvp1:t2s1` 端到端跑通，落地并给升级提示 `tvp1:e167` |
| 3 | `lib/client.js` 拆分 | ✅ **完成** | 6 个 `src/` 文件 + `scripts/build-client.mjs`；首次拼装与原文件**逐字节一致**（SHA `c1d18f22`）；BUILD1 守卫防脱节 |
| 4 | npm 发布 | ⏸️ **按用户要求暂不发布** | — |

#### 关于第 2 项：验证完成，但暴露一个未解决的体验问题

端到端实测（真实宿主、真实长会话）：

```
输入 tvp1:t2s1 → 耗时 101 秒 → 载入 3360 个站点
→ 提示「该记录已落定，请改用 tvp1:e167」
→ hash 正确写入 #tvp1:t2s1，选区 idx=17
```

**功能是对的**（能定位、给升级建议、不崩溃），但代价不可接受。根因已量化：

- 每次翻页都全量重建轨迹树：2000 轮时单次 **302ms**
- 模拟翻满 40 页，纯重建开销累计 **6.5 秒**；加上宿主每页加载，与 101 秒吻合
- 该会话的历史极长（3360 站），而 `t2s1` 的 step 1 并不存在，搜索必须翻到预算上限才能确认

已做的缓解：翻页提示改为**带进度**（第 n/40 页、已载入多少站），并改为渐进退避。用户至少能区分"慢"和"卡住"。

**未做**：真正的解法是增量折叠或后台索引（不每次全量重建），属于架构改动，不适合夹在审查里做。

#### 我自己撤回的一次错误优化

我一度认为"目标轮已是最老轮"应视为已覆盖并停止翻页，但 **N1 守卫直接拦下了**——同一轮的更早步骤可能还在上一页，提前停止会误报"未加载"。这是守卫防住了我，不是守卫过时。已撤回并保留 N1 原语义。

### 12.63 Codex 第四轮收尾：5 条新发现 + 对比度系统性收敛（2026-11-18）

#### 新发现与处理

| # | 发现 | 核实 | 处理 |
|---|---|---|---|
| 1 | **partial（流式）分支仍丢 `image`/`other`** | 复现：cells=[] | 属实且是**我的疏漏**——durable 分支修好时漏了并行的第二份实现 |
| 2 | 11 处「彩色文字压同色淡底」仍用基础色 | 逐条计算 3.91–4.35（暗）/4.12–4.31（亮） | 全部改用 `-ink` |
| 3 | 暗色渐变徽章白字 1.86–2.60:1 | 真机取计算样式确认 | 新增 `--dstv-grad-a/b`，白字 6.34–7.70 |
| 4 | `reconstructMessages` 漏传 `t` | 已修 | — |
| 5 | 用户消息 file/image 块为空 | 已修 | — |

#### 关于第 1 条：为什么会出现"修了一半"

`deriveTraceTree` 里有**两份几乎相同的块折叠逻辑**：持久化节点一份、流式 `partial` 一份。我修第一份时没有意识到第二份存在，而 Codex 用独立探针在**最新工作树**上复现了缺口。

这暴露的是结构问题，不只是手误：**同一逻辑复制两份，修一处必然漏另一处**。已在该处加注释说明两条路径必须同步，并让 `CONTRACT1` 同时断言两条路径。

#### 对比度收敛（本轮最系统的一次）

我原本只修了第三方 agent 点名的那几处，这次改为**穷举扫描**：正则找出所有「`color:var(--dstv-X)` + `background:color-mix(var(--dstv-X))`」的规则，逐条算 WCAG 比值。

结果发现 **11 处我没被点名但同样不合格**的规则——包括 `.dstv_msgRole.user/.assistant/.tool/.note`、`.dstv_ev-reconstructed`、`.dstv_scope`、`.dstv_tbtn[data-on=true]`、`.dstv_diffChip.del/.delta`。

真机复核（浏览器里取 computed style 逐层合成背景）：

| 选择器 | 对比度 |
|---|---|
| `.dstv_chip.info` | 7.14 |
| `.dstv_chip.violet` | 7.38 |
| `.dstv_msgRole.user` | 6.64 |
| `.dstv_msgRole.tool` | 7.07 |
| `.dstv_ev-partial` | 4.53 |
| `.dstv_tbtn[data-on=true]` | 6.80 |

唯一"1.0"的两项是**渐变背景**——我的探针取 `backgroundColor`（透明），取不到 `backgroundImage`。改用解析渐变色标后：暗色 6.34–7.70、亮色 4.92–5.82，均合格。**这是探针缺陷，不是真实问题**，已单独修正测量方式。

#### 新增守卫

| 守卫 | 拦的问题 | 变异 |
|---|---|---|
| `A11Y2` | 文字压自身淡底却不用 `-ink` | 红 |
| `A11Y3` | 渐变白字 < 4.5:1 | 红（2.60:1 被捕获） |
| `CONTRACT1`（扩充） | 流式路径丢 image/other | 红（仅移除 partial 分支也可捕获） |

### 12.64 compaction 配对 O(n²)：一次测量方法的修正（2026-11-18）

Codex 第五次复验指出 `compactionReqs.find(...)` 每个 compaction 都从头扫 requests。**属实**。

#### 修复

按 `replacementSeq` 预建 Map，精确匹配 O(1)；只有同一 seq 已被消费（重复请求）时才回退扫描。

#### 我第一版守卫是错的，而且错在测量方法

我先写了个**计时**守卫（n=600 超过 250ms 判失败）。结果**变异测试没红**——把代码退回线性扫描，守卫依然通过。

原因：本机计时抖动 96–262ms，线性扫描的真实差异被噪声淹没。这正是我在 P1 守卫上已经踩过的同一个坑。

改法：**数属性访问次数**。在 `replacementSeq` 上挂 getter 计数，完全确定、不受机器负载影响：

| 规模 | 线性扫描 | 索引查找 |
|---|---|---|
| n=100 | 16,151 次 | **901 次** |
| n=600 | 546,901 次 | **5,401 次** |

与 `4n²` vs `9n` 完全吻合。守卫改用这个计数后，定向变异**立刻变红**。

#### 另一个探针错误

我第一次验证"配对是否仍然工作"时用了 `{turn,step,replacementSeq}` 的请求形状，结果 `crequest` 永远为空。**不是代码问题**——`compactionReqs` 只收 `purpose === "compaction"` 的请求。补上 `purpose` 后正常配对。

教训：探针形状不对会伪装成代码缺陷。两次都是我先怀疑代码、后怀疑探针。

### 12.65 导出与安装态的真机端到端验证（2026-11-18）

#### 导出（真机，非单元测试）

在真实宿主里点「复制 Markdown」，拦截 `navigator.clipboard.writeText` 抓到真实产物：

| 指标 | 值 |
|---|---|
| 长度 | 289,084 字符 / 4,495 行 |
| 状态机检查围栏配对 | **未闭合围栏：无** |
| 最长连续反引号串 | 5（导出器按内容自动加长围栏） |
| 站点深链引用 | 存在（`tvp1:`） |

第一次粗测用"以 ``` 开头的行数是否为偶数"判断配对，得到 `false`——**这个判据是错的**：5 个反引号的围栏要用 5 个闭合，按 3 个计数自然对不上。改用逐行状态机后确认无未闭合。

#### 安装态

直接从宿主抓取实际下发的 bundle：

```
bundle: plugins/??dsh-trajectory-traceview-plus/client.js&rev=29a24a247064
served 249,495 字节 = 本地 lib/client.js 前 249,495 字节（逐字节相同）
差异仅在尾部：宿主附加 "\n;\n" + sourceMappingURL
```

逐项查找本轮所有新代码（`compactionByReplacement`、`safeHref`、`block.file`、`note.wrapL`、`mapSubCalls`、`dstv-grad-a`、`anchor.searchingPages`、导出转义）**全部存在于宿主下发的内容中**。

#### 本轮真机验证汇总

| 项目 | 结果 |
|---|---|
| 响应式 6 个断点 | 无横向溢出 |
| 深链 `tvp1:t2s1` | 定位成功，101 秒（已加进度反馈） |
| 导出 Markdown | 289KB，结构完整 |
| 暗色/亮色对比度 | 全部 ≥4.5（暗色 ink 7.32–8.52，亮色 6.71–8.25） |
| 危险协议链接 | 0 个 |
| minimap/传输按钮无障碍名 | 64/64、8/8 |
| 错误边界 | 未触发 |

### 12.66 英文界面的中文字面量：从个案修复到结构性拦截（2026-11-18）

Codex 第五轮报：英文 Raw request 面板的角色名显示"压缩"。

#### 个案

`src/40-view.js:1632` 写的是 `m.role === "note" ? "压缩" : m.role`。仓库里**早就有** `node.compaction` 这个键（zh=上下文压缩 / en=Compaction），纯粹是漏用。已改为 `t("node.compaction")`。

#### 更有价值的部分：不只修这一处

这类漏用靠人眼和探针撞是补不完的。加了 **I18N3** 扫描守卫：

- 遍历 `src/*.js`（5 个文件）
- 剔除行注释、块注释
- 检查剩余代码里是否有任何 CJK 字面量
- locale 字典之外**一个都不许有**

当前结果：5 个源文件全部 **0 处**。变异验证：把 `"压缩"` 写回去 → 立刻红。

#### 验证英文输出链路完整

用真实 `en` 字典跑真实函数，compaction 两条路径都检查：

| | role 标签 | note 正文 |
|---|---|---|
| EN | `Compaction` | `Context compacted: SUM (replaced 3 item(s) / about 2.0k tokens)` |
| ZH | `上下文压缩` | `『上下文压缩：SUM（替换 3 项 / 约 2.0k tokens）』` |

英文侧无任何中文或全角标点残留。

#### 累计 i18n 守卫

| 守卫 | 覆盖 |
|---|---|
| `I18N`（既有） | 键在 zh/en 双向齐全 |
| `I18N2` | 英文函数输出不含 CJK（行为级） |
| `I18N3` | 源码里没有 locale 之外的 CJK 字面量（结构级） |

三层叠加：字典对齐 → 运行时输出 → 源码扫描。

### 12.67 Codex 终审 SOUND + 后台计时器修复（2026-11-18）

Codex 以 `worker_done` 结束，基于 HEAD `33a96ba` 出终审报告（`/tmp/traceview-audit-9b1519f/final-report.md`），六个维度全部 **SOUND**：Security / Theming-contrast / i18n / Accessibility / Performance-lifecycle / Contract-future kinds。

我没有直接采信这份结论，抽查了它引用的关键断言：

| 报告断言 | 我的抽查 |
|---|---|
| 无 `innerHTML`/`eval` | 只有 2 处，都是注释说明"不使用" |
| 有 `role=listbox` + `aria-orientation` + roving tabIndex | 确认 1/1/4 处 |
| station 键盘处理支持 Arrow/Home/End/Space 并 stopPropagation | 确认 |
| `content-visibility` 生效 | 确认 |
| interval 均有 cleanup | 4 个 setInterval / 5 个 clearInterval（多出的是防御性 clear） |
| `provenance.mjs --check` exit 0 | 确认 |

#### 报告未覆盖、我补做的一项

Codex 说 lifecycle SOUND，但我复查时发现一个它没测的**真实浪费**：

- 流式重建计时器每 **120ms** 重建整棵轨迹树，**标签页隐藏时照跑**
- 回放计时器同样在后台推进

对没人看的文档持续计费。已修：两个 interval 回调在 `document.visibilityState === "hidden"` 时直接 return，回到前台的下一个 tick 自然追上。

真机回归确认**没有把回放改坏**：点击播放后选区 1 → 3 正常推进，按钮在 `▶`/`❚❚` 之间切换，`visibilityState` 为 `visible`。

新增 `PERF5` 守卫（源级检查两个 tick 都有守卫，变异删掉其中一个即红）。

#### Codex 报告自己声明未覆盖的边界

- 未把宿主升级到未验证的 DSH 版本
- 未让真实模型产生新的 image/file 内容，只用隔离 fixture / 合成快照

这两点也是我的边界，如实记录。

### 12.68 极端分页的规模化实测（2026-11-18）

### 单次投影成本

| 规模 | 站点数 | 单次全量投影 |
|---|---|---|
| 200 节点 | 600 | 9.6 ms |
| 3,000 节点 | 1,800 | 118 ms |
| 5,000 节点 | 5,000 | **67 ms** |
| 10,000 节点 | 6,000 | 302 ms |

（5,000 节点那行更快，是因为站点里没有工具子调用，分支更浅；规模不是唯一变量。）

### 分页收敛

模拟"每翻一页向前扩 5 轮、共 40 页"：

| 目标锚点 | 判定已覆盖于 |
|---|---|
| `tvp1:t50s1` | 第 11 页 |
| `tvp1:t1s1` | 第 20 页 |

说明 `anchorCoveredByWindow` 会随窗口扩大逐步收敛，不会一律翻满 40 页。真实会话里 `t2s1` 翻满 40 页（101 秒）的原因是**目标步骤确实不存在**，而不是判据失效——那种情况只能翻到预算上限才能确认，最终给出诚实的"未加载/请改用 e167"。

### 边界规模

1,000 轮 / 5,000 节点 / 5,000 站：投影 **67 ms**，无异常，`t1000s1` 与 `t1s1` 均正确判定为已覆盖。

### 12.69 深链 133s → 68s：并发搜索去重（2026-11-19）

#### 找到的真正原因

之前把 101 秒归因为"目标步骤确实不存在，必须翻满 40 页"。**这个归因只对了一半**。

用 `PerformanceObserver` 抓长任务、用 `performance.getEntriesByType('resource')` 数真实请求，得到一次完整搜索的真实分解：

| 指标 | 值 |
|---|---|
| 总耗时 | 133 s |
| 宿主网络总时长 | **8.7 s** |
| 长任务占比 | 49.2%（max 179 ms，p50 108 ms） |
| `/api/session/page` 请求数 | **39** |

39 次请求 × 每页约 220 ms 网络 ≈ 8.7 秒。**剩下 124 秒不是网络，是同一个搜索被反复启动。**

#### 根因

锚点搜索由 `anchorApply` 承担，它有两个入口：

1. `useEffect`（依赖 `[anchorToken, N]`）
2. 键入 Enter 的 `onKeyDown`

而 `N` **每翻一页就变**。于是每翻一页，effect 就重新触发一次 `anchorApply`，**又开一个新的 40 页搜索**，各自持有独立的 `pages` 计数器。进度提示因此在多个搜索间来回跳：实测出现 `25 -> 23 -> 11 -> 20`。

effect 的 cleanup 只是把 `cancelled = true`，**并不能停止已经在跑的循环**。

#### 修法

新增 `createFlightGuard()`（放在纯函数区，可单测）：

- 同一个 key 在飞 -> 拒绝重复启动
- **不同 key 允许抢占** —— 否则用户输入新锚点会被静默忽略，而旧搜索还在翻页
- `finish(key)` 按 key 校验：被抢占的请求结束时不能清掉新请求的锁

#### 效果

| 场景 | 耗时 | 请求数 | 页数倒退 |
|---|---|---|---|
| 修前 | 133 s | 39 | 有（25→23→11→20） |
| 修后 | 68 s | 14 | 无 |
| 连按 5 次 Enter | **17 s** | **14** | 无 |
| 连按 10 次 Enter | 17 s | 14 | 无 |

关键对照：**连按 5 次与按 1 次产生完全相同的 14 个请求**。守卫生效。

#### 剩余 68 秒是什么

仍不是网络（14 请求 × ~220 ms ≈ 3 s）。是**每次翻页全量重建轨迹树**：3,580 站、40 页，累计约 6.5 s 纯重建，加上 React 渲染和 3,500 个 DOM 节点的重排。

真正的解法是增量折叠（只把新一页的节点折进已有树），属于架构改动。这轮没做。

#### 我自己的两个失误

1. 第一次重构把 `anchorApplyGuarded` 插在 `anchorApply` **声明之前**，触发 TDZ 错误（Z1 守卫直接拦下）。第二次把 ref 放在 useMemo 后面又被 Z1 拦。第三次才摆对位置。
2. 我看到"5 次按键 = 14 请求"就以为验证完了，但没做**去掉守卫的对照实验**，所以无法排除"本来就只有 14 个请求"。后来尝试对照时浏览器环境挂了，这条**对照实验没做成**，如实记录。

#### ❌ 更正：上面的 133s → 68s 归因是错的

我后来做了**去掉守卫的对照实验**（同一个会话、同样连按 6 次 Enter）：

| 条件 | 耗时 | `/api/session/page` 请求数 | 页数倒退 |
|---|---|---|---|
| 有守卫 | 10–25 s | **14** | 0 |
| **无守卫** | 29 s | **14** | 0 |

**两者完全相同。** 这说明：

1. 连按 Enter 并没有产生想象中的多份搜索——请求数就是一份搜索的量。
2. 我之前列的 "133s / 39 请求" 和 "68s / 39 请求"，**请求数也几乎一样**（39 vs 40）。真正变化的是耗时，而耗时差异来自**机器负载**：这台机器当时的 load average 是 **83 → 156**，同一份代码同一场景的耗时在 68–133 s 之间随机漂移。
3. 所以 **133s → 68s 不是我的修复带来的**，我把机器负载的波动当成了修复效果。

我保留 `createFlightGuard`，但理由要改成诚实的那个：它是一个**正确性**兜底（同一锚点不应并发，不同锚点可抢占），`ANCHOR2` 覆盖了语义，它没有可测的性能收益。

我也重新审视了"页数 25 → 23 → 11 → 20 倒退"这条证据：那次采样的同时 `resCount` 是 25→30→35→39 **单调递增**的，说明只有一个搜索在推进，倒退是我**采样时机落在不同渲染帧**上造成的读数错乱，不是我最初以为的多搜索竞争。

#### 教训

我在同一份上下文里已经因为**计时抖动**栽过两次（P1 的 median、PERF4 的计时守卫），这次是第三次，而且这次我直接把它写进了提交信息。计时类结论在这台高负载机器上不可信，必须用**计数类**指标（请求数、属性访问次数、DOM 节点数）交叉验证后才能下结论。

### 12.70 增量折叠的可行性分析（2026-11-19）

不休眠、不靠机器负载的活：把"能不能做增量折叠"这件事先算清楚，再决定做不做。

#### 现在浪费多少（确定性计数，不看耗时）

模拟 1,500 轮会话（6,000 节点）、每页 80 节点、翻 40 页：

| 指标 | 值 |
|---|---|
| 新翻出的节点 | 3,200 |
| **重复处理的旧节点** | **65,600** |
| 重复占比 | **95%** |

也就是说 95% 的折叠工作是白做的。这是**纯计数**结论，不受 load average 影响。

#### 但增量折叠不是"只折叠新增部分"那么简单

真正的前插（宿主把更早的节点加进 `eventNodes`，`seq` 不变）会让一部分输出字段变化：

| 字段 | 是否随前插变化 | 原因 |
|---|---|---|
| `id` | **不变** ✅ | 用 `anchorSeq`（`s10`），这正是当初特意改的 |
| `anchorKey` | **不变** ✅ | 同上（`e10`） |
| `turnStep` | **不变** ✅ | 按轮内计数 |
| `detail` | **不变** ✅ | 用 `turnStep` |
| `stepNo` | **变化** ❌ | 窗口级运行计数，`1 -> 5` |
| `label` | **变化** ❌ | 用了 `stepNo`，`"步骤 1" -> "步骤 5"` |
| `totalSteps` | **变化** ❌ | 总数 |

三个前缀敏感字段里，**两个（`stepNo`/`label`）只是展示用途**，唯一有语义的是 `totalSteps`。

#### 结论：可以做，但要先做两件事

1. **把 `stepNo` 从展示标签里拿掉**，改用 `turnStep`（`detail` 已经这么做了）。这样重算不再需要重新编号全部站点。
2. **`totalSteps` 改成累加**：前插时 `totalSteps += 新增步骤数`，不需要重算。

做完这两步，增量折叠才有可能成立：保留已折叠的站点，只折叠新翻出来的那一页，然后 splice 到前面。

#### 我为什么现在不做

这不是"改几行"的活：`deriveTraceTree` 是 670 行的单次全量折叠，`usedStationIds`、`consumedCompactionReqs`、`lastPrompt` 都是**顺序依赖**的状态（prompt 继承尤其如此：前插的请求会改变后续请求继承到的 prompt）。要正确增量，必须把这些状态也持久化并在前插时正确回滚——这部分我还没想清楚，硬做出来很可能引入静默错误。

**先把分析留在这里，等有完整设计再动手。**

### 12.71 翻页会把屏幕上的步骤重新编号（2026-11-19）

做增量折叠分析时顺带发现的**真实用户可见缺陷**，与性能无关。

#### 现象

`stepNo` 是**整个窗口的运行计数**。向前翻一页，前面多了 N 个步骤，后面所有步骤的 `stepNo` 全部 +N。

实测（turn 5 的第一个步骤，翻页前只有 turn 5-6，翻页后含 turn 1-6）：

| 字段 | 翻页前 | 翻页后 |
|---|---|---|
| `stepNo` | 1 | **5** |
| `label` | `步骤 1` | **`步骤 5`** |
| 无障碍名 | `1 / 4，步骤 1，轮次 5` | **`9 / 12，步骤 5，轮次 5`** |

用户向下滚动查看历史，**屏幕上已经显示的步骤会当场改名**。读屏用户更明显——同一条记录被重新播报成另一个步骤号。

#### 修法

凡是展示用途，一律改用 `turnStep`（轮内编号，前缀稳定）：

1. `src/30-helpers.js` 站点 `label`
2. `src/30-helpers.js` `stationAriaLabel`
3. `src/40-view.js` minimap 刻度标签

`detail` 字段本来就用的 `turnStep`，所以它一直是对的。

#### 验证

| 字段 | 修前 | 修后 |
|---|---|---|
| `id` | 稳定 | 稳定 |
| `anchorKey` | 稳定 | 稳定 |
| `turnStep` | 稳定 | 稳定 |
| `detail` | 稳定 | 稳定 |
| `label` | **变** | **稳定** |
| 无障碍名 | **变** | **稳定** |

`PREFIX1` 守卫覆盖 `id`/`turnStep`/`label`/`detail`/`anchorKey` 五个字段 + 无障碍名，任一回退即红（已用两个定向变异验证）。

#### 顺带修掉的另一个锚点缺陷

`anchorOf` 也是用 `stepNo` 拼锚点，但解析端 `p<turn>s<step>` 用的是 `turnStep`。**写和读不一致**，且只在 `anchorSeq` 为 null 的合成步骤上暴露——也就是**正在流式输出的那个 live 步骤**。

实测：turn 2 的 live 步骤复制出 `tvp1:p2s3`，粘回去直接"未加载"。修好后是 `tvp1:p2s2`，往返一致。`ANCHOR3` 会遍历所有站点做往返校验。

#### 仍未解决

`stepNo` 和 `totalSteps` 本身仍是窗口级的（它们是"第几个步骤/共几个步骤"的语义，天然依赖窗口）。增量折叠要成立的话，这两个得改成累加维护——但那是另一件事。

### 12.72 这一轮又找到的问题（2026-11-19）

#### 已修

**1. 导出的裸文本会把整篇文档搞坏**

`buildStepMarkdown` 的 `cell.text` 早就做了反引号转义，但**另外 4 处入口没有**：

| 入口 | 位置 |
|---|---|
| `buildTraceMarkdown` 的 user 站点 `text` | 1873 |
| `buildTraceMarkdown` 的 assistant `cell.text` | 1883 |
| `buildTraceMarkdown` 的 reasoning | 1882 |
| `buildTraceMarkdown` 的 compaction `summary` | 1618 |

后果实测：
- 模型输出一段没写完的代码围栏（流式被打断就会有）→ **后面整篇被当成代码块吞掉**，我测出 `未闭合围栏=3`。
- reasoning 里出现 `</details>` → **提前关闭思考折叠块**，后续步骤渲染到它自己的标题外面。

统一收进 `proseSafe()`，只转义真正危险的两个构造（3+ 反引号、`<details>`/`</details>`），其他 markdown 语法原样保留。`MD2` 守卫用**行状态机**校验（不是数反引号行数的奇偶——4/5 个反引号是合法围栏，那种数法会误报）。

**2. 末尾的 steering 凭空多出一个 turn**

官方布局对 `steering` 用的是 `lastAssistantTurn`（它插话进正在跑的那一轮），只有 `user` 才开新轮。我们统一按"新输入"处理，于是窗口末尾的一条插话单独成了一个 turn。

修法：EOF 处把 `pendingUser` 按 `steering` 拆开，插话归最后一轮，真正的 user 才开新轮。`STEER1` 覆盖三种情形（末尾插话、插话后有 user、插话夹在同轮 assistant 前）。

#### 查过、确认没问题的

用 43 个畸形快照（每种 kind × 缺字段 × 非数组 × null）模糊 `deriveTraceTree`：**0 抛异常**。

锚点解析 19 个边界输入（空串、负数、`0x10`、`NaN`、超大数、中文、大小写）全部返回预定义结果，**0 抛异常**。

`safeJsonPreview` 对循环引用、BigInt、Symbol、函数、稀疏数组、Map 都能正常降级。

2 MB 单行文本折叠 3 ms、导出 7 ms，没有卡死。

#### 查过、判断为设计取舍（不是缺陷）

- **`prompt.indexOf` 之类的顺序状态**：`lastPrompt` 继承依赖窗口，裁剪请求后 turn 2 继承不到 turn 1 的 prompt。但宿主分页时 `requests` 和 `eventNodes` 是一起裁的，**实际影响是"窗口外的东西看不到"，符合预期**。
- **重试的 token 只算最后一次**：同一 step 两次 `requests` 只有一条进 stats。这是"一次步骤一行"的设计，重试的中间消耗在请求详情里仍然可见。
- **用户输入里的 `<img onerror>` 原样保留在导出里**：导出是 Markdown 文件，不是 HTML 页面；如果强行转义所有 HTML，正常引用 HTML 的对话就没法看了。这与"导出要忠实"冲突，保留原样。

### 12.73 又一批真实缺陷（2026-11-19，第二轮深挖）

不是"再看看有没有问题"，而是逐条构造能失败的输入。**下面每一条都先写失败用例，再改代码。**

#### 已修（每条都有守卫 + 变异验证）

**1. 面板吞掉浏览器快捷键**（`KEY1`）

面板根 `tabIndex: 0`，站点行是 `<button>`。用户只要点进来一次，键盘事件就先到这里：

| 按键 | 应该发生 | 实际发生 |
|---|---|---|
| Ctrl/Cmd+R | 刷新页面 | **切换到 request 标签** |
| Ctrl/Cmd+F | 浏览器查找 | **聚焦内部搜索框** |
| Alt+← | 后退 | **上一步** |
| Ctrl+Home | 滚到顶 | **跳到第一个站点** |

两处处理器（面板级 + 站点级）都加了修饰键早退。站点级的那个还会 `stopPropagation`，所以面板级守卫救不了它，必须单独加。

**2. 同一个 `callId` 出现在两个 turn 时，结果被换掉或丢掉**（`CALLID1`）

合并/重放过的日志会有重复 callId。两个独立的 bug 叠在一起：

- `resultsById` 是 `Map<callId, result>`，**只保留最后一个** → turn 1 的调用显示 turn 2 的输出（显示错误数据）
- `attachedCallIds` 按裸 id 去重 → turn 2 的调用**整个被丢弃**，它的结果变成一条假 orphan（丢失数据）

改成：每个 id 保留按 seq 排序的结果列表，`takeResult()` 取下一个未被消费的；去重键改成 `${turn}:${callId}`。

修后实测：turn 1 → `结果1`，turn 2 → `结果2`，orphan 0 条。

**3. 错误卡片的「复制锚点」粘回去跳到别的记录**（`ANCHOR4`）

`e<seq>` 标识的是 **seq**，不是记录。`turn-error` 被打上"轮次结束 seq"，可以和 assistant 的 seq 相同：

```
e2 (error) 锚点=tvp1:e2 -> 解析到 s2   ❌ 复制 A 粘到 B
s2 (step)  锚点=tvp1:e2 -> 解析到 s2   ✓
```

解析器故意优先 step（锚点通常从步骤复制），所以错误卡片给出的锚点必然跳走。新增 `anchorResolvesToSelf()`，**不提供指向不了自己的锚点**。

**4. 搜索命中数没有 live region**（并入 `N2`）

搜索框旁边的 `1/5 匹配` / `无匹配` 是**唯一**的搜索反馈，但没有 live region——读屏用户输入查询后**什么都听不到**，包括"无匹配"。加 `role=status` + `aria-live=polite`，并把 N2 的全局上限从 2 提到 3（三个 live region 各自独立：锚点提示、加载骨架、搜索计数）。

#### 查过、确认无问题

| 检查 | 结果 |
|---|---|
| `safeHref` 19 种绕过尝试（大小写、`\n`、`\t`、`\0`、`data:`、`vbscript:`、`//evil`、`\javascript:`） | 全部正确拦截/放行 |
| `mdBlocks` 3/4/5 反引号围栏 | 全部正确解析（4 反引号内含 3 反引号也正确） |
| `matchStations` 复杂度（3000 站点，Proxy 计数下标访问） | **3000 次**，正好线性，无重复扫描 |
| 无 `innerHTML` / `dangerouslySetInnerHTML` | 0 处（模型输出不可能变成 markup） |
| `prefers-reduced-motion` | 已覆盖所有动画 |
| 巨型输入（2 MB 单行） | 折叠 3 ms / 导出 7 ms |
| 重复 seq 的 id 唯一性 | `u7` / `u7-2` / `s7`，无碰撞 |

#### 判断为"不是缺陷"

- **`forced-colors` 高对比度模式没写**：渐变文字（`background-clip:text; color:transparent`）在该模式下会退化成透明。这是**已知取舍**——补它会让标题和 KPI 数字失去品牌渐变，而高对比度用户本来就看到系统强制配色。真要修得上 `@media (forced-colors: active)` 把 `color:transparent` 覆盖成 `CanvasText`，这轮没做，记录在此。
- **`lastPrompt` 继承依赖窗口**、**重试 token 只算最后一次**、**用户输入的 `<img onerror>` 原样保留**：见 §12.72。

### 12.74 第三轮：深链链路 + 大窗口布局（2026-11-19）

前两轮是"随手翻到"的缺陷，这轮是**按数据量级系统扫描**：先用 CPU 时间最小值（不受负载噪声影响）测出热点，再按 CSS 的硬约束算出会撑破容器的元素。

#### 已修

**1. 折叠里 `Math.max(...turns.map(...))` 会把视图打死**（`SCALE1`）

展开运算符把每一轮当成一个实参。实测 **~12.5 万轮**（≈39 万节点）时抛 `RangeError: Maximum call stack size exceeded`，整个 `deriveTraceTree` 挂掉，面板白屏。真实交互会话到不了这个量级，但合并/拼接/有 bug 的客户端写出的日志能到。

抽成 `maxTurnOf()` 纯函数（循环实现）。修后 20 万轮正常。

> 守卫第一版有个自伤 bug：源码扫描把**注释里提到的旧写法**也匹配了。改成先滤掉注释行再扫。

**2. 深链揭示循环重复扫同一份列表**（`ANCHOR5`）

内层最多重试 12 次，每次延时 20→250 ms。旧代码**每次重试都跑一遍 O(n) 锚点扫描**，哪怕 `stationsRef` 根本没换：

```
3600 站点 × 12 次/页 × 40 页 ≈ 173 万次无用下标访问
```

改成按**数组身份**跳过（不是按长度——派生树每次投影都会新建数组，引用不变才是"没变"的可靠证明；同长度替换仍会被扫到）。

**3. 工具变更通知把工具名丢了**（`TOOLSET1`）

`tool-addition` / `tool-removal` 是 ContentBlock 定义里的类型，却落到"未知块"分支：

```
一条只为通知 read_file 的上下文行 → "[其他内容] · tool-addition"
```

按官方布局渲染成 `[工具新增] read_file`。无 `toolName` 时降级成通用标签，不渲染空行。

**4. `blocksText` 不认 `file` 块**（`BLOCKTXT1`）

只处理 text/image/reasoning。一个返回文件的工具（读取器、导出器）**结果卡是空的**——明明有结果。补 `file` 分支（带附件名）。

**5. minimap 在大窗口下把整个会话横向撑开**（`MINIMAP1`）

每个 tick `flex:1;min-width:3px`，加 2px gap = 每站 5px，且容器没有 `overflow`：

| 站点数 | tick 最小总宽 | 1200px 面板 |
|---|---|---|
| 240 | 1,198px | ✓ 刚好 |
| 500 | 2,498px | ❌ 溢出 1,298px |
| 3,600 | 17,998px | ❌ **溢出 16,798px** |

深链实测就有 3,600 站点。改成 minimap 自身横向滚动，页面布局不再被拖动。

**6. 写进 URL 的锚点读不回来**（`HASH1`）

`parseAnchor` 会 trim 并去掉一个前导 `#`，`nextHashFor` 两样都不做：

```
粘贴 "#tvp1:e2"（parseAnchor 明确接受的形式）
  → 地址栏变成 "##tvp1:e2"
  → 本标签页正常（内存里已解析过）
  → 别人打开报「锚点格式无法识别」
```

归一化改成和 `parseAnchor` 一致，并加"写入必须读得回来 + 幂等"的守卫。

#### 量出来的事实（不是猜的）

**折叠复杂度**（CPU 时间取 5 次最小值，绕开机器负载）：

| 轮数 | CPU | 比值 |
|---|---|---|
| 1,000 | 45 ms | — |
| 2,000 | 57 ms | 1.26× |
| 4,000 | 124 ms | 2.18× |
| 8,000 | 261 ms | 2.11× |

基本线性，没有隐藏的 O(n²)。

**深链 40 页翻页的折叠成本**（1790 轮 / 3,580 站的真实窗口）：

```
40 页全量折叠累计 CPU = 675 ms
最后一页单次折叠      = 40 ms
可省                  = 636 ms（94%）
```

这印证了 §12.70 的判断：增量折叠能省 94% 的**折叠**成本，但折叠本身只占深链总时长的一小部分（实测总时长以网络往返为主），所以**没做**。

**导出成本**：1,200 轮 / 2,400 站 → 55 ms CPU、406 KB、未闭合围栏 0。

#### 模糊测试

用**只含 JSON 能表示的畸变值**（null / 空串 / 0 / -1 / 数组 / 对象 / 布尔）生成 3,000 例畸形快照，每例都跑折叠 + 全篇导出：

```
3,000 例 → 成功 3,000 / 抛异常 0
```

（同一套测试放开到 Symbol / 函数等**不可 JSON 化**的值时会抛——`Cannot convert a Symbol value to a number`。这类值不可能出现在从宿主传过来的快照里，所以不修，但记录在此。）

### 12.75 第四轮：窗口级编号的残留（2026-11-19）

第三轮把 `label` / `aria-label` / minimap tick 改成每轮序号（§12.71 `PREFIX1`），但这轮发现**还有三处**在显示窗口级 `stepNo`，其中一处是我自己上一轮改出来的。

#### 已修

**1. 我上一轮给 minimap 加横向滚动，只解决了一半**（`MINIMAP1` 扩展）

加了 `overflow-x:auto` 之后滚动条**永远停在最左边**：

```
3600 站点，用户走到第 3500 站
活动 tick 在 x=17,500px 处，视口 1,200px  →  完全看不见当前位置
```

滚动条能滚，但没人替用户滚。补了跟随效果：活动 tick 变化时把 strip 滚到它。**只动自己的 `scrollLeft`**，不用 `scrollIntoView`——那会连带滚动外层祖先。

**2. 标头「当前 步骤 N」和卡片「步骤 M」是两个数字**（`PREFIX2`）

`currentStepNo` 取的是窗口级 `stepCounter`，而站点 label 早已改成每轮序号：

```
卡片写 "步骤 2"  ← turn 3 / step 2
标头写 "当前 步骤 1"  ← 窗口内的第 1 个步骤
```

同一条记录，两个数字。而且**加载更早历史后它自己会变**：

| 窗口 | 标头 |
|---|---|
| 2 轮历史 + 流式 | 当前 步骤 3 |
| 翻页到 10 轮历史 | 当前 步骤 11 |

修的时候第一次改错了：写成读 `st.turnStep`，但 `st` 是**原始累加器**，站点对象在几十行之后才构造，那时根本没有 `turnStep` 字段——静默回落到窗口级计数器。改成读 `piece.stepNum` 才对。

> 顺带发现**一条现有断言把 bug 写死了**：`if (liveTree.currentStepNo !== 1)`。那个 fixture 的步骤是 turn 3 / step 2，卡片写着「步骤 2」，而断言要求标头是 1——它固化的正是这个不一致。已改写并注明原因。

**3. 单步导出的标题也用窗口级编号**（`PREFIX3`）

```
`# 单步 · 步骤 2.4`   ← 那个站点的卡片写的是「步骤 2」
```

而且这个数字**取决于导出时恰好加载了多少历史**。改用 `turnStep`。

#### 顺手修正的一个假信号（`P1`）

性能守卫原来断言绝对墙钟：`best-of-9 < 250 ms`。这台机器上**同一份代码、同一份输入**实测 96 ms ~ 262 ms（3 倍波动），我这次就撞上了：一次没有任何退化的运行报 `6200 nodes took 256.9 ms best-of-9`。

查了同期 CPU 时间：**50 ms 最优 / 169 ms 最差**，墙钟的 3 倍波动里绝大部分是等待而不是计算。

改成断言**规模比值**（与机器无关）：

```
4,200 节点 → 8,400 节点，CPU 时间比值必须 < 3
线性 ≈ 2.0（实测 1.60 / 1.97）    平方 ≈ 4.0
```

实测：正常代码连跑 3 次全绿；注入人为 O(n²)（每个 assistant 节点扫一遍全部节点）→ 比值 **3.22**，捕获。

#### 编号来源审计（全部 6 处）

| 位置 | 来源 | 状态 |
|---|---|---|
| 站点 label | `piece.stepNum` | ✓ |
| 卡片轴标签 | `s.turnStep ?? s.stepNo` | ✓ |
| aria-label | `turnStep ?? stepNo` | ✓ |
| 标头 currentStepNo | `piece.stepNum` | ✓ 本轮修 |
| 单步导出标题 | `turnStep` | ✓ 本轮修 |
| 完整导出「步骤 N」 | `station.turnStep ?? stepNo` | ✓ |
| 锚点写入 | `turnStep` | ✓ §12.71 修 |
| minimap tick | `s.turnStep ?? s.stepNo` | ✓ §12.71 修 |

`stepNo` / `totalSteps` 保留为**内部序数**（React key 的兜底、`totalSteps` 字段），界面不再显示。

### 12.76 第五轮：我自己引入的 bug + 两个盲区（2026-11-19）

这一轮最值得记的是**两个守卫自己失效**，以及**我在修 bug 时引入了新 bug**。

#### 已修

**1. 切换会话时本地 UI 状态全部残留**（`SESSION1`）

宿主复用同一个组件实例打开另一个会话。所有本地状态都跟了过去：

- **回放位置**：`revealed` 被 clamp 到新会话的站点数，所以"上一个会话停在第 40 站"会让一个 5 站的新会话**直接显示成已回放到结尾**
- 搜索词、选中标签、跟随模式同样残留

slot 现在传 `sessionKey`，只在身份真变化时重置。宿主不提供时行为不变（向后兼容已用 SSR 验证）。

**2. 复制失败完全静默，而我的修法自己崩**（`COPY1`）

`copyText` 失败时 `if (!ok) return`——按钮毫无反应，用户以为没点生效，**实际粘贴出的是剪贴板里的旧内容**。`http://` 下 `navigator.clipboard` 根本不存在、`execCommand` 也可能拒绝，所以失败是常态而非异常。

改成三态（idle / ok / fail）。

> **我自己引入的 bug**：失败文案写成 `t("anchor.copyFailed")`，但 `CopyBtn` 是**模块级组件**，`t` 不在它的作用域里。这是 `ReferenceError`，**只在复制真正失败时抛**——SSR 测试走不到、所有现有守卫也碰不到。改成 prop 传入。
>
> 修完之后我一直以为守卫生效了，直到做变异测试才发现**第一个变异没被捕获**。原因是守卫的切片窗口用 `indexOf("});")` 找结尾，而它落在 `doCopy` 的 `setTimeout` 里——**只检查了组件的前半段**，含 `t(...)` 的渲染分支在窗口外。改成用下一个顶层声明定位。

**3. 失败态只有文字没有颜色**

`✗ 复制失败` 用和其他标签一样的灰色，读起来就是个普通标签。补 `data-fail` → `var(--dstv-err)`。

#### 这一轮的方法教训

| 问题 | 后果 |
|---|---|
| 守卫用固定字符数/最近符号切窗 | 窗口过短 → **变异测不出来**，守卫形同虚设 |
| 模块级组件里用外部闭包 | 只在罕见分支抛错，**SSR 和所有测试都覆盖不到** |
| 只改文案不改样式 | 状态可见但**不可辨识** |

三次都是同一个模式：**"改对了"和"验证到了"是两件事**。三次都是靠变异测试才发现守卫没在工作。

#### 顺手确认无问题的

| 检查 | 结果 |
|---|---|
| 模块级函数/组件用 `t(...)` 的作用域 | 3 个组件全绿：`MarkdownText` 不用 t，`CopyBtn` 用 prop，`TraceMapView` 从 props 拿 |
| 字典覆盖（双向） | 中/英各 172 键完全一致；代码引用 152 个键**无缺失**；模板形式 `evidence.${level}` 两个都能解析 |
| 字典里有、代码没引用 | 22 个，其中 5 个是真正的死键（`anchor.copiedLink` / `anchor.badInput` / `block.toolsAdded` / `block.toolsRemoved` / `block.toolsChanged`）——保留，成本为零且未来可能用到 |
| 事件监听器清理 | 4 处 `addEventListener` 全部有对应 `removeEventListener` / `clearInterval` |
| `promptTextDiff` 重复行 | 正确按前后缀裁剪（`[X]→[X,X]` 得 `+1 start=2`，不是"全变了"） |

### 12.77 第六轮：静默失败与焦点（2026-11-19）

这轮的主线是 **"操作失败了，但界面假装成功"**，以及它的近亲 **"操作成功了，但把用户的位置弄丢了"**。

#### 已修

**1. 整段 Markdown 导出复制失败也静默**（`COPY1` 扩展）

和 §12.76 的 CopyBtn 是**同一条缺陷的另一份拷贝**——修了一个没修另一个。用户点了「📋 Markdown」，以为整段轨迹已在剪贴板，实际什么都没写。

> 这是本轮最值得记的一条：**同一个 bug 在两处独立存在，修完第一处时我没去搜第二处**。所以守卫现在是分开写的两条断言——它们会独立退化。

**2. 「加载更早历史」失败被吞掉**（`LOADOLDER1`）

```js
.catch(() => undefined)
```

按钮转一圈又回来，时间线没长。用户看到的现象和**「已经没有更多历史了」完全一样**。离线、会话过期、宿主报错三种情况全都长得像"到底了"，于是用户会反复重试一个已经被拒绝的请求。

补了可见提示 + 并入**现有**的 live region（不新增第 4 个，`N2` 有全局上限）。

三个变异全部捕获：重新吞掉、只显示不给读屏、切换会话不清提示。

**3. legacy 复制把焦点弄丢**（`COPYFOCUS1`）

`navigator.clipboard` 在**普通 http:// 下根本不存在**，所以 textarea + `execCommand` 不是"老浏览器兜底"，而是常见路径。它做了：

```
ta.select()      ← 焦点进入临时 textarea
removeChild(ta)  ← 被聚焦的元素消失
                 → 焦点掉回 <body>，键盘/读屏用户被弹回文档开头
```

每复制一次弹一次。另外可编辑 textarea 被聚焦会在 **iOS 上唤起键盘**——弹出一个对着隐形输入框的键盘。

补 `readonly` + `aria-hidden` + `tabindex=-1` + 焦点恢复（`preventScroll`，否则恢复焦点会把时间线滚走）。

> 这个守卫是**行为级**的：用假 DOM 真的执行一遍 `copyText`，断言临时元素的属性、是否被移除、焦点是否回到原处。三个变异（去 readonly / 不恢复焦点 / 不清理元素）全部捕获。

#### 一个反复出现的模式

| 轮次 | 缺陷形态 |
|---|---|
| 12.76 | 复制失败静默 |
| 12.77 | 导出复制失败静默（**同一 bug 第二份**） |
| 12.77 | 加载历史失败静默 |
| 12.77 | 复制成功但焦点丢失 |

四次都属同一类：**成功路径被测试覆盖，失败路径被 `return` / `catch` 抹平**。现有 56 道守卫里，之前没有一道在检查"失败时用户看到什么"。

#### 顺带确认

```
copyText 在无 document/navigator 环境 → 回调 false，不抛
copyText legacy 路径属性齐全 → readonly ✓ aria-hidden ✓ tabindex ✓ 移除 ✓ 焦点恢复 ✓
```

### 12.78 第七轮：投影崩溃 + 守卫伪绿（2026-11-19）

这轮由两个独立审查 agent 交叉驱动，但它们**都在完成前失败了**（一个在写探针前、一个在汇总后半段），所以下面每一条都是我自己重新复现并做变异验证的。审查方给出的 D-1…D-12 里，我确认了 8 条、否证了 2 条、降级了 2 条，逐一记在后面。

#### 已修：投影层

**1. 一个坏字段让整张卡消失**（`TEXTCOERCE1`）

宿主契约把 `TurnErrorNode.message`、`CommandNode.args`、`compaction.summary` 都写成 `string`。契约是契约，不是保证——React 遇到对象直接抛：

```
Objects are not valid as a React child (found: object with keys {obj})
```

而这种抛异常发生在**渲染期**：`RenderBoundary` 能救浏览器里的卡片，但 `react-dom/server` 不支持边界，整视图一起没。实测 6 种形状（含数组里嵌对象）全部崩。

修法是在**投影处**加 `asText()`，不是在每个渲染点补 `String()`——补一百处也会漏。对象降级成 JSON 而不是 `[object Object]`：读者至少能看到到达了什么。

**2. `prompt.tools` 里一个 null 条目，整页工具目录消失**（`TOOLLIST1`）

`deriveTraceTree` 确实做了归一化，但它只检查**是不是数组**：

```js
Array.isArray(found.prompt.tools) ? found.prompt.tools : []
```

`[null]` 原样穿过。渲染时 `tools.map(t => t.name)` → `Cannot read properties of null (reading 'name')`。一个空洞带走了全部工具。

新增 `safeToolList()`：丢空洞与非对象、把三个要显示的字段强制成字符串、保持顺序。

**3. 请求页四处直接 `JSON.stringify`**（`REQJSON1`）

循环引用 / BigInt schema 会让请求页渲染抛 `TypeError`。改用 `safeJsonPreview`，缩进改成显式可选参数（别的调用方要的是单行）。

#### 已修：我上一轮引入的缺陷

**4. `safeJsonPreview` 把纯别名也标成 `[Circular]`**

上一轮我为了修循环引用，用了"全局 seen 集合"。它把**任何出现两次的对象**都标成 `[Circular]`：

```
{a: shared, b: shared}       → b: "[Circular]"     ← 合法别名被隐藏
仅别名（无 BigInt）           → [{n:1},{n:1}]       ← 因为走的是 plain 快路径，看不出来
```

也就是说：**只要 payload 里另有一个 BigInt 或真循环，所有合法别名就一起被标脏**。这正是我上一轮注释里声称要避免的事，而且守卫只单独测了别名、没和 BigInt 组合，所以全绿。

改成沿 holders 链判断"是不是自己的祖先"。中途试过 push/pop 栈，**不成立**——replacer 不被告知何时离开某个值，永远不会 pop。验证：

```
别名 + BigInt → b: {"n":1}    ✓
循环 + 别名   → cyc.self: "[Circular]", a/b 正常  ✓
自引用数组    → [1,"[Circular]"]  ✓
```

#### 已修：异步越界（两个都是"没人看着了还在干活"）

**5. 锚点搜索能活过面板**（`ANCHORLIFE1`）

最多 40 页。判据是 `stationsRef.current` 的**数组身份**——组件卸载后这个 ref 冻结在最后一帧，于是"投影变了吗"永远看不到变化：内层 12 次退避（20ms→250ms）跑满，外层 `loadOlder()` 仍在报告增长，继续下一页。给一个已经没人看的会话翻历史。

加 `aliveRef`，在两处 `await` 之后各查一次，并把检查放进**两个入口共用的包装器**（写在各自的 `.then` 里会漏掉一条路径）。

**6. 深链落地后每个新站点都把用户拽回锚点**（`ANCHORDEDUPE1`）

成功落点会把锚点镜像进 URL，而 effect 依赖 `[anchorToken, N]`。于是流式会话每来一个站点就重跑一次，重新 `setRevealed(锚点)` 并停掉回放——深链用户根本没法在时间轴上走开。

修的时候第一次改错了：我直接把 `N` 从依赖里删了。那会让**早到的深链永远落不了地**（锚点在 stations 还是空的时候就到了，全靠 N 增长重试）。正确做法是记住"已落地"的 token：

```js
void anchorApplyGuarded(wanted).then((ok) => {
  if (ok) appliedAnchorRef.current = anchorToken;   // 只在成功时记录
```

失败不进记忆，所以重试仍然有效。守卫同时断言两件事：去重存在、且记录发生在成功之后。

#### 已修：前插历史后身份漂移

**7. 合成站点的 id 含窗口级计数**（`SYNTHID1`）

```js
id: `sx${turn}-${stepNum}-${stepCounter}`   // stepCounter 是窗口内连续计数
```

实测同一份数据：

```
只加载 6–8 轮：  sx9-1    stepNo 4
前插 1–5 轮后：  sx9-1    stepNo 9     ← 旧写法 id 会变
```

id 一变，选择修复的 `findIndex` 返回 -1，详情面板**静默**显示同一位置上的另一条记录。改成只用 `turn` + 每轮 `stepNum`，重复时加后缀。

#### 已修：五处守卫是假绿

这轮最有价值的部分。以下每一条都用变异证明过"删掉代码仍然全绿"：

| 守卫 | 伪绿方式 | 现在断言什么 |
|---|---|---|
| `Z2` / `SEC1` | 用 `React.createElement` 冒充 `jsx`——第三个参数 key 变成 children，渲染出 **294 字符骨架**仍通过 | 真 `react/jsx-runtime`；非空快照必须出现站点卡片 |
| `COPY1` | `failLabel` 写在注释里即可满足 | 失败分支表达式本身 `✗ ${failLabel` |
| `SESSION1` | 在比较后插一句无条件 `return;`，5 个 token 全在源码里 | 第一个 reset 之前不得有 return |
| `P4` | `void 0; /* setPlayheadLeft(docLeft) */` | `if (Number.isFinite(docLeft)) setPlayheadLeft(docLeft);` |
| `I18N2` | 英文窗口 `enS + 20000` 越过表尾 1.1 万字符 | 与中文侧用同样的定界 |

#### 一处否证

审查方怀疑 `<details open={...}>` 是受控/非受控混用。**不成立**：React 只在 prop 变化时写 DOM 属性，常量 `open: false` 在用户手动展开后不会被重渲染覆盖回去。真正会变的是 `open: i === messages.length - 1` 配合下标 key——那属于"前插后 DOM 状态错位"，另记。

#### 未验证（诚实记录）

- **没有跑真实浏览器**：所有渲染都是 `react-dom/server`，没有 effect，所以 scroll / measure / focus / clipboard / interval 的运行时行为**没有任何证据**。`ANCHORLIFE1` 的守卫是源码级 + 循环结构检查，不是运行时。
- **`sessionKey` 重置可能是死代码**：审查方的源码推断是宿主按会话代际重挂载（`key=sessionGenerationKeyOf`），若成立则 `prev !== sessionKey` 分支永不进。我**没有**验证这一点，因此**没有**删这段 effect——它是有害还是无害取决于宿主实现，删掉才是赌。
- **`client.js` 仍未拆分、真机响应式未复测、npm 未发布**（用户明确暂不发布）。

### 12.79 第八至十轮：边界卡死、定时器互踩、Markdown 吞字、逐字校验（2026-11-19）

§12.78 之后继续按"先复现、再修、再变异"推进。以下每条都有可执行证据。

#### 边界状态会粘住（`BOUNDARYKEY1`）

React 的错误边界会保留 `err` 直到卸载或手动重试。站点卡片用 `card${s.id}` 做 key，换卡片自动清；但详情面板只有一个，用了固定 key `"dBodySafe"`：

1. 站点 A 的数据让 `renderDetailBody` 抛异常 → 边界显示「渲染失败 + 重试」；
2. 用户点站点 B（完全正常）；
3. 面板**仍然**显示错误，只有手动点重试才恢复。

切页签同理（`showTab` 也不在 key 里）。改成 `dBodySafe:${id}:${showTab}`。

#### 反馈定时器互相踩（`TIMER1`）

复制/导出的反馈各有一个 1.4s / 1.6s 的 `setTimeout`，每次点击都**新起一个不取消旧的**。1.4 秒内点第二次，第一次的定时器先到，把第二次刚设的 `ok`/`fail` 清成 `idle`——按钮变回原样，看起来像第二次点击没生效。改成定时器存 ref、先 `clearTimeout`、卸载时清理。

#### Markdown：两处"吞字"

**`[](https://x)` 会吞掉它和下一个链接之间的正文**（`MD3`）

扫描器取的是"严格在 `i+1` 之后"的 `]`，正好落在 `i+1` 的那个被跳过。后果不是只丢这一个链接：

```
输入：[](http://x) 见 [说明](http://y)
修复前：一个链接，文字 "](http://x) 见 [说明"，href = http://y
修复后：链接 http://x | 文字 " 见 " | 链接 说明
```

中间的正文被吸进了链接标签。顺带：空 label 会渲染成不可见不可点的 `<a></a>`，改为显示目标地址。

**表格里的 `\|` 被当列分隔符**（`MD4`）

`\|` 是表格里放字面竖线的唯一写法。按每个 `|` 切分把一个单元格切成两格：

```
| a \| b | c |   →  ["a \", "b", "c"]   三列，后面每格左移一列
```

#### `role="listbox"` 里的装饰节点（`ARIA4`）

listbox 只允许 `option`（或 `group`）子元素。空闲带是纯装饰——站点自己的 aria-label 已经带了时间——但没加 `aria-hidden`，读屏把它当成一个条目，在两个站点之间念出「⏸ 空闲 5.0 分钟」。旁边的播放头早就 hidden 了，这个漏了。

#### 逐字输入锚点闪 8 次错（`ANCHORTYPE1`）

`anchorToken` 含 `anchorInput`，所以每个按键后都跑一次完整 `anchorApply`：

```
输入 "t"         → 解析失败 → setAnchorNote(anchor.bad)
...
输入 "tvp1:t2s1" → 解析成功
```

8 次红色告警。"更糟的是半截输入可能恰好合法"——输入 `tvp1:e2` 想打成 `tvp1:e20`，第 7 个字符就已经解析成功并跳走了。输入的锚点属于 Enter 处理器。

#### 这轮我自己写错两次守卫

`ANCHORTYPE1` 第一版从文件里第一个 `if (ev.key === "Enter")` 开始扫——那是搜索框的——一路扫过 1.8 万字符，**删掉整个 typed jump 仍然通过**。第二版改成从 `anchorApplyGuarded(wanted).then(` 往前扫，但效果器里也有同样一次调用，命中的是效果器。最终锚定 `const wanted = anchorInput.trim();` 向前看。

同一模式在 `TOOLLIST1` 也出现过：变异没有真正改变行为（`if (raw === null) continue;` 只丢 null，`undefined` 仍会抛），守卫照旧通过——我先是误判为守卫失效，实测才发现变异本身无效。**变异必须改变行为，否则证明的是变异无效，不是守卫有效。**

#### 未验证（沿用 §12.78）

- 仍然**没有真实浏览器**。`ARIA4` 用的是 `react-dom/server` + 真 jsx runtime，验证的是输出 HTML 里的 `aria-hidden`，不是读屏软件的实际播报。
- `TIMER1` 的行为断言是复刻调度逻辑，不是真的操作组件。
- `client.js` 拆分、真机响应式、npm 发布仍未动（用户明确暂不发布）。

### 12.80 第十一、十二轮：页签粘连、minimap 的 200 个 Tab 停靠点、请求页行串位（2026-11-19）

#### 请求页签会"记住"一个不存在的页（`TABLATCH1`）

`showTab` 有一层回落：

```js
const showTab = tab === "request" && canRequest ? "request" : "detail";
```

所以在一个没有 request 的站点上点「请求」按钮，画面不动——看起来按钮无效，符合预期。但 `tab` state **已经写成 `"request"`** 了。用户接着用 `→` 或点 minimap 走到一个有 request 的站点，面板自己跳到请求页，没有任何人按过任何东西。

`r` 快捷键一直有 `canRequest` 保护；这个按钮没有。

#### minimap 是 200 个 Tab 停靠点（`MINITAB1`）

minimap 是**同一批站点的第二个导航入口**，时间轴本身已经用了 roving tabindex。但每个刻度都是普通 `<button>`。实测渲染 200 个站点：

```
可 Tab 聚焦元素: 215
其中 minimap 刻度: 200
```

长会话按 3,600 站点算是约 3,600 个停靠点——键盘用户要一路 Tab 穿过整条 strip 才能到达下面的面板，而这条 strip 唯一的作用是"跳到某个站点"。

改成与时间轴一致的 roving tabindex 后：**215 → 16**。

修的时候我第一次写成 `i === R - 1 ? 0 : -1`，overview 态（`revealed === null`）下**一个都不可 Tab**——整条 strip 从键盘上彻底消失。这是相反的失败，同样错。最终规则与站点列表一致：当前选中的那个，否则第一个。守卫因此断言的是"恰好 1 个"，不是"少于 N 个"。

#### 请求页的行会串（`MSGKEY1`）

消息列表在站点窗口向前增长时重建，而历史是**前插**的，所以 `index 0` 不再是原来那条消息。行却按下标做 key：

```
只有 6-10 时：U6 在 index 0
前插 1-5 后： U6 到了 index 5
              旧 key  m0 → m5        同一个 DOM 节点换了内容
```

React 复用 DOM 节点 → 用户展开的那一行显示的是另一条消息的正文；而 `open: i === messages.length - 1` 也按下标算，所以新变成最后一行的自己展开了。

`reconstructMessages` 现在给每条消息带上 `seq`（持久记录号），键改成 `m<seq>-<role>`。

**这是同一类缺陷的第三次**：合成站点 id 含窗口计数（§12.78 SYNTHID1）、选择修复按下标（更早）、请求页按下标做 key。前插历史 = 所有"按下标"的东西都会失准。区别只是前两次是选择丢失，这次是 DOM 状态错位。

#### 顺手修的

`usedStationIds` 声明掉了缩进（顶格写），语义没问题但下一行 `let pendingUser = []` 会让人误读作用域。

#### 未验证（沿用前几轮）

- 仍无真实浏览器。`MINITAB1` 数的是 `react-dom/server` 输出里的 `tabindex` 属性，不是真的按 Tab 键走一遍。
- `MSGKEY1` 验证的是 key 字符串的稳定性，不是真实的 DOM 复用行为（那需要真实 React 协调过程）。
- `client.js` 拆分、真机响应式、npm 发布仍未动。

### 12.81 第十三轮：宿主吞掉的失败，插件读成了成功（2026-11-20）

这轮第一次真正去读宿主源码，而不是只看插件的假设。结论是：**上一轮我"修好"的那个 catch 分支，根本到不了。**

#### 事实

`dsh-api-session-controller/src/client/sessions/session.ts:432`：

```js
async loadOlder(options) {
  const request = this.prepareOlder()
  await request?.promise          // ← 内部 try/catch，从不 reject
  ...
}

// prepareOlder 内部：
request.promise = (async () => {
  try {
    await events.prepend(...)
    ...
  } catch (error) {
    request.page = null
    this.historyLoadStatus = 'error'   // ← 只翻状态
    ...
  }
})()
```

合同文档也这么写：*"failures and no progress set snapshot.historyLoadStatus to error"*。**它不 reject。**

#### 插件的错误推断

```js
loadOlder: async () => {
  const before = session.getSnapshot();
  await session.loadOlder();
  return session.getSnapshot() !== before;   // ← 判"有没有进展"
}
```

`getSnapshot()` 是缓存引用，但 `markDirty()` 之后下次调用必然重建（`notifier.ensureFresh()`）。**失败页也 markDirty**，所以也返回新对象。实测复刻宿主契约：

```
=== 成功翻页 ===   moved: true   ✓
=== 失败翻页 ===   宿主 loadOlder 是否 reject: false
                   包装器返回 moved: true   ← 失败被当成"有进展"
```

#### 两个真实后果

**1. 失败提示是死代码。** 视图里：

```js
.catch(() => setOlderNote(t("action.loadOlderFailed")))
```

`loadOlder` 从不 reject，这个 catch 永远不触发。用户在断网/会话过期时点「载入更早历史」，按钮转一圈转回来，什么都没说。

而这个 catch 分支正是 §12.77 `LOADOLDER1` 那轮我加的东西——我当时的守卫只断言"`.catch` 里调用了 setOlderNote"，没断言"这个 catch 能被进入"。**又一次伪绿，而且是我自己写的。**

**2. 锚点翻页失败会重试 40 次。** 循环判据：

```js
if (stationsRef.current.length === before && moved !== true) break;  // no progress
```

失败页返回 `moved = true`，所以这条 break 永远不成立，最多重复 40 次注定失败的请求。

#### 修法

读宿主的状态，不猜：

```js
const after = session.getSnapshot();
const failed = after.historyLoadStatus === "error" && before.historyLoadStatus !== "error";
if (failed) throw new Error("loadOlder failed");
return after !== before;
```

状态从非 error 变成 error = 这一页失败了。用 `before !== "error"` 而不是裸比较，是为了不把上一页遗留的 error 状态重复计入。

#### 教训

前十二轮我一直在插件内部找问题，这一轮去读宿主源码就发现了一条。**"插件的假设"和"宿主的实现"之间是没有类型检查的边界**，而这条边界上已经藏了一个死分支。

值得记的是：我上一轮加那个 catch 时，守卫是"源码里有没有这个调用"——和 `COPY1`、`P4`、`SESSION1` 是同一类伪绿。真正该问的是"这个分支在真实宿主下能不能被进入"，而回答它需要读宿主。

#### 未验证

- 宿主源码读的是 `src/`（TypeScript 源），运行时跑的是 `lib/`。我确认过行为一致（`lib` 是编译产物，逻辑未变），但没有在真实运行环境里注入一次翻页失败来验证。
- 仍未跑真实浏览器。

### 12.82 第十四、十五轮：提示写着 Tab 键、导出比屏幕少（2026-11-20）

#### 键盘提示写着 ⇤⇥，实际绑的是 PgUp/PgDn（`HINT1`）

header 的提示文案是「⇤⇥ 跳轮次」。`⇤` / `⇥` 是键盘上印 Tab / Shift+Tab 的那个符号。用户照着按 Tab，焦点在面板里移动，什么都没发生——看起来快捷键坏了。

实际绑定是 `PageUp` / `PageDown`。改成写明 `PgUp PgDn`。

守卫断言三件事：提示里不得出现 ⇤/⇥（中英两侧）、必须写明 PgUp/PgDn、这些键确实被绑定。第三个断言是关键——不然把提示改成随便一个键也能过。

#### 导出比屏幕上看到的更少（`EXPORTCODE1`）

详情面板里：

| 站点 | 面板显示 | 导出显示 |
|---|---|---|
| error | label + message + **code** | label + message |
| retry | label + message + **#2/5 · provider · code · retryState** | label + message |

于是"复制这一步"得到的文本比它来源的屏幕**严格更差**。而"第几次重试失败、错误码是什么"恰恰是用户粘进 bug 报告的东西。

补上后：

```
### ✗ node.error `ERRCODE`
### ↻ node.retry (#2/5 · provider · code: X · state)
```

#### 一个我自己造出来的假缺陷

第一版 fixture 我写成：

```js
{ kind: "turn-error", error: { name: "ERRMARK", message: "ERRMSGMARK" } }
```

但契约里是 `n.message`，不是 `n.error.message`。于是导出里当然没有 ERRMARK——**是我的数据造错了，不是产品缺陷**。用宿主的真实字段名重测后，只有 `code` 这一类是真的缺。

这已经是这几轮里第三次"先怀疑产品、后发现是自己的探针错了"（前两次是 `TOOLLIST1` 的无效变异、`ANCHORTYPE1` 的错误扫描起点）。记录在这里提醒自己：**报缺陷之前先确认 fixture 是合法的**。

#### 一次自我否决的修复

我一度"修"了请求页的 `open: i === messages.length - 1`——理由是前插历史后这个 prop 会翻。写完后实测：

```
=== 场景 A：前插（loadOlder）===
  前: U6 U7 U8 U9 [U10]
  后: U1 U2 U3 U4 U5 U6 U7 U8 U9 [U10]
  最后一条是否同一条: ✓ 是 → open 不翻
```

**前插不会改变"最后一条是谁"**，所以那个 prop 根本不会翻。我推断的场景不存在，改动被 `git checkout` 撤销了。真正会翻的只有追加（流式），而那时"最后一条"确实应该展开——是正确行为。

#### 未验证

- 仍未跑真实浏览器。
- `EXPORTCODE1` 验证的是 Markdown 字符串内容，不是用户真的点了导出按钮。

### 12.83 第十六轮：打开标签页后按 → 什么都没发生（2026-11-20）

#### 现象

提示文案写的是「← → 逐站」。用户打开标签页，看到完整轨迹，按 →。

**没有任何反应。**

#### 原因

`revealed` 在概览态是 `null`（全部展开、无选中），此时：

```js
const R = revealed === null ? N : Math.min(Math.max(1, revealed), N);
```

所以概览态下 `R === N`。两个方向因此判据完全不同：

```js
const stepPrev = () => { ...; if (R > 1) setRevealed(R - 1); };          // R=N → 跳到 N-1
const stepNext = () => { ...; if (R < N) setRevealed(R + 1);
                             else setRevealed(null); };                   // R=N → null → 仍是 null
```

实测 N=5：

| 按键 | 起点 | 结果 |
|---|---|---|
| → | overview | overview — **完全没反应** |
| ← | overview | 第 4 站 — 悄悄跳过最新那一站 |

**→ 在任何会话里都是死的**，而它是新读者第一件会按的键。← 则跳过了第 N 站：用户在概览态想往回看，得到的却是"倒数第二站"，最新那一站永远看不到。

这个缺陷从回放功能存在那天就在，之前的测试全都从"已在逐站状态"开始，所以没碰到。

#### 修法

把概览态理解成"已经在末尾之后"：

```js
const stepPrev = () => {
	if (revealed === null) { if (N > 0) setRevealed(N); return; }   // 从最后一站开始
	if (R > 1) setRevealed(R - 1);
};
const stepNext = () => {
	if (revealed === null) { if (N > 0) setRevealed(1); return; }   // 从第一站重新开始
	if (R < N) setRevealed(R + 1);
	else setRevealed(null);
};
```

`→` 从第 1 站开始，与播放按钮的"从头播"语义一致。

#### 守卫怎么写的

这次没有断言关键词，而是**把真实函数体从 `lib/client.js` 里抽出来执行**：

```js
const body = grab("stepNext");                  // 大括号配平切片
const box = { hit: "NONE" };
new Function("N","R","revealed","setRevealed","setPlaying","setFollow",
  body + "\nstepNext();")(N, R, revealed, v => { box.hit = v; }, ...);
```

然后断言：overview 下 → 必须落 1、← 必须落 N（三种 N 值都测），中段 →/← 的步长不许变，末尾 → 回 overview，开头 ← 不动。

三个变异全部变红：

| 变异 | 结果 |
|---|---|
| 还原旧 `stepNext` | `→ stayed in overview (setRevealed(null))` |
| 还原旧 `stepPrev` | `← from overview must land on the last station (1), got NONE` |
| 中段步长改成 +2 | `→ stopped working inside the timeline` |

第三个变异是故意加的——只测 overview 的话，把 `R + 1` 写成 `R + 2` 照样绿。

#### 为什么之前没发现

所有导航相关的测试都从"已经选了一个站"的状态起步。概览态是**初始状态**，恰恰是最常被看到、却最少被测试覆盖的那个。这和 §12.80 的 minimap（overview 下全 -1 会让整条 strip 从键盘消失）是同一类盲区：**初始态和选中态是两套行为，只测一套就等于没测**。

#### 未验证

- 仍未跑真实浏览器。这里验证的是状态机（纯函数体 + 注入的 setter），不是真的按了方向键。

### 12.84 第十七轮：seq 是 BigInt/Symbol 时整个视图崩掉（2026-11-20）

#### 这是最早发现、最晚修的一条

这个缺陷在第六轮做主机恶意输入 fuzz 时就记下了，一直挂着：*"`deriveTraceTree` throws on `seq`/`step` = BigInt or Symbol — not yet fixed."* 每轮都在处理别的东西，它就一直躺在待办里。

#### 为什么它比看起来严重

`seq` 不是普通字段，它是整个投影的**排序键、比较键和 id 来源**：

```js
const nodes = safeList(snap?.eventNodes).sort((a, b) => a.seq - b.seq);   // 排序
if (st.seq > n.seq) st.seq = n.seq;                                        // 比较
const baseId = `u${n.seq}`;                                                // 模板字符串
```

JS 对 Symbol 在这三处**全都抛**：

| 表达式 | 结果 |
|---|---|
| `Symbol - number` | `TypeError: Cannot convert a Symbol value to a number` |
| `Symbol > number` | 同上 |
| `` `${Symbol}` `` | `TypeError: Cannot convert a Symbol value to a string` |

BigInt 更阴：`5n - 3n` 得 `2n`，但 `2n - 1` **混合运算直接抛**，所以两个 BigInt 节点的 sort 能过，一个 BigInt 加一个 number 就炸。

一份被截断或手工改过的日志因此让**整个视图拒绝渲染**。而这个工具的全部承诺是"日志记了什么就展示什么"——包括它坏了这件事。崩掉等于违背了它存在的理由。

#### 修法

在投影入口把 `seq` 一次性归一到 number：

```js
function seqOf(v) {
	if (Number.isSafeInteger(v)) return v;
	if (typeof v === "bigint") { const n = Number(v); return Number.isSafeInteger(n) ? n : null; }
	return null;
}
```

BigInt 在安全范围内保留（`5n` → `5`），超范围与 Symbol / 对象 / 字符串一律归一为 `null`，交给下游的"合成站点"逻辑处理。

两个细节：

**只在需要时复制。** 正常快照一个节点都不用修，不能为此付一次全量 map：

```js
for (const n of rawNodes) {
	if (!Number.isSafeInteger(n.seq)) { nodes = rawNodes.map(...); break; }
}
```

实测 600 节点 fold 中位 **6.26 ms**，未回归。

**复制，不原地改写。** 宿主快照对象与其他视图共享，改它的 `seq` 会污染别的消费者。

#### 守卫里我犯的错

排序断言第一版写成 `[1, 2, 3]` → 期望 `u1,u2,u3`。变异测试时把排序换成 `String(a.seq).localeCompare(...)` 却是**绿的**——因为 `"1" < "2" < "3"`，字典序和数值序在这个输入上结果一样。

改成 `[30, 2, 10]`：

```
数值排序 → u2,u10,u30   ✓ 期望
字典排序 → u10,u2,u30   ✓ 会变红
```

**又是"变异通过不是防线，是探针错了"**。这是本轮第二次（第一次是"非破坏性"断言只用正常 seq 测，原地改写也能过；改成用 Symbol 节点测才红）。

#### 剩下的

`step` 字段如果用 Symbol 仍可能有问题，但我没测到实际路径——`step` 不参与全局 sort，只在 `st.steps.set(step, st)` 当 Map 键用，Symbol 当键是合法的。**未验证，如实记录。**

#### 未验证

- 仍未跑真实浏览器。
- 归一化后所有恶意 seq 都变成 `null`，多个这样的节点靠 `-2`、`-3` 后缀区分。id 唯一性断言过了，但**排序稳定性**（`null` 之间的相对顺序）依赖 `sort` 的实现细节，未单独验证。

### 12.85 第十七轮补：`step` 也崩、fuzz 池太温和（2026-11-20）

#### `step` 是同一个坑

修完 `seq` 我接着测了同类字段，`step` 也一样：

```
step = Symbol  →  TypeError: Cannot convert a Symbol value to a number
step = BigInt 3n  →  ✓（能过）
```

`src/30-helpers.js` 里有三处直接 `Number(x.step)`（assistant 消息、tool-result、partial 三条路径）。抽出 `stepOf()`：Symbol 归一为 NaN，其余走 `Number`，再 `Math.trunc` 并夹到 `>= 1`，与原语义（`|| 1`）一致但对所有输入全域。

| step 输入 | turnStep |
|---|---|
| `Symbol` | 1 |
| `3n` | 3 |
| `2.7` | 2 |
| `-5` / `0` / `NaN` / `{}` | 1 |
| `"7"` | 7 |

#### fuzz 池太温和，抓不到自己该抓的 bug

第六轮那套 600 轮 fuzz 只喂 JSON 可表示的值——`JSON.stringify` 会直接丢掉 Symbol 和 BigInt，所以那两种类型**从来没进过池子**，而两个真崩溃恰好都藏在那里。

把不可序列化类型加进去重跑 1000 轮，0 失败。看起来很好。但做变异测试时：

```
变异 step → HOSTILEFIELDS1 0/300 通过   ← 探针没反应
```

原因是通用池里有 22 种值，Symbol 落进 `step` 的概率约 1/700 节点，300 轮 × 平均 4.5 个节点根本不够。

三条修正：

1. **数值字段单独一个池**（`seq`/`time`/`turn`/`step`/`callTime`），Symbol 与 BigInt 权重拉到 0.45；
2. **每轮强制 `list[0].kind = "assistant"`**，保证读 `step` 的那条分支一定跑到；
3. 其余字段保持通用池。

重测：

| 变异 | 结果 |
|---|---|
| `step` 改回 `Number` 直转 | HOSTILEFIELDS1 **19/300** 红 |
| 去掉 `seq` 归一化 | HOSTILEFIELDS1 **80/300** 红（BigInt 混算） |

#### 同上一次的同一个教训

**变异不红，不是防线在，是探针不够狠。**

这已经是第三次：

1. `TOOLLIST1` 的**变异本身无效**（`raw === null` 仍放过 `undefined`）；
2. `SEQCOERCE1` 用 `[1,2,3]` 排序，**字典序和数值序结果相同**；
3. `HOSTILEFIELDS1` 池子太温和，**恶意值落不到目标字段**。

三次都表现成"变异没红"，三次的原因都是我写的东西不够狠。所以流程该改成：**变异不红时，先假设探针有问题，再假设防线有问题。**

#### 仍未验证

- `step` 修了 `assistant` / `tool-result` / `partial` 三处，其他读 `step` 的地方（若有）未逐一排查。
- 仍未跑真实浏览器。

### 12.86 第十八轮：一个按了必然没反应的按钮（2026-11-20）

#### `hasMore` 和 `loadOlder` 是两件事

`hasMore` 是**会话**的属性，只说明历史还有更多；它不说明这个视图拿到了取它的手段。而 `loadOlder` 来自 slot 的 `inject`：

```js
inject: (sessionId) => {
    const session = ctx.sessions.binding(sessionId)?.session;
    if (session === void 0) return {};        // ← 这里 loadOlder 就没了
    return { sessionKey, loadOlder: ... };
}
```

所以存在一个真实可达的状态：`hasMore === true` 而 `loadOlder` 不存在。此时：

```js
const doLoadOlder = () => {
    if (typeof loadOlder !== "function" || olderBusy === true || loadingOlder) return;
```

按钮渲染成**可点**状态，按下后这行静默退出。实测渲染：

| loadOlder | 载入更早历史按钮 |
|---|---|
| 函数 | 有（可点）✓ |
| undefined | 有（可点）❌ |
| null / "nope" | 有（可点）❌ |

看起来能点、实际必然无效的控件，比没有控件更糟——用户会怀疑是"没反应"，而不是"没有这个功能"。

同一类洞还有第二处：搜索范围提示是个 `<button>`，tooltip 写「点这里可以加载更早历史」，无 loader 时它 `disabled`——承诺了做不到的事。改成 `span`（保留警告文本，去掉交互承诺）。

#### 两个测试卫生问题

**1. 空断言。** 我给范围提示写的断言是"渲染出来的 HTML 里不得出现 `<button class=dstv_scope`"。但静态渲染时 `query` 是空串，`searching` 为假，**整块 markup 根本不存在**，`indexOf` 在空串上返回 -1，永远通过。这种断言比没有更糟——它给了守卫一个假的存在感。

改成检查分支结构（无 loader 分支必须是 `span`），变异才变红。

**2. 变异没应用成功，我却差点读成"守卫没抓住"。** 修的时候 python 三引号转义写坏了，`assert s.count(old)==1` 抛 AssertionError，但那次运行恰好还没走到守卫。看清"是断言失败还是守卫失败"再下结论，否则会得出错误的"防线有效"。

#### 未验证

- 仍未跑真实浏览器。
- `canPage` 在 `inject` 返回 `{}` 的那条真实路径上是否真的发生，我没有在运行中的插件里复现（需要会话绑定消失的时刻），只有源码推断。

### 12.87 第十八、十九轮：必然无效的按钮、搜索说"1/3"却不在第 1 个（2026-11-20）

#### 一个按了必然没反应的按钮（`NOPAGER1`）

`hasMore` 是**会话**的属性，只说明历史还有更多；它不说明这个视图拿到了取它的手段。而 `loadOlder` 来自 slot 的 `inject`，会话绑定消失时返回 `{}`：

```js
inject: (sessionId) => {
    const session = ctx.sessions.binding(sessionId)?.session;
    if (session === void 0) return {};        // ← loadOlder 就没了
```

此时按钮仍然渲染成**可点**，按下后 `doLoadOlder` 第一行 `return` 静默退出。实测：

| loadOlder | 载入更早历史按钮 |
|---|---|
| 函数 | 有（可点）✓ |
| undefined / null / "nope" | 有（可点）❌ |

同一个洞第二处：搜索范围提示是 `<button>`，tooltip 写「点这里可以加载更早历史」，无 loader 时 `disabled`——承诺了做不到的事。

修法：`canPage` 决定两处 paging 控件的 `disabled`；范围提示无 loader 时降级为 `span`（保留警告，去掉交互承诺）。

#### 搜索说"1/3"，但视图没动，按 ↓ 跳到第 2 个（`MATCHSTART1`）

`matchPtr` 初始为 0。刚打完查询：

```
计数器显示 1/3      ← 声称"当前在第 1 个命中"
视图实际位置        没动（输入时不调用 seek）
```

再按 ↓：`base = min(0, 2) = 0` → `next = 1` → 跳到**第二个**命中。第 1 个被跳过，只能靠绕一圈才看得到，而绕回来时计数器才第一次真的显示 1/3。

修法：`matchPtr` 初始 `-1`（"没有当前命中"），`gotoMatch` 对 -1 走环形两端，计数器在 -1 时显示「–/3 命中」而不是编造位置。

#### 旧守卫误报成回归

`X1-n` 断言的是字面表达式：

```js
if (!/const base = Math\.min\(matchPtr, matches\.length - 1\)/.test(srcN)) throw ...
```

我一改实现它就报"matchPtr 不再被 clamp"——**但那不是回归**，只是断言写得太具体。改成执行真实函数体：

```js
new Function("dir","matchPtr","matches","setMatchPtr","seek", grabGm + "\ngotoMatch(dir);")(...)
```

这正是 §12.83 `NAVOVERVIEW1` 用过的办法。**断言行为，不要断言写法。**

#### 又一次空断言

范围提示那条断言第一版是"渲染 HTML 里不得有 `<button class=dstv_scope`"。但静态渲染时 `query` 是空串、`searching` 为假，**整块 markup 根本不存在**，`indexOf` 在空串上返回 -1，永远通过。改成检查分支结构才变红。

同类第二次（第一次是 §12.85 的 fuzz 池太温和）。**"永远通过"的断言比没有断言更糟**，因为它给了守卫一个假的存在感。

#### 未验证

- `inject` 返回 `{}` 的那条路径是**源码推断**，没有在运行中的插件里复现（需要会话绑定消失的时刻）。
- 仍未跑真实浏览器。

### 12.88 第二十轮：日志里有、但对不上步骤的请求被静默丢弃（2026-11-20）

#### 三张通行证，请求一张都没有

未知**节点**类型是有出口的：变成可见的 `unknown` 站点，头部再挂一个「⚠ N 个无法识别的节点类型」漂移提示。请求没有这个待遇。

`requests` 按 `${turn}:${step}` 建索引、在建站点时挂上去：

```js
requestsByStep.set(`${r.turn}:${r.step}`, { req: r, prompt });
...
const key = `${e.turn}:${piece.stepNum}`;
const found = requestsByStep.get(key);
```

没被 `get` 到的键就再也没人看。三类请求因此彻底消失：

| 情况 | 后果 |
|---|---|
| 步骤不存在（请求失败/中断，没产出消息） | 无站点、无提示 |
| `purpose` 本版本不认识（契约漂移） | 无站点、无提示 |
| 没有 `turn`（连键都建不出来） | 无站点、无提示 |

而 `contract.ok` 仍然是 `true`。

被丢掉的恰恰是"这次请求为什么没产出消息"的证据——一个"请求失败"的记录，正好是最该被看到的那条。

#### 修法：计数，不伪造

不新建站点类型（那会牵连锚点、导出、键盘、样式），只做两件事：

1. fold 里累计 `unplaceableRequests`，并用 `consumedRequestKeys` 记录真正被用掉的键，剩下的算 `unplacedRequests`；
2. 头部挂一个 ⚠ 芯片「有 N 个请求没有对应步骤」，tip 说明是哪几种情况。

实测（挂真实渲染）：

| 输入 | `unplacedRequests` | 头部 |
|---|---|---|
| 全都能对上 | 0 | 无 |
| turn 9 的孤儿 | 1 | ⚠ |
| 未知 purpose | 1 | ⚠ |
| 缺 turn | 1 | ⚠ |
| `[null, null]` | 0 | 无（`safeList` 已滤掉 null） |

#### 我又踩的一次

守卫里写了 `srcAll.indexOf(...)`，但 `srcAll` 从没定义。抛的是裸 `ReferenceError`，进程直接崩，输出只有栈、没有 `UNPLACEDREQ1` 字样。这和 §12.85 那次"变异没红"是同一类陷阱：**看不到守卫名就想下结论，会得出错误结论。**

现在的规矩：守卫里每个 `new Error` 之前，所有变量都必须已在同一块内定义；读文件也在块内读。

#### 未验证

- "请求失败/中断导致没有 assistant 节点"这条真实路径，是用构造快照模拟的，没有在真实会话日志里确认过。
- 同一 `turn:step` 的重复请求仍是后写覆盖（Map 语义），重复的那条不计入 `unplacedRequests`。**这是已知的不完整。**
- 仍未跑真实浏览器。

### 12.89 第二十轮补：导出的 Markdown 不写"这份日志有问题"，屏幕却在报警（2026-11-20）

#### 和第十二轮同一个形状

第十二轮修过"面板显示错误 `code`、导出把它丢了"。这轮又撞见同一类：

面板头部会就"日志有问题"报警四类——`malformed`（快照形状坏了）、`drift`（未知节点类型）、`invalid`（坏形状节点）、以及这轮新加的"对不上步骤的请求"。而 `buildTraceMarkdown` 只写了四行汇总数字：

```
> 轮次 1 · 步骤 2 · 工具 3 · 错误 1 · ...
```

**一句警告都没有。** 用户导出的"学习笔记"读起来是一份干净日志，而屏幕上正挂着 ⚠。

#### 修法

汇总行后加一条 `> ⚠ …`，按面板同样的文案拼接：

```
> ⚠ view.unplacedReq · view.drift
```

实测：

| 日志 | 警告行 |
|---|---|
| 干净 | （无） |
| 孤儿请求 | `> ⚠ view.unplacedReq` |
| 未知节点类型 | `> ⚠ view.drift` |
| 坏形状节点 | `> ⚠ view.malformed` |

#### 变异里专门加的第二个

只测一类警告的话，把另外三类从代码里删掉照样绿。所以变异做了两个：

| 变异 | 结果 |
|---|---|
| 删掉整块 | 红 |
| 只删 `unplacedRequests` 那一行 | 红 |

第二个才是关键——它证明这个守卫盯的是**四类各自**，不是"警告块存在"。

#### 一条模式

这是第三次出现"两份输出必须说同样的话"：

1. 第十二轮：错误码 / 重试次数（面板有，导出没有）；
2. 本轮：四类日志损坏警告（面板有，导出没有）；
3. 更早：`data-dim` 站点数（时间轴有，请求页没有——内部一致，外部不同）。

**凡是"同一条信息有两个出口"的地方，都要问：两边说的一样吗？**

#### 未验证

- 仍未跑真实浏览器。

### 12.90 第二十一轮：读屏用户听每一条用户消息都是「1 / 12，用户」（2026-11-20）

#### `aria-label` 会*取代*子节点的文本

站点是 `role="option"`，容器是 `role="listbox"`。按 ARIA 的名字计算，`aria-label` 优先级高于"由后代内容计算"。所以一旦写了 `aria-label`，卡片里的正文就**不再是**这条 option 的名字。

而原来的标签只有：

```js
const parts = [`${position} / ${total}`, kind];
if (station.kind === "step" && ...) parts.push(`轮次 ${station.turn}`);
if (meta !== "") parts.push(meta);
if (station.hasError === true) parts.push(t("meta.error"));
```

实测：

| 站点 | 听到的 |
|---|---|
| 用户消息 | `1 / 12，用户` |
| 助手步骤 | `2 / 12，步骤 1，轮次 1，3 工具` |
| 错误 | `3 / 12，错误，错误` |

**每一条用户消息都念同一句话**，读者无法分辨哪条是哪条；错误站点说了两遍"错误"，从不说**什么**失败了——而错误信息正是这个站点存在的全部理由。

#### 修法

`stationExcerpt()` 取"这个站点自己的话"，压平换行、截断 80 字：

| 类型 | 取自 |
|---|---|
| user | `text` |
| error / retry | `message`（retry 是 `failure.message`） |
| compaction | `summary` |
| command | `name` + `args` |
| unknown | `eventType`（来自 `n.type`） |
| step | 第一条 assistant 正文，**跳过 thinking** |

跳过 thinking 是刻意的：它本来就被折叠在 `<details>` 里，不该成为站点的名字。

实测：

```
1 / 8，node.user，请把 这段话里的空格都压平
2 / 8，node.step 1，node.turn 1，好的，我来处理
6 / 8，node.error，meta.error，上游返回 429 限流
7 / 8，retry，chip.retry · #2，上游 429，30s 后重试
8 / 8，node.user，长×80…
```

#### 又是我自己的 fixture 错了两次

跑变异时 `unknown` 用 `eventType:` 传参——实际读的是 `n.type`；`retry` 用 `message:` 传参——实际读的是 `n.failure.message`。两次都表现成"excerpt 没生效"，**两次都是我的数据错，不是产品错**。

这已经是第四次同类（前三次见 §12.82 的 export fixture、§12.85 的 fuzz 池、§12.87 的空断言）。共同点：**先怀疑自己的探针，再怀疑产品。**

#### 未验证

- 真实读屏软件（NVDA / VoiceOver）没有跑过。这里验证的是名字的字符串内容，不是实际播报。
- 80 字上限对中文约等于 80 个汉字，对英文约 80 个字符；未按语言分别调。
- 仍未跑真实浏览器。

### 12.91 第二十二轮：搜索的 ↑/↓ 按钮，读屏只念「向上箭头」（2026-11-20）

#### `title` 不是名字

```html
<button title="上一个命中">↑</button>
```

读屏念的是「↑」，不是「上一个命中」。按可访问名计算顺序，**后代内容先于 `title`**：内容给了名字，`title` 退化成描述。

同一排的其它图标按钮都带 `aria-label`：

| 按钮 | 名字 |
|---|---|
| 清空 `✕` | `aria-label` ✓ |
| 跟随 `⇣` | `aria-label` ✓ |
| 上一个 `↑` | **只有 title** ❌ |
| 下一个 `↓` | **只有 title** ❌ |

修法和 `sClr` 一致：加 `aria-label`，字形包进 `aria-hidden` 的 span。

#### 守卫：静态扫描，因为渲染不出来

这两个按钮只在有查询时才渲染，而服务端渲染的初始 query 是空串——**任何基于渲染 HTML 的断言在这都是空的**（这正是 §12.87 踩过的坑）。

所以改成静态扫描 `src/40-view.js` 里所有 `jsx("button")`，找出「无 `aria-label` 且可访问名只有字形」的。四个变异：

| 变异 | 结果 |
|---|---|
| `↑` 按钮退回只有 title | 红 `line 1153 ("↑")` |
| 新增裸字形按钮 `children: "↺"` | 红 |
| 新增拼接字形按钮 `"" + "↺"` | 红 |
| 新增合法按钮 `` `⌖ ${t(...)}` `` | 绿（确认不误报） |

#### 守卫的边界（写进注释了）

只分析**字面量** children（裸字符串，或 `+` 连接的字面量）和 `aria-hidden` 图标 span 两种形态。由 `t()` 或 props 提供文本的按钮不判定——那是"按构造就有文本"。

不写清楚这条边界，下一个读代码的人会以为它覆盖了所有按钮。

#### 又一次变异写错

变异 2 第一次没变红：我把 `"\u21ba"` 写成了**带反斜杠的字面量**，children 变成了含字母的 `u21ba`，自然不算纯符号。

**不是守卫漏了，是我的变异写错了。** 这和 §12.85 / §12.87 / §12.90 的教训完全一样：变异不红，先查探针。

#### 未验证

- 真实读屏软件没跑过；这里验证的是名字的存在与非字形，不是实际播报。
- 仍未跑真实浏览器。

### 12.92 第二十二轮补：`reconstructMessages` 偷偷依赖「调用方已排序」（2026-11-20）

#### 一个 `break` 藏了一个前置条件

```js
for (const n of nodes) {
    if (beforeSeq != null && n.seq >= beforeSeq) break;   // ← 假设升序
    ...
}
```

`break` 的意思是"后面都不会再符合条件了"，这只在 `nodes` 按 seq 升序时成立。

现在唯一的调用方传的是 `tree.nodes`（`deriveTraceTree` 里排好序的），所以**碰巧**正确。但任何传入原始或乱序日志的调用方，会得到**空列表且没有任何报错**：

| 输入 | `beforeSeq` | 结果 |
|---|---|---|
| `[seq1, seq3, seq5]` | 4 | `seq1, seq3` ✓ |
| `[seq5, seq1, seq3]` | 4 | **`[]`** ❌ |
| `[seq3, seq1]` | 4 | `[]` ❌ |

请求页于是对着一个"明明有消息"的步骤显示"没有消息"。

#### 修法

`break` → `continue`。每个节点多一次数字比较，代价可忽略（结果本身按 `[activeReqStartSeq, tree.nodes]` 记忆化），而一个隐藏前置条件被彻底去掉。

**输出顺序仍是输入顺序**——这个函数只过滤，排序由调用方负责。这一点写进注释了，因为守卫的第一版就栽在这上面。

#### 守卫第一版写错了

第三条断言我写的是：逆序输入 `[seq3, seq1]` + cutoff 4 应得 `"1,3"`。实际得 `"3,1"`。

**函数不排序。** 我的期望错了，不是代码错了。改成断言"留下的集合相同"（用 `"3,1"`）而不是"顺序相同"。

这是本轮第二次"我的断言错了"（第一次是 §12.91 把 `\u21ba` 写成带反斜杠的字面量）。四次同类教训之后的第五、第六次：

> 变异/断言不红或不绿，先怀疑自己写的东西，再怀疑产品。

#### 未验证

- `seq` 为 `null`（损坏日志）时，该节点一律**包含**在重建结果里。无法判断先后，选择"多给"而不是"悄悄少给"。这是刻意取舍，未在真实坏日志上验证。
- 仍未跑真实浏览器。

### 12.93 第二十三轮：面板里会打印字面的「undefined」（2026-11-20）

#### `JSON.stringify` 的返回类型陷阱

```js
text = JSON.stringify(value, null, pad);
if (typeof text !== "string") text = String(text);
```

看起来是防御。实际上 `JSON.stringify` 对**它表示不了的值**返回的是 `undefined`（不是字符串）——裸 `Symbol`、函数、以及 `undefined` 本身。于是 `String(undefined)` 得到 `"undefined"`，未知站点的 payload 预览里就出现了字面的 `undefined`。

读起来像查看器自己坏了，而不是"这条载荷没法表示"。

#### 修法

`describeUnrepresentable()`：

| 值 | 现在显示 |
|---|---|
| `undefined` | `""`（什么都没记） |
| `Symbol("s")` | `"Symbol(s)"` |
| `() => 1` | `"[function]"` |
| 其他 | `"[类型名]"` |

快路径和循环引用回退路径两处都换掉。

#### 旧守卫需要跟着改

`R4` 原来写的是"`safeJsonPreview(undefined)` 必须是 `undefined` 或字符串 `'undefined'`"——它把旧的（有问题的）行为当成了契约。改成：接受空串，并新增一条"Symbol / 函数载荷绝不能渲染成 `undefined`"。

**旧守卫会保护旧 bug。** 改行为时必须回头看看有没有守卫把旧行为钉死了——这次钉死它的甚至是一条"防御性"断言。

#### 变异

把 `describeUnrepresentable` 换回 `String(text)` → 红（`R4 a non-serialisable payload leaked as "undefined"`）。

#### 未验证

- 中文/英文 locale 下这个占位符没有单独翻译（`[function]` / `[symbol]` 是代码里的字面量）。**已知取舍**，因为它们是技术标识而非文案。
- 仍未跑真实浏览器。

### 12.94 第二十三轮补：「NaN」「Infinity」「[object Object]」被印进导出（2026-11-20）

#### 只测「不抛」等于只测了一半

之前的恶意快照 fuzz 只断言**不抛异常**。这一轮同时扫两个维度——**崩溃**和**字面垃圾词**——立刻两类都命中。

**两处仍在的 Symbol 崩溃：**

| 位置 | 原因 |
|---|---|
| ``id: `t${b.callId}` `` | callId 是 Symbol 时模板字符串抛（cell id 同时是 React key，整条投影挂掉） |
| `asText(Symbol)` → `safeJsonPreview` | 已在上轮修好，这里随之消失 |

**五处文本泄漏：**

| 出现 | 来源 |
|---|---|
| `## 轮次 NaN` | `String(n.turn)`，turn 是 NaN/Infinity |
| `↻ 重试 (#1/Infinity)` | 重试计数直接插值 |
| `♺ 压缩 _([object Object] …)` | `count` 是对象 |
| `### ⚡ /undefined` | 命令名回退 `` `/${n.commandId}` `` |
| `asText(NaN)` → `"NaN"` | 非有限数字被 `String()` 化 |

#### 修法

```js
// 字符串 callId 原样保留（锚点 tvp1:c<callId> 要它），其余用站内序号
const cellId = (prefix, callId, ordinal) =>
    `${prefix}${typeof callId === "string" ? callId : `?${String(ordinal)}`}`;

// 非安全整数显示 "?"
function numOr(v, fallback) { return Number.isSafeInteger(v) ? String(v) : (fallback ?? "?"); }
```

`asText` 对非有限数字返回空串，不再返回 `"NaN"` / `"Infinity"`。命令名回退、retry 计数、compaction 计数、以及那些 `!= null` 判断一并收紧为 `Number.isSafeInteger`。

修完复跑 200 轮：**崩溃 0、泄漏 0**。

#### 守卫的弱点被自己的变异测试抓出来

`EXPORTLEAK1` 先只做 120 轮随机快照。变异测试把 `cellId` 的防护去掉后——**仍然绿**。

原因：随机池里 Symbol `callId` 的命中率约 0.6%/节点，120 轮根本不够。

补了 4 个确定性用例后它才变红：

| 固定用例 | 变异后 |
|---|---|
| Symbol tool-call id | 红 `Cannot convert a Symbol value to a string` |
| Symbol running call id | — |
| NaN turn | 红 `a NaN turn still renders as NaN` |
| Infinity retry count | — |

**随机 fuzz 抓不住低频字段。每个已知崩溃点都要有一条固定用例。** 这条和 §12.85 的「池子太温和」是同一个教训的第二次，但这次是我自己刚写好的守卫在同一次会话里被抓出来。

#### 未验证

- 灌进去的是构造快照，"turn 真的是 NaN"这种日志在真实会话里怎么产生，没有确认。
- 仍未跑真实浏览器。

### 12.95 第二十四轮：面板整块白屏——BigInt 时间戳、Symbol 字段、NaN 载荷（2026-11-20）

#### 一直只打「纯函数」，从没打「渲染」

此前所有恶意快照测试都走两条路：**纯函数**（`deriveTraceTree` / Markdown）和**干净的组件渲染**。恶意数据从没灌进 React 组件。

灌进去，150 轮里有 1~6 轮**整块白屏**——React 一旦抛异常，整个子树什么都不渲染。

| 崩溃点 | 触发数据 | 错误 |
|---|---|---|
| `curEdge - prevEdge`（空档带） | BigInt 时间戳 | `Cannot mix BigInt and other types` |
| 同上 | Symbol 时间戳 | `Cannot convert a Symbol value to a number` |
| `` id: `t${b.callId}` `` | Symbol callId | 模板字符串 ToString |
| `provider` / `retryState` 当 React 子节点 | Symbol | ToString |
| `` `code: ${s.code}` `` | Symbol code | ToString |
| `count` / `tokens` | Symbol | ToString |

#### 修法

| 位置 | 做法 |
|---|---|
| 空档带 | `Number.isFinite(prevEdge) && Number.isFinite(curEdge)`——对 BigInt/Symbol **都返回 false 且不抛** |
| cell id | `cellId(prefix, callId, ordinal)`：字符串原样（锚点 `tvp1:c<callId>` 要它），其余用站内序号——React key 只需要唯一 |
| `code` | 收紧成「字符串或 `undefined`」。渲染处判 `!= null` 和 `!== ""`，**空串会变成空 chip**，所以不能直接用 `asText` 的 `""` |
| `provider` / `retryState` | `asText` |
| `count` / `tokens` | `Number.isSafeInteger` |
| NaN 载荷 | `JSON.stringify(NaN)` 是字符串 `"null"`，未知站点印出字面 `null` → `safeJsonPreview` 对 `null` / `undefined` / 非有限数字返回空串 |

修完 150 轮：崩溃 0、泄漏 0。

#### 变异测试抓出了我自己的两个盲点

| 变异 | 只加随机轮时 | 加确定性用例后 |
|---|---|---|
| `gap` 去掉 `Number.isFinite` | 红 | 红 |
| `count` 回到 raw | 红 | 红 |
| `provider` 回到 raw | **绿** | 红 |
| retry `code` 回到 raw | **绿** | 红 |

原因：**详情面板只渲染"当前选中的站点"，而总览默认选最后一个**。恶意的 retry 必须恰好排在最后，才会被渲染到。随机池里这个概率太低。

这和 §12.94 的「随机 fuzz 抓不住低频字段」是同一个教训，但这次是**同一轮里第二次**：我以为已经学会了，结果新写的守卫立刻又犯。所以 `RENDERFUZZ1` 现在带 7 个确定性用例（Symbol retry 字段 / Symbol compaction 计数 / Symbol error code / Symbol command 字段 / NaN payload / BigInt 时间戳 / Symbol 时间戳）。

#### 一条没有变异能证明的加固

`proseSafe` 从 `String(content ?? "")` 改成 `asText(content)`。但所有上游归一之后，**Symbol 已经到不了它**，所以这条改动没有可达触发点，也不存在能证明它的变异——把这条变异打回去，测试**仍然是绿的**。

它是 choke point 上的纵深防御，不是被验证过的修复。**留着，但不假装它被证明了。** 写在这里就是为了让下一个人知道：这条改动没有证据。

#### 未验证

- 仍是 `react-dom/server`；真实浏览器里这些异常会不会被外层 ErrorBoundary 接住、表现成什么样子，没验证。
- 仍未跑真实浏览器。

### 12.96 第二十五轮：第一次在真浏览器里跑（2026-11-20）

#### 之前的「最大缺口」是什么

所有渲染证据都来自 `react-dom/server`。它能证明**结构**，证明不了**行为**：

| 只能真机测的 | 为什么 SSR 测不到 |
|---|---|
| 滚动位置、`scrollIntoView` | 需要布局 |
| 焦点 / roving tabindex | 需要真实 `activeElement` |
| `navigator.clipboard` | 需要浏览器权限模型 |
| `setInterval` 回放 | 需要真实计时 |
| `@media` 响应式 | 需要真实视口 |
| `max-height` + 内部滚动 | 需要真实布局 |

这一轮把这些全部补上了：`agent-browser`（Chrome via CDP）真的把插件挂起来跑。

#### 怎么搭的

React 19 不再提供 UMD 构建，所以 `scripts/browser-harness.mjs` 内置了一个极小的 CommonJS loader，把 `react` / `react-dom` / `scheduler` / `jsx-runtime` 的 CJS 源码包进一个独立 HTML，再拼上 `lib/client.js`。

`test/browser/fixture.js` 走**真实入口**：调用插件的 `apply(ctx)`，用一个假的 `ctx.slots.register` 捕获组件，然后用外部 store 驱动 `useTrajectory` / `useSession`——所以流式更新是真的会重渲染。页面还带宿主外壳（120px 头部、96px 固定 composer、2200px 长页面）和真实的 `--dsw-alias-*` 主题变量。

这些**故意不进冒烟测试**：冒烟必须能在没有浏览器的机器上跑。它们由 `node scripts/browser-check.mjs` 驱动，独立门禁。

#### 真机测出的第一个真 bug

375px 宽 + 搜索框里输入了词之后：

```
搜索条宽度 359px，可用 351px → 右边缘 384 > 视口 375
document.scrollWidth = 384  →  整页横向滚动 9px
```

`react-dom/server` 永远看不到这个数：`scrollWidth` 是布局属性。

输入之前是 148px（放得下），一输入就多出计数器 + 「仅已加载范围」+ ↑ + ↓ + ✕，撑爆。

修法：`.dstv_search` 加 `flex-wrap:wrap; max-width:100%; justify-content:flex-end`。窄屏下控件换行，而不是溢出。

实测（375px、输入「报错」）：搜索条 325px、两行、40px 高，`scrollWidth = 375`，**无横向滚动**。1280px 下仍是 407px 单行——没有回退。

#### 真机确认通过的（以前全是「未验证」）

| 行为 | 实测结果 |
|---|---|
| 点站点 | 选中、roving tabindex 跟随、卡片滚进视野（`scrollLeft` 240） |
| `→` / `←` | 逐格移动，**始终滚进视野** |
| `Home` / `End` | 回到第一站 / 回到总览（无选中，符合设计） |
| 搜索刚输入 | 计数器 `–/3 命中`——**不谎报位置** |
| 第一次 `↓` | 落在第 1 个命中，并滚动到位 |
| `↑` | 环形回绕到最后一个命中 |
| ↑/↓ 按钮 | 有可访问名（「上一个命中」/「下一个命中」） |
| 复制锚点 | 真的调用 `navigator.clipboard.writeText`，内容 `tvp1:e2` |
| 回放 | 定时器推进（1 → 2），暂停后停住 |
| 详情面板 | 超长内容内部滚动（`scrollTop` 有上限），**页面高度不增长** |
| 主题 token | 全部可解析（我第一版 harness 写错了变量前缀 `--dsv-`，全站样式静默失效——这本身就说明「token 缺失」只能真机发现） |
| 可交互元素 | 都有可访问名；无运行时报错 |

#### 探针自己错了三次（记下来）

1. `.click()` 后**同步**读状态 → React 还没 flush，读到旧值。要 `await` 一帧。
2. 以为按钮有 `aria-label` → 实际「🔗 复制锚点」的可访问名来自**文本内容**。
3. `document.querySelector(".dstv_search")` 拿到的是**锚点**那条，不是搜索那条。

三次都是「先怀疑产品」，实际是探针写错。这已经是第 N 次——**先验探针**这条规则仍然在生产事故。**

#### 仍未验证

- **真实操作系统剪贴板**：headless 里 `clipboard.readText()` 权限被拒，只验到"组件确实调用了 API、传的字节对"。
- **真实读屏软件**（NVDA / VoiceOver）：仍只有 ARIA 属性层面的证据。
- **真实 DSH 宿主里的注入**：harness 用的是假 `ctx`。
- **真机触屏**：只有 375px 视口，没有真实手指滚动。

### 12.97 第二十五轮补：双主题对比度断言，以及我自己的三次测量错误（2026-11-20）

#### harness 改用宿主真实的主题表

第一版 harness 自己手写了 7 个 `--dsw-alias-*` 值，而且**第一次把前缀写成了 `--dsv-`**——全站样式静默失效，我却先去看布局为什么不对。

现在直接从已安装的 DSH 里读真正的 `design-platform.css` 内嵌进 harness。它带 `--dsw-static-*` 调色板以及 `body` / `body[data-ds-dark-theme]` 两套别名，所以浅色和深色都能如实跑。找不到时退回最小浅色集并**在构建输出里明说**（不是静默降级）。

#### 顺带确认的事实

宿主把 `data-ds-dark-theme` 放在 **`<body>`** 上（宿主 CSS 里写的是 `body[data-ds-dark-theme]`），正好对上插件 CSS 的 `body:not([data-ds-dark-theme])`。

我先前把属性加在 `<html>` 上，于是「深色切换没反应」——**又是探针错，不是产品问题**。

#### 对比度断言

浅色 + 深色各 7 个文本采样，阈值 WCAG AA 的 4.5:1：

| 采样 | 浅色 | 深色 |
|---|---|---|
| 站点名 | 18.9 | 15.03 |
| 卡片正文 | 18.9 | 15.03 |
| 轮次标签 | 5.8 | 10.42 |
| 命中计数 | 5.82 | 6.05 |
| 详情正文 | 18.9 | 13.34 |
| chip | 5.21 | 8.18 |
| 轴标签 | 5.8 | 10.42 |

全部通过。变异验证：把 `.dstv_name` 的 color 改成 `#f5f5f5` → 红（`light theme: station name measures 1.09:1`）。

#### 测量本身踩了两次坑（都修了）

1. **半透明 tint 和自身比** → 得到 `1.51` / `2.24` 这种纯假数字。现在沿祖先链合成 alpha，再和最终背景算比值。
2. **harness 的 `#seat` 写死白底** → 深色下「近白文字 vs 白底」得到 `1.05`，看着像严重缺陷。现在 harness 外壳也跟随主题变量。

这两次都是**先怀疑产品**。前面的假数字如果没深究，就会写进文档变成"实测缺陷"。

#### 验收

`node scripts/browser-check.mjs` = 独立门禁（需要浏览器），11 项检查；`node test/smoke.test.cjs` = 88 道守卫（不需要浏览器）。两者都必须绿。

### 12.98 在真宿主（dsh web）里跑：详情面板底部 191px 被裁掉且滚不到（2026-11-20）

#### 怎么跑的

这台机器上 `web` profile 里装的就是这个仓库的软链（`dsh-trajectory-traceview-plus: link:<repo>`），所以 `dsh web` 起来的宿主加载的就是**当前源码**。

```
dsh web --no-open --port 0    → http://127.0.0.1:55979/?token=…
```

打开真实会话，点「轨迹视图」标签页（紧跟在官方「轨迹」后面，order 21 > 20 ✓）。

#### 真宿主暴露的问题

面板在宿主的视图区里，而宿主是：

```
wSkVaW_viewArea{display:flex; overflow-y:hidden; height:501px}
```

`.dstv_root` 作为 flex 子项被**拉伸到 501px**，但它的内容有 692px（栏 270 + 详情 266 + 头部 129）。`overflow-y` 是 `visible`，于是多出来的 191px 被宿主的 `overflow:hidden` 裁掉：**详情面板的下半截看得见边、滚不到底，页面上也没有任何滚动条能到那里。**

实测数字（真宿主 1280×577）：

```
root 盒子 501px / 内容 692px / viewArea overflow-y:hidden
详情面板 top 502 → bottom 768（视口只有 577）
detail max-height 46vh = 266px ← vh 是视口高度，不是容器高度
```

`46vh` 这个上限在「容器比视口矮」时是错的：它按视口算，而真正可用的是容器。

#### 修法

`.dstv_root{overflow-y:auto; overflow-x:hidden; overscroll-behavior:contain}`

宿主把盒子钉死时，面板自己滚，而不是让内容溢出被裁。头部是 `position:sticky`，在滚动容器里仍然吸顶。

修后实测（同一个真实会话，132 站）：

| | 修前 | 修后 |
|---|---|---|
| 详情面板底部可达 | 否（768 > 577，无滚动） | 是（`scrollTop` 到 `maxScroll` 319） |
| 头部吸顶 | — | 仍吸顶 |
| 页面横向溢出 | 无 | 无 |
| composer 盖住的按钮 | — | 150 个里 1 个（见下） |

#### 还剩一个 7px 的小问题

滚到底时，详情面板里有一个「复制」按钮的**下沿 7px** 压在 composer 上沿（按钮 435–456，composer 从 449 开始）。按钮中心 445 仍可点击，所以不是"不可达"，但视觉上压了 7px。

原因没查清：root 已留 `paddingBottom:128px`（等于 composer 高度），按理内容应止于 449。可能来自详情面板内部滚动容器与 padding 的叠加。**记录为已知小问题，未修。**

#### 这一轮说明什么

所有 `react-dom/server` 测试、甚至我自己的 harness（宿主外壳是我自己写的）都**发现不了**这个问题：它只在"宿主把盒子钉死"时出现。harness 里 `#seat` 是普通块级元素，会随内容长高，所以永远绿。

**我搭的 harness 不是宿主，它只是宿主形状的一次猜测。**

### 12.99 更正 §12.98 的「7px 叠压」：不存在；并把宿主形状写进 harness（2026-11-20）

#### 更正：那条 7px 是我算错了

§12.98 结尾我记了「滚到底时一个『复制』按钮的下沿 7px 压在 composer 上沿」。**这条是错的。**

原因：我拿 `getBoundingClientRect()` 的**原始矩形**去和 composer 比，没有考虑祖先的 `overflow` 裁剪。那个按钮在 `.dstv_dBody` 里（`overflow-y:auto`），它的盒子确实延伸到 456，但 449 以下的像素被自己的滚动容器裁掉了，根本画不出来。

按「与每个裁剪祖先求交」重算：

```
按钮可见底 = min(按钮底, dBody 底, ...) = 449
composer 顶 = 449
→ 82 个按钮里 0 个真正被 composer 覆盖
```

**探针错第 7 次。** 这次我先写进了文档才验证——文档里的"已知问题"也可能是假的。

#### harness 现在长得像宿主了

之前 harness 的 `#seat` 是普通块级元素，会随内容长高，所以永远发现不了「宿主把盒子钉死」这类问题。现在改成宿主形状：

```html
<div id="viewArea" style="display:flex; overflow-y:hidden; height:calc(100vh-235px)">
  <div id="seat" style="display:contents"></div>
</div>
```

`?layout=free` 保留旧的自由布局用于对比。

#### 新增守卫（browser-check 第 9 项）

1. 内容比盒子高时，`overflow-y` **不能是 visible**（否则宿主会裁掉底部）；
2. 必须能滚到最后一个像素（`scrollTop` 到达 `maxScroll`）；
3. 每个可交互元素的**裁剪后可见矩形**不能为空；
4. 滚到底时没有控件真正落在 composer 下面（这次用的是裁剪后矩形）。

#### 变异验证

去掉 `.dstv_root{overflow-y:auto}`（即回到今天修掉的状态）→ **红**：

```
✗ the view is taller than its box but overflow-y is visible: the host clips the bottom 315px
✗ the view cannot scroll to its last pixel (scrollTop 0 of 315)
```

恢复后 PASS。**这一类 bug 现在能在门禁里复现了。**

#### 自己的低级错误（第二次同类）

往 `browser-harness.mjs` 的模板字符串里写 HTML 注释时带了反引号，直接把模板字面量截断，构建报 `SyntaxError`。上一次是把 `\n` 写进了单引号 JS 字符串。**手改生成器脚本时，先 `node --check` 再跑。**

### 13.00 真宿主里的 375px，以及切走再切回来会发生什么（2026-11-20）

#### 375px（真宿主，132 站会话）

| 项 | 实测 |
|---|---|
| 页面横向溢出 | 无（`scrollWidth 375`） |
| 面板盒子 / 内容 | 736 / 993 → 内部滚动到底（`scrollTop` = max） |
| 头部高度 / 溢出 | 129px，无溢出 |
| 站点数 | 93（窄屏下同样完整） |
| **不可达控件**（按裁剪后矩形算） | **0** |
| composer 座高度 / paddingBottom | 128 / 128 |

窄屏可用。

#### 切到「对话」再切回来

宿主的标签页切换会**卸载**面板：

```
rootWhileAway   = 0      ← 面板被卸载
rootsAfterReturn = 1     ← 只有一份，没有重复挂载
t2 / t3         = null   ← 选中项回到总览
回放按钮        = ▶      ← 回放已停止
```

也就是说：**切走再回来，选中位置、滚动位置、搜索词、回放进度全部重置。**

- 没有重复挂载（不是内存/双份 bug）。
- 定时器没有泄漏：`setInterval` 共 4 处（`src/40-view.js:297/331/722/740`），**每一处都有对应的 `clearInterval`**（301/335/728/745）。回放停止是"状态随卸载丢失"，不是"定时器还在跑"。

这是**产品行为**而不是缺陷：要恢复位置得自己持久化（比如写 sessionStorage/宿主存储，按 session 键存选中站点与搜索词）。没做——它改变 UX 且要新增存储，等你定。

#### 备注

真宿主的会话里有 132 个站点，是压测级别；折叠、渲染、滚动都没出现卡顿或报错。

### 13.01 切走再回来，还在原位（2026-11-20）

§13.00 量到：宿主切标签会**卸载**面板（root 0 → 1），回来时选中位置、滚动、搜索词、回放全部重置。

现在修了其中**两样**——选中站点与搜索词：

```
sessionStorage["dstv:view:1:<sessionKey>"] = {revealed, query}
```

- **为什么是 sessionStorage**：这是某一个标签页的临时状态，不该跨标签页共享，更该随标签页关掉而消失。localStorage 会泄漏到别的窗口。
- **只恢复两样**，回放/标签页/跟随模式故意不恢复：把你离开时正在播的回放继续播，比从头更让人意外。
- **按 sessionKey 隔离**：换会话不继承（会话身份变化时原本的重置 effect 会把状态清空，随后写回新键）。
- **全程 guard**：storage 被禁用或写满时静默降级，行为与改动前完全一致（不能因为存不了就抛）。
- 上限：query 截断到 200 字符；`revealed` 必须是正的安全整数，回来时按 `Math.min(max(1,R), N)` 夹到站点数以内——会话变短也不会越界。

#### 验证

| 验证 | 结果 |
|---|---|
| harness 里 remount（真卸载再挂载） | 选中索引 `1`、搜索词 `报错` 都恢复 |
| 换 sessionKey 再 remount | **不继承**（选中为空、搜索为空）——没有跨会话泄漏 |
| 变异：让 `readViewState` 不返回位置 | **红**：`a remount lost the selection: 1 ->` |
| 真宿主：选第 4 站 → 切「对话」→ 切回 | 索引仍是 `3`；搜索词 `报错` 仍在；`sessionStorage` 里 1 个键 |

#### 为什么这件事值得做

面板在宿主的每次标签切换里都会被销毁。**每次瞄一眼对话，回来就得重新滚到那个站点**——对"轨迹视图"这种用来反复对照的界面，这是每天都在付的摩擦成本。

### 13.02 129 站真实会话的性能实测：点选 ~156ms，为什么这轮不动它（2026-11-20）

真宿主、129 个站点的真实会话，直接量交互延迟：

| 交互 | 实测 |
|---|---|
| 点一个站点 → 选中态出现 | 中位数 **156ms**（5 次：31 / 81 / 156 / 163 / 297） |
| `→` 一次 | 271ms |
| 横向滚一屏（12 帧 rAF） | 1 / 10 / 18 / **1717** / 16 / 17 … 17ms |

**读数校正**：探针每轮至少 `await 30ms` 再开始轮询（5ms 粒度），所以「净渲染」≈ 读数 − 30ms，即点选约 **126ms**。滚动那一帧 1717ms 是单次异常（其余帧稳定 17ms），我没有复现它，不当作结论。

现状判断：126ms 偏慢（可感知），但**能用**；1.7s 的尖峰没有复现，可能是浏览器/GC 抖动，也可能是我没抓到的重排。

#### 为什么这轮不改

站点卡片是在父组件的 `.map()` 里直接内联构造的，没有独立组件边界，所以**加 `React.memo` 必须先把卡片抽成组件**——那是 2000 行文件里的结构性改动。而这类改动我需要一个**稳定的门禁**来守：延迟断言在 CI/别的机器上必然抖动，写出来就是一条假的绿。宁可不做，也不留一条会撒谎的守卫。

记下来，等有稳定基准环境（固定机器 + 固定会话快照 + 多次取分位数）再动。

### 13.03 延迟到底跟什么成正比：量出来了，也知道瓶颈在哪（2026-11-20）

上一节只量了一个真实会话（129 站，点选净 ~126ms）。这一节回答"到底跟什么成正比"。

#### 工具

`test/browser/fixture.js` 新增 `window.__bench(n)`：按 `→` n 次，每次从派发到 DOM 里出现新的 `aria-selected` 为止，返回 min/median/p90/max。

**第一次写错了**：用 `requestAnimationFrame` 等两帧。后台窗口的 rAF 被 Chrome 节流到 ~1Hz，于是每次采样都变成 ~950ms——量的是节流，不是渲染。改成 1ms 轮询 DOM 提交后才可信。

#### 数据（同一浏览器、同一数据、React 开发构建）

| 站点数 | median | min | max |
|---|---|---|---|
| 15 | **148ms** | 52 | 297 |
| 135 | **927ms** | 779 | 1074 |

结论明确：**延迟与站点数近似成正比**（≈6.5ms/站）。不是固定的每帧开销。

#### 已经排除的优化

`.dstv_station` 上**已经**有：

```css
content-visibility: auto;
contain-intrinsic-size: auto 264px 214px;
```

也就是说"跳过屏外卡片的布局/绘制"这条最便宜的优化早就在了，而延迟仍然随站点数线性增长——**瓶颈是 React 的协调与卡片自身的 JS，不是布局**。

#### 真正的修法，以及为什么这轮不写

修法是把站点卡片抽成独立组件 + `React.memo`，并把 props 压成稳定原语（`idx` / `isActive` / `played: idx < R`），否则每次 `→` 都要重算全部 135 张卡。

但这要在 2000 行的 `src/40-view.js` 里把内联在 `.map()` 里的一张卡（含 minimap tick、角标、clamp、工具摘要等十余个分支）整段外提，并重排所有闭包为 `useCallback`。这是一次**结构性重构**：做一半会留下半套 props/半套闭包，比现在更糟。

我这轮的上下文预算不够"改完 + 用 88 道守卫 + 12 项浏览器断言全部复验"。**所以明确不做，并把量化结果留在这里**——下一个人（或下一轮）拿到的是"15 站 148ms、135 站 927ms、瓶颈在 React 协调、content-visibility 已排除"这四个可直接使用的结论，而不是一句"好像有点慢"。

#### 补充：线性增长的那部分具体是谁

延迟随 N 线性增长，而"随 N 增长"的渲染只有两处，其余（详情面板、头部、KPI）与 N 无关：

1. **站点卡片**（`.dstv_station` × N）
2. **minimap 刻度**（`.dstv_miniTick` × N，用于点击定位的按钮条）

所以 `→` 一次的真实代价 ≈ 两张卡 + 两个刻度的状态变更，代价却是**全部 N 张卡 + 全部 N 个刻度**重新渲染。台阶在规模上，不在单张卡上。

要压下去，两处都要抽出组件并 memo 化，props 压成 `idx` / `isActive` / `played` / `matched` 这类稳定原语。仍是同一结论：**结构性问题，本轮不做**。

### 13.05 A/B 复测推翻了上一版 §13.04（该节已删除）：这两个优化**没有收益**，已回滚（2026-11-20）

#### 我错在哪

被我删掉的那一版 §13.04 报的「135 站 927ms → 839ms（−9.5%）」是**单次采样**。第一次跑通常偏慢（数据刚灌进去、JIT 还冷），而我恰好把"优化前"放在第一次、"优化后"放在第二次。

Codex 复核结论（099897e，等价性没问题）里也给了一条顺水推舟的建议：继续优化父组件的预计算。我照做了，再测：

```
135 站，12 次采样 × 3 轮：649 / 633 / 599  → 中位 ~633ms
```

看起来"又从 839 降到 633"。**于是做了真正的 A/B**——不是前后各跑一次，而是**交替构建、交替测**，每次 24 个采样：

| 轮次 | A（优化前） | B（优化后） |
|---|---|---|
| 1 | 493ms | 609ms |
| 2 | 532ms | 584ms |
| 3（A 复测） | 464ms | — |

**A 中位 ≈ 493ms，B 中位 ≈ 597ms。优化后的版本更慢。**

前面那些"927 → 839 → 633"全是采样噪声 + 构建顺序的系统偏差。刻度 memo 只跳过 135 个单按钮的组件执行，而父组件仍然每帧重建 135 份 props 与 135 个元素——省下的部分小于新增的 memo 比较开销。

#### 处理

`git revert 099897e`（7ca8e9f），连同我基于 Codex 建议追加的 `useMemo` 预计算一起撤掉。守卫复跑全绿。

#### 教训（这次是最贵的一次）

1. **单次基准不能当结论**，尤其是"前后各跑一次"——构建顺序本身就是一个变量。
2. 正确做法是**交替 A/B、同机同页、多样本取中位**。$13.03$ 里那条"135 站 927ms"也因此不可信，只是当时没别的数。
3. **Codex 说"等价"不等于"有效"**。它的等价性复核是对的（168 组属性对照 + 16 组 SSR 对照），但收益判断必须自己用 A/B 量。
4. 我上一轮把"−9.5%"写进提交信息和文档——**那是个假结论，现在自己撤掉**。

#### 仍然成立的结论

- 延迟随站点数线性增长（§13.03 的量表仍然有效：15 站与 135 站差 6 倍以上）。
- 瓶颈在站点卡片 + minimap 的**元素重建**，不在字符串计算（预计算证明了这一点：撤掉它毫无损失）。
- 想真正降下来，唯一的路是把卡片整体 memo 化，让每次只重建 2 张卡——那才是能改变量级的改动，且**必须用交替 A/B 验收**。

### 13.07 真宿主一测就翻车：卡片 memo 在生产构建下更慢，已回滚（2026-11-20）

被我删掉的那一版 §13.06 在 **harness（React 开发构建）** 里测出"四对三胜、中位 509→446"。这一节把它放到**真宿主**里测同样的事——结论相反。

#### 数据（真宿主，103–108 站真实会话，每次 16 采样 × 2 轮）

| 版本 | run1 中位 | run2 中位 |
|---|---|---|
| A 无 memo（基线） | **106ms** | **112ms** |
| B 卡片 memo（比较器含 `t`） | 231ms | 230ms |
| C 卡片 memo（比较器忽略 `t`） | 192ms | 112ms |

**A 最好；B 稳定地慢一倍。**

C 那次是为了验证一个假设——真宿主每次 render 都重建 `t`，导致比较器永远不等、memo 全不命中、只剩比较开销。数据没支持这个假设（C 介于 A 与 B 之间且波动极大）。

#### 为什么会反过来

harness 里跑的是 **React 开发构建**：每次渲染有额外的类型检查、props 校验、StrictMode 语义，**单卡渲染成本被显著放大**，于是"跳过 133 张卡"看起来收益很大。

真宿主跑的是**生产构建**：单卡渲染本来就便宜，省下的那点远小于新增的 135 次引用比较 + 135 个元素创建。

**同一个优化，在开发构建里是赢的，在生产构建里是输的。**

#### 处理

`git revert b70f12c`（1982a7a）。守卫复跑全绿。

#### 教训（比 §13.05 更贵）

1. **harness 只能是行为门禁，不能是性能门禁**。它跑的是 dev 构建，性能结论一律不可信。
2. 性能必须**在真宿主、真实会话、生产构建**上量。这一路我先信了 dev harness，写了提交信息，再被真机推翻——**连续两次把假结论写进仓库**（§13.05 是采样噪声，这次是构建模式）。
3. 以后再谈性能，顺序固定：**真宿主先量 → 有收益才在 harness 里补行为守卫**，而不是反过来。

#### 仍然成立的

- 延迟随站点数线性增长（§13.03）。
- 真宿主里"读历史点站点"的中位延迟目前在 **106–112ms**（103–108 站），可用但可感知。
- 想再降必须另找路子（例如减少每次状态变更触发的整体重算），而不是"给组件加 memo"这种直觉动作。

### 13.08 量化流式路径：它**不是**黑洞（我上一轮的猜测错了）（2026-11-20）

§13.07 结尾我写"流式期间每 tick 全量重建 deriveTraceTree，可能才是真正的大头"。这一节把这个猜测量掉——**结论是错的**。

#### 工具一：纯 fold 基准（与 React 构建无关）

新增 `scripts/bench-fold.mjs`：从 `lib/client.js` 抽出 helpers region，在 Node 里直接对 `deriveTraceTree` 计时。这是流式路径**唯一与 React 无关**的部分，所以数字不受 §13.07 那个坑影响。

```
node scripts/bench-fold.mjs --stations 135 --iters 60
```

| 站点数 | median | 
|---|---|
| 18 | 0.44ms |
| 64 | 1.19ms |
| 138 | **2.72ms** |
| 304 | 6.76ms |

流式重建间隔 `STREAM_REBUILD_MS = 120ms`。**138 站时 fold 只占一个核的 ~2%**，304 站才 ~6%。

#### 工具二：生产构建的流式端到端延迟

`scripts/browser-harness.mjs` 现在支持 `--prod`：换成 React **生产**构建并把 `process.env.NODE_ENV` 一起改掉。这是补上 §13.07 那个坑的工具——**行为门禁用 dev（会报 warning），性能数字只用 prod**。

```
node scripts/browser-harness.mjs --prod
```

真流式的判据：往 store 写 `partial`，量"写入 → 这段文字出现在 DOM"的延迟（175 站，生产构建）：

| 场景 | 中位 | 说明 |
|---|---|---|
| 同 `turn:step`，只改文本 | **38ms** | 等 `streamTick`（120ms 周期）的平均等待 |
| 换 `turn` → `partialSig` 变 | **9ms** | `useMemo` 直接重算，这才是 fold + 渲染的真实成本 |
| 175 站 vs 9 站（同 sig） | 90ms vs 89ms | **与站点数无关** → 是等待，不是计算 |

#### 结论（三条，都与我原先的猜测相反）

1. **fold 不是瓶颈**：138 站 2.72ms，占 120ms 周期的 2%。
2. **流式更新与站点数无关**：175 站和 9 站延迟几乎相同，差异全部来自"等下一个 tick"。
3. **每次流的真实成本约 9ms**（fold + 全量渲染 + commit），120ms 周期下约 8% 一个核。

Codex 复核时说的"streamTick 每次重建 deriveTraceTree，helper 为每站新建对象 → memo 全失效"**是真的**，但失效的代价本来就小——9ms 里 fold 只占 2.7ms，剩下是渲染。

**我上一轮把它当成"最大性能黑洞"，是因为只看到"每次全量重建"这个词，没先量它多少钱。**

#### 顺带留下的一件真事

同 `turn:step` 下流式文本最多滞后 **120ms** 才上屏（`STREAM_REBUILD_MS`）。这是刻意的取舍（避免每 token 重建），也是那 38ms 的来源。要不要调小是个产品决定，不动。

### 13.09 修两处静默丢数据：重复请求与重复 callId（2026-11-20）

先用独立探针确认这两处**真的是**缺陷，而不是文档里传错了：

```
A) 同一 turn:step 两条请求   → unplacedRequests = 0（期望 1）
B) 同一 turn 两条 tool-call 用同一 callId → 只剩 1 个 cell，name = ["a"]（期望 a + b）
```

#### A：请求按 `turn:step` 建 Map，`set` 覆盖前者

合并过/重试过的日志里，同一个 `turn:step` 可以有两条请求（一次失败 + 一次成功）。原来的 `Map.set` 只留最后一条，前一条的 status / usage / prompt **无声消失**，而且计数里也查不出来。

改成 `Map<key, Array<entry>>`：站点消费最早的一条（`shift()`），剩下的全都计入 `unplacedRequests`。

**我自己第一次写错了计数**：既算 `bucket.length` 又算 "key 未消费"，于是 1 条被数成 2，连带着 `EXPORTDRIFT1` 守卫也红。改成只数 `bucket.length`（`shift()` 已经移走了消费掉的），并删掉不再需要的 `consumedRequestKeys`。

#### B：callId 去重是 `Set<turn:callId>`，"先到先得"

那个 Set 本来有正当用途：阻止**同一个**调用被三个来源重复附加（持久化块 / `runningCalls` / 流式 partial）。但它把"同一轮里两个真正不同的调用碰巧共用 id"也当成重复，第二个 cell 直接消失。

改成 `Map<key, claimCount>`：

- 持久化循环里**每个 tool-call 块都 claim 一次**（同 id 的两个块 = 两次真实调用）
- `runningCalls` 和 partial **只在 key 已被 claim 过时跳过**（这仍是防重复附加，不是防真实调用）

这样两件事都成立：去重仍然防止同一调用重复出现，真实重复 id 的两个调用都保留。

#### 变异证据（必须变红）

| 变异 | 守卫 | 结果 |
|---|---|---|
| 丢弃重复请求（保持 bucket 形状） | `LOSS1` | **红**：`expected 1 unplaced, got 0` |
| 同 turn callId 回到 first-wins | `LOSS1` | **红**：`expected alpha+beta, got ["alpha"]` |
| 恢复 | — | 绿 |

第一次变异 A 我只把 `set` 改回去却没改消费端，`bucket.shift()` 抛 TypeError——**那是测试脚手架自己造成的失败，不算证据**，已按规矩重做。

#### 附带说明

`cellId` 里 verbatim 的 callId 我**没有动**：anchor 走的是 `station.anchorKey`（`e<seq>`），不是 cell id；而 cell id 里保留原 callId 是给 React key 与调试用的。两个同 id 的 cell 在同一 station 里会得到相同 key——这是本改动**没有**解决的一个残留点，记在这里。

### 13.10 三处"守卫盲点"实测：两处已有覆盖，一处真缺（2026-11-20）

拿到清单说这三处"没有变异测试证明会红"，就逐个**真做变异**，不靠看代码猜。

| 变异 | 结果 | 结论 |
|---|---|---|
| `cellId` 去掉 Symbol 分支 | **红**：`EXPORTLEAK1 a Symbol tool-call id crashed…` | 已有覆盖 |
| 错误站点 `code: n.code` 去掉 `typeof` 守卫 | **红**：`RENDERFUZZ1 an error with a Symbol code…` | 已有覆盖 |
| `shadowedItemCount` 去掉 `isSafeInteger` | **红**：`RENDERFUZZ1 a compaction with Symbol counters…` | 已有覆盖 |
| `shadowedTokenCount` 去掉 `isSafeInteger` | **绿** | **真缺** |

#### `shadowedTokenCount` 为什么漏

它走到 `fmtTokens(s.tokens)`，而 `fmtTokens` 用 `Number.isFinite` 先行过滤——Symbol 不抛。所以没有崩溃可抓。

但**崩溃不是唯一的 failure mode**：旧值 `3.5` 被 `fmtTokens` 四舍五入成 `"4 tokens"`，凭空造出一个日志里不存在的数据。这是比崩溃更隐蔽的错误。

新增 `NUMGUARD1`：钉住"`shadowedTokenCount` 非法值必须为 `null`"这个契约，覆盖 3.5 / Symbol / 字符串 / NaN / Infinity，并验证合法整数 34000 仍然原样保留。

变异后守卫如预期变红：`NUMGUARD1 a fractional token count must be recorded as null, got number 3.5`；恢复后绿。

#### 方法论修正

原清单里"`cellId` 和错误站点 `code` 没验证"是**错的**——它们早就有确定性守卫（上一轮专门补的，就在 `EXPORTLEAK1` / `RENDERFUZZ1` 里）。只有 `shadowedTokenCount` 是真缺口。这也提醒我：**清单本身也要实测，不能照着清单动手。**

### 13.11 自查抓到 §13.09 修出来的行为回退：重试步骤会显示成失败（2026-11-20）

§13.09 我把重复请求改成 `bucket.shift()`（取最早一条）。事后自查发现这**改变了原有语义**：

原 `Map.set` 是"后写覆盖"，也就是**最后一条胜**。对"先失败、重试后成功"的一步：

| 实现 | 步骤显示的 status |
|---|---|
| 原 `Map.set` | `ok`（最后一次尝试） |
| 我的 `shift()` | **`error`（第一次尝试）← 回退** |
| 现在的 `pop()` | `ok`（恢复原语义） |

探针实测确认了这个回退（`request.status = error`，期望 `ok`），改成 `pop()` 后恢复。

**教训**：修"丢数据"很容易顺手改掉"哪条数据优先"。这类改动的正确做法是先钉住**原有可观察语义**（这里是"步骤显示最后一条请求的 status"），再动结构。

`LOSS1` 守卫已扩展：不只查 `unplacedRequests` 的数量，还钉住步骤显示的必须是**最新一次**尝试。变异回 `shift()` 时如预期变红：

```
LOSS1 the step must display the latest attempt (ok), got error
```

### 13.12 独立猎取（我的那份）：`reconstructMessages` 的 `seq===null` 会越过 request 窗口头（2026-11-20）

我这轮没干等 Codex，自己也并行做了一次独立缺陷猎取，针对此前记录过的"已知缺口"。实测探针：

```
beforeSeq=4，节点 seq=[1,3,5,null]
→ 保留：one(1), three(3), unknown-pos(null)   ← seq=null 的块越过了窗口头
→ five(5) 被正确过滤
```

请求页签用 `reconstructMessages(tree.nodes, activeReqStartSeq, t)` 重建"该请求前"的消息（40-view.js L889）。`seq===null` 的块**无法定位**，当前逻辑却把它算在窗口内——既可能跨会话泄漏（null 到底是更早还是当前的不知道），也可能让导出/请求页多一段语义上不属于这一块的内容。

这跟"越界 five 被正确过滤"是同一枚硬币的两面：**有界的块被严格过滤，无界的块反而全放行**。确认是真缺口，不是误读。

### 13.13 Codex 独立缺陷猎取：11 条，我逐条复现后**全部成立**（2026-11-20）

§13.10 之后我请 Codex 做了一次**独立**审计——故意不给它我自己的已知清单，只给背景与四类目标（静默丢数据 / 说谎的界面 / 崩溃白屏 / 可访问性），要求每条附可复现证据、确认与疑似分开计数。

它报了 **10 条确证 + 2 条疑似**。按规矩我没有直接采纳，而是自己写探针逐条复现（`/tmp/verify-codex.cjs`，从 `lib/client.js` 抽 helpers region 直接跑）：

| # | 严重度 | 问题 | 我的复现 |
|---|---|---|---|
| 1 | 高 | `reconstructMessages` 遇到 `blocks:[null]` 抛 `TypeError: Cannot read properties of null` | **确证** |
| 2 | 高 | 导出 `buildTraceMarkdown` 遇到 `prompt.tools:[null]` 抛 `Cannot read properties of null (reading 'name')` | **确证** |
| 3 | 高 | `requests.sort((a,b)=>a.startSeq-b.startSeq)` 遇 Symbol/BigInt `startSeq` 抛 `Cannot convert a Symbol value to a number` | **确证** |
| 4 | 高 | 没有对应 marker 的 compaction request 被静默丢弃（`stations=0, unplacedRequests=0`） | **确证** |
| 5 | 中 | 只读 `requestConfig.model`／`provenance.model`，当前契约字段是 `providerMetadata.model` → model 静默消失 | **确证**（两者皆 null） |
| 6 | 中 | orphan tool-result 在 `call === null` 时丢掉 `n.name`（契约里 `name` 恒存在） | **确证**（name 退化成"工具"） |
| 7 | 中 | sub-call 导出 `split("\n")[0].slice(0,160)` 无截断标记 → 500 字符只剩 160 | **确证** |
| 8 | 中 | KPI 不累加 assistant node 自带 usage → detail 显示 10/7，overview 全 0 | **确证** |
| 9 | 中 | partial 多个 text block 只留第一段（`existingKinds` 按 kind 去重） | **确证**（A 留下，B 消失） |
| 10 | 中 | 非字符串 `callId` 的 tool-result 既不入索引也不进 orphan → 直接消失且不计 invalid | **确证** |
| S2 | 疑似 | 重复 orphan callId → 相同 station id（`["otdup","otdup"]`，React key 冲突） | **确证** |

唯一未被它列为确证的是 S1（子调用 error 是否该提升 step/KPI 状态）——那确实是个产品定义问题，不算缺陷。

#### 我自己的判定脚本也错了一次

第一版 `verify-codex.cjs` 里，判定回调返回的 `"确证：…"` 字符串被我的分类逻辑当成了 `REFUTED`，于是输出「确证 3 / 反驳 8」——**与事实相反**。改成返回 `{ok, detail}` 结构后重跑才是上面的 11/11。

**教训**：验证脚本本身也需要被验证。第一次跑出的"反驳 8 条"如果直接报出去，会得出"Codex 一半是错的"这个完全相反的结论。

#### 对这轮工作的影响

③ 里我判断"清单本身有错、只有 `shadowedTokenCount` 缺守卫"——那是针对**我自己的**旧清单。Codex 这份是全新角度，覆盖面明显更宽（它去核对了 DSH 0.2.2-rc.2 的真实 `.d.ts` 契约字段，例如 `providerMetadata.model`、`ToolResultNode.name` 恒存在）。

这些缺陷**尚未修复**，单独排期。

### 13.14 修掉 §13.13 的三条崩溃路径（2026-11-20）

Codex 报的 11 条里，三条是**白屏级**：都在任何 station 组装之前抛错，所以 `RenderBoundary` 根本接不住（它只包卡片，不包 `useMemo` 与导出）。

| # | 位置 | 触发 | 修法 |
|---|---|---|---|
| 1 | `reconstructMessages` | `blocks:[null]` → 读 null 的 `.kind` | `Array.isArray` + 过滤非对象块；该方法读的是**原始 node**，`deriveTraceTree` 的加固不适用 |
| 2 | `buildTraceMarkdown` 附录 | `prompt.tools:[null]` → 读 null 的 `.name` | 改用请求页签早就在用的 `safeToolList` |
| 3 | `requests.sort` | `startSeq` 是 Symbol/BigInt → 减法抛 `Cannot convert a Symbol value to a number` | 先归一化，只有有限数值参与减法，其余稳定置后 |

#### 变异证据（三条全红）

```
变异 a（不过滤坏 block）→ HOSTILE2 a null assistant block crashed the request rebuild
变异 b（exportTools 用原始数组）→ HOSTILE2 a null prompt tool crashed the markdown export
变异 c（去掉有限性判断）→ HOSTILE2 a non-numeric startSeq crashed the request sort
恢复 → 绿
```

守卫 90 → 91（三条崩溃共用一道 `HOSTILE2` 守卫，不是三道）。

#### 仍未修

§13.13 余下 8 条（compaction request 丢弃、`providerMetadata.model`、orphan 丢 `name`、sub-call 导出截断无标记、KPI 忽略 node usage、partial 多 text 只留第一段、非字符串 callId 消失、重复 orphan id）**仍在**。它们不崩溃，但都属于"静默丢数据 / 说谎的界面"，需要单独的语义决策（例如 KPI 是否该含子调用错误），我留给下一轮而不是顺手改——顺手改正是 §13.11 那个回退的成因。

### 13.15 修完审计余下 8 条：11/11 全绿（2026-11-21）

§13.13 的 8 条"不崩溃但静默出错"的缺陷全部修完。每条都是：探针确认现状 → 修 → 探针转绿 → 新增守卫 → 变异翻红。

| # | 修法 | 变异后守卫报的错 |
|---|---|---|
| 4 | 未被 marker 消费的 compaction request 计入 `unplacedRequests` | `UNPLACEDREQ1 expected 1, got 0` |
| 5 | `modelHint` fallback 链补上 `providerMetadata.model`（当前契约字段） | `AUDIT1 model was ignored (hint=null)` |
| 6 | orphan 先用 `n.name`，再退 `n.call?.name` | `AUDIT1 orphan lost its node name` |
| 7 | sub-call 截断加 `…(N chars)` 标记 | `AUDIT1 truncation carries no marker` |
| 8 | KPI 与详情用**同一个** effective usage，只累加一次 | `stats.tokensIn: 0` |
| 9 | partial 按**内容**去重，不再按 kind | `AUDIT1 later text blocks were dropped: ["A"]` |
| 10 | 任意 callId 的 tool-result 都进 orphan；新增 `displayCallId` 安全字符串化 | `AUDIT1 Symbol callId disappeared (stations=0)` |
| S2 | orphan id 改用 seq + ordinal，不再用 callId | `EXPORTLEAK1 Symbol value to a string` |

#### 过程中自己造成的两个 bug（都是先红后修）

1. **`pushSubLines` 用了未定义的 `t`**：我给截断标记加 `t("detail.chars")`，但这个函数签名里没有 `t`。`node --check` 查不出（运行时才抛 `ReferenceError`），是探针抓到的。已把 `t` 作为参数透传，并保留"没有 `t` 就不加单位"的降级。
2. **`UNPLACEDREQ1` 守卫本身断言的是旧缺陷行为**：它写死"一条无 marker 的 compaction request 应计 0"，而那正是 Codex 指出的 #4。已改为期望 1，并补一条"有 marker 时计 0"的反向断言。

#### 一处探针夹具错误

**7.** 我最初的复现夹具写的是 `subCalls:[{callId:"k",...}]`，缺 `kind:"tool-result"`，于是 `subDetailOf` 走 running 分支、`resultText` 为空，导出里根本没有那一行——探针看起来"复现不了"。补上 `kind` 后立刻复现。**Codex 原始报告给的也是这个不完整形状**，所以它那条的复现路径其实和它描述的不完全一样；缺陷本身是真的。

#### 现状

```
确证 0 / 反驳 11（每一项独立探针）
守卫 91 → 92 道（新增 AUDIT1，内含 8 组子断言）
build / provenance 一致 · smoke 通过 · browser-check PASS（12 项）
```

### 13.16 真宿主回归：8 处修复在真实会话上生效（2026-11-21）

修完 8 条后不能只看 harness——§13.07 的教训是 dev 构建会骗人。这次在**真宿主**（`dsh web`、真实 53 站会话、生产构建）上实测：

| 检查 | 结果 |
|---|---|
| 面板挂载 | `root: true`，53 个站点 |
| 运行时错误 | `window.__errors` = **0** |
| KPI tiles | `2轮次 / 48步骤 / 47工具 / 0错误 / 7.7 min / 18.6M请求 tokens / 21k生成 tokens` |
| 点站点看详情 | 选中 idx 3，详情含 `步骤 3 ✓ 已完成 / ⏱ 69,018 ms / ⚡ 146.0 tok/s` |
| 模型名 | 详情显示 **`deepseek-v4.1-flash`**（#5 的 `providerMetadata.model` 在真机生效） |
| 单步导出 | 点击后捕获剪贴板内容 **2301 字符**，`# 单步复盘 · 步骤 175.3` + 锚点 `tvp1:e56236`，零错误 |

KPI 里 18.6M / 21k tokens 说明 #8 的 usage 汇总在真实数据上确实产生了非零值——这条修复在真机上看得见。

**注意**：本次导出内容的 `hasCutMarker = false`。这是符合预期的——那一步没有超过 160 字符的子调用结果，所以不该出现截断标记。截断标记的正确性由 `AUDIT1` 守卫（500 字符夹具）证明，不是在这次真机抽样里证明的。

### 13.17 自查 §13.15 的修复边界（15 组用例，全过）（2026-11-21）

等 Codex 评审时我自己先按它的三个追问方向做了边界自查。全过，但过程值得记：

#### orphan id / displayCallId

| 输入 | 结果 |
|---|---|
| `seq` 是 Symbol | `["otx0","otx1"]` 唯一且是字符串 |
| `seq` 是 NaN | `["otx0","otx1"]` 唯一 |
| `seq` 重复数字 | `["ot50","ot51"]` 唯一 |
| `callId` 是 Symbol / BigInt / number / boolean / function / object | `"Symbol(s)" / "5" / "123" / "true" / "[function]" / "[object]"`，都不抛 |

`typeof NaN === "number"`，所以原表达式会走进 `String(NaN)`；靠 ordinal 后缀仍然唯一——这是**巧合**而不是设计，记在这里：如果哪天去掉 ordinal，NaN seq 会立刻撞 id。

#### sub-call 截断标记

| 情形 | 标记 |
|---|---|
| 恰好 160 字符、单行 | **无**（正确：没被截断就不该报截断） |
| 161 字符、单行 | 有 |
| 多行（首行 50 字符） | 有（正确：只导出了第一行） |

#### partial 去重（改为按内容后是否过头）

| 情形 | 结果 |
|---|---|
| partial 重复 durable 的 `"A"` | `["A"]` —— 没重复 |
| durable `"A"` + partial `"B"` | `["A","B"]` —— 新内容保留 |
| partial 两段都是 `"X"` | `["X"]` —— 相同文本只留一次 |
| partial 重复 reasoning | 只留一份 |

#### KPI usage（不双计、不漏计）

| 场景 | tokensIn / tokensOut |
|---|---|
| 只有 node usage | 10 / 7（修复前是 0/0） |
| 只有 request usage | 20 / 3 |
| 两者都有且**不同** | **20 / 3**（request 优先，与详情面板一致，不累加） |
| 两者都无 | 0 / 0 |

#### compaction request 计数

| 场景 | unplaced |
|---|---|
| 1 请求 + 1 marker（replacementSeq 匹配） | 0 |
| 2 请求 + 1 marker（同 seq） | **1**（另一条确实没落地） |
| 0 请求 + 1 marker | 0 |
| 1 请求 + 0 marker | 1 |

### 13.18 自查又抓到 §13.15 #10 引入的重复显示（2026-11-21）

§13.15 我把"非字符串 callId 的 tool-result 进 orphan"当作修复。自查发现它**制造了重复**：

```
工具调用 callId = Symbol("dup")，结果 callId 同一个 Symbol
修复后：
  tool cells:      [{"name":"bash","running":false,"result":""}]   ← 空结果的工具卡
  orphan stations: [{"name":"bash","result":"OUT"}]                ← 同一份输出
```

同一个结果出现两次，其中一次看起来像"没有输出"。

根因不在 orphan 那条，而在**结果索引只收字符串 callId**（`typeof n.callId === "string"` 才 `resultsById.set`）。于是 Symbol 结果永远无法被 `takeResult` 认领 → 既留在 orphan 池里，又让对应的 call 拿不到结果。

修法：**Map 本来就支持任意键**，去掉 `typeof === "string"` 限制，直接以原值为键；`runningById` 同理。修后：

```
tool cells:      [{"name":"bash","running":false,"result":"OUT"}]
orphan stations: []
```

新守卫 `AUDIT1 (6b)` 钉住"非字符串 callId 必须与自己的结果配对，且不得同时出现在 orphan"。变异回旧写法：

```
AUDIT1 a Symbol callId did not pair with its result: [""]
```

#### 教训

**修"数据丢失"容易造成"数据重复"。** §13.11 是同类问题的另一次（改成了错误的一条优先）。两次都是：改动的方向对，但只盯着"别丢"，没检查"会不会多"。

### 13.19 Codex 复核 §13.15–13.18：5 条问题，其中一条是我在**固化自己的误报**（2026-11-21）

请 Codex 复核 454e8d0 与 1fe11f0。它报了 4 条，随后自己补发一条更正（说明前一条报告不应直接采用）。我逐条复现：

| # | 严重度 | 问题 | 我的复现 | 采纳 |
|---|---|---|---|---|
| 1 | **P1** | 重试请求被计入 `unplacedRequests`，且 `LOSS1` 守卫**正期望这个误报** | `status=ok unplaced=1`（旧行为 0） | ✅ |
| 2 | P2 | partial 两个独立 text 块内容相同 → 被合并成一个 | `["X"]` | ✅ |
| 3 | P2 | orphan id 用全局 ordinal，分页后不稳定 | `ot1000` → 加入更早 seq 后变 `ot1001` | ✅ |
| 4 | P2 | `callKey` 用 `String(callId)`，两个不同 Symbol 同描述被合并（仅 runningCalls 路径） | `["alpha"]` | ✅ |
| 5 | P3 | 注释仍写 "earliest / shift"，实际是 `pop` | — | ✅ |

它同时确认了 8 项修复正确（retry 显示 ok、usage 三种情形 10/7 · 20/3 · 20/3、compaction 计数 1/0/1、providerMetadata、orphan name、160/161/多行截断、各类 callId 转换、相同 Symbol 配对）。

#### P1：这是本轮最该记住的一条

我在 §13.09 把"同一 turn:step 的第二条请求"当成"丢数据"来修，于是把它计入 `unplacedRequests`——**但那是重试，步骤是存在的**。结果：一个完全健康的"失败后重试成功"的日志，头部会冒出"有 1 个请求没有对应步骤"的警告。旧 `Map.set` 报 0。

更糟的是我写了 `LOSS1` 断言 `expected 1`，**把误报固化成契约**。Codex 明确指出"守卫期望 1 是错误行为"。

修法：区分两种 leftover——
- **匹配过的 bucket 里的剩余** = 重试，不计数（恢复旧语义）
- **从未匹配过的 bucket** = 真的没有对应步骤，计数（`EXPORTDRIFT1` 守的就是这条）

我第一版把两者一起不计数，`EXPORTDRIFT1` 立刻变红——**是它拦住了我的过度修正**。

#### 其余四条

- **P2a**：`existingTexts` 在循环里把自己也加进去，于是同内容的第二块被自己的集合挡住。改为只与 **durable 快照**比对。
- **P2b**：`ot${seq}${全局ordinal}` 的 ordinal 会随更早的 seq 插入而整体后移，而 station id 同时是**选择 pin 的身份**（代码注释自己写着"unique AND stable across rebuilds"）。改为按 seq 值计数：`ot100` 恒为 `ot100`，重复 seq 才加 `_1`。
- **P2c**：`callKey = String(callId)` 把两个 `Symbol("same")` 合成一个键。改为：字符串保持原样，非字符串用 Map 分配稳定序号。顺带发现 `test/smoke.test.cjs` 里名为 "a Symbol running call id" 的夹具**实际传的是 `runningCalls: []`**——名不副实，所以这条一直没被测到。已改成真正传入两个 Symbol running call。
- **P3**：三处注释写着 earliest/shift，实际是 `pop`，已改。

#### 变异证据（4 条全红）

```
orphan id 改回全局 ordinal → AUDIT1 an orphan id changed when history was prepended
partial 同文块合并        → AUDIT1 two identical partial parts collapsed: ["X"]
callKey 改回 String       → EXPORTLEAK1 distinct Symbol running calls collapsed: ["alpha"]
重试计入 unplaced        → LOSS1 a retried step must not be reported as unplaced: got 1
```

#### 教训

**连续两次**都是"我的守卫在断言错误行为"（先 `UNPLACEDREQ1`，再 `LOSS1`）。两次的共同点：我在修一个缺陷时，顺手给"修复后的样子"写断言，而没有先确认那个样子**本身是不是对的**。

### 13.20 复核修复后的真宿主回归（2026-11-21）

在 168e90f 上重跑真宿主（`dsh web`、生产构建、真实 127 站会话）：

| 检查 | 结果 |
|---|---|
| 站点数 | **127**（`.dstv_station` 与 `[role=option]` 一致） |
| 运行时错误 | **0** |
| KPI | `3轮次 / 112步骤 / 111工具 / 0错误 / 1.1 h工具总耗时 / 48.1M请求 tokens / 56k生成 tokens` |
| 点站点 | 选中 idx 5，详情显示 `步骤 4 ✓ 已完成 / ⏱ 9,371 ms / ⚡ 219.8 tok/s / 🤖 deepseek-v4.1-flash` |
| 未匹配请求 chip | 显示 **1** |

那个 "1" 是**合理**的：视图头部有"⬆ 加载更早历史"，说明当前是窗口后缀，窗口外的步骤对应的请求自然没有可对应的 station。这正是该 chip 的语义。

**一处过程记录**：第一次采样拿到 `stations: 0`，我一度怀疑是自己的改动打断了站点装配。复查发现是**采样早于数据到达**（面板已挂载但 store 还没推快照）。隔一次查询即为 127。
教训：真宿主采样要等数据就绪，不能只看 `root` 是否存在——`root` 真不等于 `stations` 有值。前面 §13.16 也踩过同一个（那次是 `stations: 0` 等一会儿变 53）。

### 13.21 Codex 第二轮复核：2 条，含一处我自己引入的新碰撞（2026-11-21）

复核 168e90f 后它报 2 条，并确认了 3 项（三条同 key 请求 `unplaced=0`、两条未匹配 `unplaced=2`、partial `XX` 两 cell、orphan id `ot100`/`ot50,ot100`/`ot100,ot100_1`）。

| 严重度 | 问题 | 我的复现 |
|---|---|---|
| P2 | `callKey` 给非字符串分配的序号 `#1` 与**真实字符串 id `#1`** 撞成同一个键 `1:#1` | 混合 running pair 只输出 `["string-id"]` |
| P3 | 注释仍写 "consumes the earliest"，实际是 `pop()` 取最新 | — |

#### P2 是我自己上一轮修出来的新碰撞

上一轮为区分两个 `Symbol("same")`，我给非字符串分配了 `${turn}:#${ord}`。但字符串 id 本身可以是 `#1`，于是 `"1:#" + 1` 与字符串 `"#1"` 的 `"1:#1"` 完全一致——**修 A 类碰撞引入了 B 类碰撞**。

修法：改成 `${turn}:~${ord}`。`~` 不是 `callId` 里会出现的前缀……这句其实是错的，字符串 id 完全可以是 `1:~1` 之类。正确说法是：序号键与原始字符串键分处两个命名空间，`~` 只是让两者在**常见输入**下不撞；真正的保证来自"字符串走原样、非字符串走序号"这条分支本身，而分支内部再加一个不太可能出现在 id 里的前缀只是降低偶然重合概率。

守卫 `EXPORTLEAK1` 已补混合用例。变异去掉 `~`：

```
EXPORTLEAK1 a string id collided with a non-string ordinal: ["string-id"]
```

#### 又一次同类模式

三次被指出的问题里有两次是「我的守卫在断言错误行为」，一次是「我的修复引入新碰撞」。共同点仍是**只考虑了修复目标那一面**。

### 13.22 自查：`~` 前缀不是真正的隔离（待修，2026-11-21）

§13.21 我用 `${turn}:~${ord}` 修掉了字符串 `#1` 与序号 `#1` 的碰撞，并在那时就写下了"`~` 不会出现在 id 里"——**这句话是错的**，字符串 callId 可以是任意字符，包括 `~1`。

```
字符串 callId "~1"  → 键 "1:~1"
第一个非字符串 id    → 键 "1:~1"   ← 仍然撞
```

`EXPORTLEAK1` 的混合用例只测了 `#1`，所以它会绿——**守卫覆盖的是我想到的形态，不是全部形态**。

真正的隔离不能用拼接字符串，而要用**嵌套 Map**：外层按 turn，内层直接以原始 `callId` 为键（Map 的 SameValueZero 天然区分 `"~1"` 与任何 Symbol）。这样两个命名空间在类型层面就不存在，而不是靠"前缀不太可能出现"。

Codex 收尾复核**独立复现了同一条**（P2，结论"未收敛"），于是用嵌套 Map 修掉：

```js
// 外层 turn → 内层 Map(原始 callId → 计数)
const callsInTurn = (turn) => { ... };
const claimCall = (turn, callId) => { ... };
```

`callKey` 这个函数**整个删掉了**——不再有任何编码可撞。字符串 id `~1`、`#1`、`1:2`、`1:#1`、`1:~1` 与任意 Symbol 共存全部验证通过。

`EXPORTLEAK1` 的混合用例扩展为遍历这 5 种"像编码的字符串"，忠实回滚旧编码后翻红：

```
EXPORTLEAK1 the string id "~1" collided with a non-string ordinal: ["string-id"]
```

（第一次变异没红，原因是我把序号写成 `flatCalls.size + 1`，每次调用都变——那是**不忠实的变异**，不能算证据。重写成"字符串原样 + 每身份稳定序号"才干净翻红。）

### 13.23 跨 turn 隔离补测 + 一次不忠实变异的教训（2026-11-21）

嵌套 Map 的**外层维度是 turn**，所以补测了跨 turn 复用同一 callId：

| 场景 | 结果 |
|---|---|
| turn 1 与 turn 2 都用 callId `"dup"`，各带结果 | 两个 tool cell 各归各 turn，**orphan 0** |
| turn 1 与 turn 2 都有一条 `"same"` 的 runningCall | `r1`、`r2` 都在 |

变异：把外层键固定成 `"all"`（无视 turn）→

```
Error: live running count: 2
```

被既有的 running-count 守卫先拦下。这说明 turn 维度**本来就**有守卫覆盖，不是我新加的那条在独撑。

#### 又一次不忠实变异

本轮我为 `~` 碰撞写的第一版变异把序号写成 `flatCalls.size + 1`，每次调用都变，于是**没有任何碰撞**，守卫自然不红。我当时差点当成"守卫没覆盖"。

判定标准应该是：**变异必须忠实还原"被修掉的那个实现"**，而不是"随便改成错的看看会不会红"。改错的方式错了，红不了是理所当然的。

三次不忠实变异的记录：① 只改 producer 不改 consumer（TypeError）；② 序号自增导致不撞；③ 本条。

### 13.24 收敛确认：Codex 判定收敛 + 最终真宿主验收（2026-11-21）

#### Codex 最终复核

在 cfc50e1 上独立验证：五种"像编码的字符串"与 Symbol 共存、两个同描述 Symbol、重复字符串 id、跨 turn 复用同一 callId——全部正确，且与 cfc50e1^ 的非碰撞场景行为一致。结论原文：**"嵌套 Map 消除了碰撞并保持三源 claim 计数语义……P1/P2a/P2b/P2c/P3 与本轮 P2 均收敛。未发现新问题。"**

它同时自己跑了 `build-client --check`、`provenance --check`、`node --check`、smoke，全部退出 0。

#### 最终真宿主验收（dsh web，生产构建）

| 检查 | 结果 |
|---|---|
| 站点数 | **184** |
| 运行时错误 | **0** |
| KPI | `2轮次 / 161步骤 / 160工具 / 0错误 / 2.1 h工具总耗时 / 64.4M请求 tokens / 77k生成 tokens` |
| 点站点 | 选中 idx 7，详情 `步骤 6 ✓ 已完成 / ⏱ 18,530 ms / 首 token 18,513 ms / 🤖 deepseek-v4.1-flash` |
| 单步导出 | 捕获 **18,331 字符**，首行 `# 单步复盘 · 步骤 176.6` |

#### 全程总计

- 审计缺陷 **11 条**（10 确证 + S2）全部修复，检测探针 11/11 全绿
- 复核又发现 **7 条**（P1×1、P2×5、P3×1），全部修复
- 我自查另发现 **3 条**（§13.11 重试回退、§13.18 重复显示、§13.22 编码碰撞），全部修复
- 守卫 91 → **92 道**（内含多组子断言）
- 发布状态：**未发布**（未 push、未 `npm publish`、未打 tag）

#### 关于"收敛"这件事本身

四轮 Codex 复核，每轮都找到了真问题（4 条 → 2 条 → 1 条 → 0 条）。这个递减序列本身比"一次通过"更有说服力——它说明前几轮的"绿"不是因为没有缺陷，而是因为没人从新角度去看。

### 13.25新一轮独立猎取：又找到4条静默丢失（2026-11-21）

用户问"还有其他问题吗"，我没回答"没有"，而是重新写了一组探针，针对**此前没测过**的输入形态。找到4条真缺陷 +2条待决策。

#### 已修4条

| # |问题 |复现 |变异后守卫 |
|---|---|---|---|
| A | **同一 station内两个同 callId的 tool-call块 → cell id重复**（React重复 key） | `{"ids":["tdup","tdup"],"unique":false}` | `HUNT2 duplicate cell ids: ["tdup","tdup"]` |
| C | runningCall的 `turn`是数字字符串 `"1"` → **整个在飞调用消失** | `[]` | `HUNT2 a string turn dropped the running call: []` |
| E | `argsRaw`是已解析的对象 →参数渲染成**空**，看起来像"没传参" | `{"args":"","ok":true}` →现在 `{"a":1}` | `HUNT2 non-string argsRaw rendered as empty: ""` |
| F |未知 `block.kind` → **整个块静默消失**，未来的新块类型会显示成"模型什么都没说" | `[]` →现在 `[{"text":"block.unknown · weird"}]` | `HUNT2 an unknown block kind vanished: []` |

**A是最严重的一条**：`cellId`对字符串 callId **完全忽略 ordinal**。§13.09曾把"两个同 callId的 cell共享 React key"记为残留意项，但那时以为它不可达——§13.09的②修复让 durable路径无条件 claim之后，它变成可达了。所以这是**我自己上游修复带来的暴露**，不是新 bug。

#### 待决策2条（没动）

- **B**：`reconstructMessages`遇到 `seq === null`的节点，会**越过 `beforeSeq`窗口头**（§13.12已记录）。`seq`为 null时位置未知，"放进这个请求的窗口"和"排除"都是猜测。需要定语义：宁可少显示，还是宁可显示可能属于未来的内容？
- **D（S1）**：子调用失败**不**提升 step的错误状态。顶层成功、子调用失败的 step在时间线/KPI上仍显示成功。这是**产品定义问题**——KPI的"错误"是否包含嵌套调用。Codex也把它列为疑似而非缺陷。

#### 过程失误

本轮我连续5次把 `> file2>&1`写成 `> file2>&1`，导致读错文件名、多次重跑。纯手误，但浪费了时间；教训是 shell重定向不要靠肌肉记忆。

### 13.26用真实数据决定 B / D要不要修（2026-11-21）

用户说"根据实际使用情况来决定"。这可以做，不该拍脑袋。

数据来源：`~/.dsh/sessions`，482个 zstd压缩会话文件，全部解压后用 Node逐条 JSON解析统计。

#### 总量

```
会话文件482（全部可解压）
记录总数808,376
会话 node记录151,977
```

#### B（`seq === null`越过窗口头）

```
缺 seq字段 :0
seq为 null :0 ←151,977条真实 node里一次都没有
```

#### D（子调用失败不提升 step错误）

```
tool/result记录71,444
其中带 subCalls0
全库 "subCalls"出现次数1（且这1次是某个会话在阅读本插件源码时的文本内容，不是数据字段）
全库 "runningCalls"出现次数0
```

#### 决定：两条都不改

- **B**：真实数据0/151,977。它只会出现在**手改/损坏**的日志里，而当前行为（保留该节点）至少不是丢数据。改成"排除"反而会引入隐藏，净收益为负。
- **D**：`subCalls`在持久化日志里**根本不存在**（唯一命中是源码文本）。`runningCalls`也从不落盘。于是我担心的"顶层成功、子调用失败的 step显示成功"这个谎言，在真实数据上**没有素材可撒**。为一个不存在的形态改 KPI口径，风险大于收益。

#### 这两条的处置

不改代码，改为**记录实测依据**。这样将来如果 DSH真的开始持久化 `subCalls`，这份扫描脚本和基线数字可以直接复用来判断要不要跟进。

#### 顺带得到的两个事实

1. **`runningCalls`从不落盘**——它只存在于实时快照里。所以 §13.15的 #10/§13.19的 P2c那些 runningCalls路径的修复，只在**流式进行中**有用，离线回放永远碰不到。
2.真实日志里 `tool/result`有71,444条，**没有一条**带嵌套子调用。说明"子调用"这个 UI概念目前只能靠实时数据触发。


### 13.27命名口径统一（2026-11-21）

此前项目有**三套名字**并存：

|对象 |旧值 |
|---|---|
|本地目录 | `dsh-trajectory-traceview` |
|包名 /插件 id | `dsh-trajectory-traceview-plus`（4710cb7起） |
| GitHub仓库 | `MisonL/dsh-trajectory-traceview` |
| `repository.url` |指向不带 `-plus`的仓库 |

方向只能是**向 `-plus`靠**：去掉 `-plus`会与上游 `AFAP/dsh-trajectory-traceview`撞名，失去并存安装能力（`-plus`后缀正是4710cb7为并存而加的）。

#### 实际执行

1. GitHub仓库改名 → `MisonL/dsh-trajectory-traceview-plus`（旧名由 GitHub自动重定向）
2.本地目录 → `<repo>`
3. `git remote origin`、`package.json repository.url`同步
4. README ×2的 Release徽章与链接改新仓库（**上游 AFAP引用保持不变**，那是事实陈述，不是自指）
5. `docs/DESIGN.md`4处硬编码旧路径改为新路径
6. `~/.dsh/profiles/web`：`link:`依赖值与 `node_modules`软链一并重建

#### 验证

从**新路径**重跑全部门禁，全部 exit0：

```
build-client --check一致
node --check OK
provenance --check exit=0
smoke exit=0（93道守卫）
browser-check exit=0
```

真宿主（新起的实例，读的是新路径的 `link:`）验证：插件正常挂载，**64站点 /零运行时错误** / KPI `2轮次58步骤57工具0错误26.4M请求 tokens`。

#### 留档

`npm publish`时 npm曾会警告 `repository.url`与包名不符；现在两者一致，该警告消失。


### 13.28发布前最终四维度审查（2026-11-21）

用户要求最后一次全维度全场景审查，并让 Codex独立复看。我按四个维度各自建了独立探针。

#### 维度1数据正确性：15/15通过

锚点文法往返可逆、锚点唯一、station id唯一、cell id唯一、同文两段都保留、
KPI usage三种来源口径一致（只有node/只有request/两者都有）、
导出含全部站点种类（用户/助手/错误/重试/压缩/孤儿）、分页 prepend后新站 id保留。

#### 维度2崩溃与坏输入：20组全过

覆盖 Symbol / BigInt / NaN / Infinity /循环引用 /函数 /60层深嵌套 /1MB文本 /
blocks是字符串 /字段是对象 /callId是对象 /subCalls循环 /全字段都怪。
**0崩溃**，且导出与单步导出在这些输入下都不抛。

#### 维度3真宿主交互：全部正常

|场景 |实测 |
|---|---|
|回放 |点 ▶变 `❚❚`，索引0→1→2推进；暂停后保持 |
|速度 | ×1→×2可循环 |
|时钟轴 | ⏱等距→⏱按时钟 |
|轮次跳转 | ⇤/⇥正确（2→59，59→0） |
|键盘 | Home→0；PgDn→59；PgUp→0；**End→总览态（`aria-selected`全 false是设计如此**，源码有注释） |
|加载更早 |335→400，带 `⏳正在加载更早历史…`禁用态（首次测94→94是因为它比我等的1.5s慢） |
|复制锚点 | `tvp1:e59222` |
|深链 |写入 hash后恢复到 idx310 |
|单步导出 |5,569字符 |
|整段导出 |119,584字符，首行 `#会话轨迹导出` |
|跟随模式 | ⇣ `aria-pressed=true` |

响应式：1440/1024/900/768/720/600/390七档，**均无横向溢出**，无未被裁剪的超宽元素。

#### 维度4发布卫生：31/31通过

files白名单覆盖全部必需文件且真实存在；name与 repository.url一致；
engines.dsh锁定；MIT；上游 AFAP署名保留；version出现在 CHANGELOG；
README宣称的12项功能在源码中都有实现。（该项第一次报"原始请求未实现"是**我的探针漏拼了
00-locale.js**，补上后通过——探针自身的假阴性。）

#### 修的两条

**① a11y：面板缺少 landmark**

axe4.12.1在真宿主实跑，`region`规则把面板内每个内容节点都列出来（27 nodes）——
因为宿主没有 `<main>`，面板继承了这个违规。给 `.dstv_root`加 `role="region"` +
`aria-label`后实测：

```
region违规节点27 →6（剩下6个全属宿主侧栏），dstv_元素从违规清单中完全消失
```

守卫：`browser-check`新增第13项断言。变异（移除 role）后：
`✗ the panel root is not role=region (axe region violation returns)`

**②性能守卫在负载下抖动**

`P1 projection scales worse than linear`在我同时跑浏览器宿主和 Codex时曾以
ratio3.01（阈值3）失败一次；空载复跑5/5通过，比率2.02。

这是**守卫质量问题**不是产品回归：单次计时断言在忙碌机器上会翻。改成两轮独立测量、
任一轮达标即通过——真 O(n²)是确定性的，两轮都会红。
控制流已验证（临时把阈值降到1，报错文案为 "in BOTH rounds"）。

#### 过程中的失误

-我的 Python补丁第一次**静默没生效**（三处替换全没匹配上），但断言只查了 `className`数量，
所以打印了"已加"。第二次改用逐行插入并断言插入数=3才真正落地。
-变异"移除 role"第一次跑 exit=0——因为 `browser-check`读的是已构建的 `lib/client.js`，
我没先 `build-client`。**变异前必须重建**，否则测的是旧产物。


### 13.29 Codex独立审查找到的3条真缺陷（2026-11-21）

独立审查（四个维度）在本轮又找到3条**确认可复现**的缺陷，全部已修 +变异守卫。

#### F1【P2】`requests[].step`是 Symbol →整个投影抛异常

```
TypeError: Cannot convert a Symbol value to a string
 at deriveTraceTree (traceview-helpers.js:1139:32)
```

崩溃点是 `` const rk = `${r.turn}:${r.step}` `` ——模板字符串遇到 Symbol会抛。
我此前把 nodes侧的 turn/step归一化了，但**请求侧的键拼接漏了**。

修法：`const stepNo = seqOf(r.step); if (stepNo === null) { unplaceableRequests +=1; continue; }`。
无法定键的请求计入"没有对应步骤"的提示，而不是让整块面板白屏。

变异（忠实回滚整段，含提前返回）：干净翻红，报 `Cannot convert a Symbol value to a string`。

#### F5【P2】partial（流式）分支丢弃未知 block kind

durable分支我这轮已改成 `[未知内容] · <kind>`，**streaming分支没同步**：

```
partial blocks [{"kind":"future"},{"kind":"file"}] → cells []
```

用户看到的是"模型这一步什么都没说"，而实际有内容。修法与 durable一致，
实测变成 `block.unknown · future` / `block.unknown · file`。

变异（把新分支条件改成 `false`）：`CODEXF the streaming branch dropped unknown block kinds: []`。

>这类"改了一处、漏了同构的另一处"在本项目已出现多次（§13.25的C、§13.29的F5）。
>经验：修一个分支时，**先 grep出所有同构分支**。

#### F3【P3】非对象请求行被静默丢弃

`safeList`在设计上就过滤非对象（其他调用点需要对象），于是 `requests:[null]`、
`requests:["x"]`直接消失，**既没显示也没计入 unplaced**，日志看起来是完整的。
nodes侧有 `nodeStats.invalid`会报，requests侧不对称。

修法：在构造请求列表时显式计数（不改 `safeList`，那会波及全部调用点）。

变异：`CODEXF a null request row was not counted:0`

#### 未采纳的两条

- **F4**：`tvp1:cfoo#bar`被解析成 `callId="foo"` + `hint="bar"`。这是**文法设计**：
`#`是"提示后缀"分隔符（`tvp1:e123#说明`）。callId含`#`属文法不支持的形状，
且**没有任何代码路径会生成`c<callId>`锚点**（`anchorOf`只产出 `e<seq>`/`p<turn>s<step>`）。
真实宿主 callId形如 `call_00_g4oU889k5HevUSW2ETYJ7473`，不含`#`/`%`。
记录为已知边界，不改。
- **F2**：orphan站的 subCalls不作为子站点投影。这与"孤儿工具结果"的设计一致
（它本来就是一个孤立结果卡片），不改。


### 13.30我在修 F5时又引入一条回归，被下一篇复核抓住（2026-11-22）

§13.29的 F5（partial未知块命名）修完后，我另起一个**聚焦**的复核worker（上一个
因为上下文烧到91%崩了）。它只看 `git show6287f2f`，一眼指出：

> F2在 `src/30-helpers.js:1463`的未知块条件未排除 `tool-call`，且位于1469工具分支之前，
>内存对比父提交确认 partial工具从 `tool/read/running=true`变为
> `assistant/block.unknown · tool-call`，已有 runningCalls时则多出未知内容卡。

复现（我自己跑）：

```
partial工具调用 → [{"id":"pu0","kind":"assistant","text":"block.unknown · tool-call"}]
running+partial同调用 → [{"kind":"tool","name":"read"},{"kind":"assistant","text":"block.unknown · tool-call"}]
```

**两条都错**：工具调用变成"未知内容"卡片；同一次调用在 runningCalls里也存在时，
还会多出一张假卡。

根因：durable分支我写的是 `kind !== text && !== reasoning && !== tool-call`，
streaming分支抄的时候**漏了第三个排除**，而它排在 `else if (kind === "tool-call")`
**之前**，于是把工具调用整个截走了。

修法：补上 `&& b.kind !== "tool-call"`。修后：

```
partial工具调用 → [{"kind":"tool","name":"read","running":true}]
running+partial同调用 → [{"kind":"tool","name":"read"}] ←不再有假卡
```

守卫：`CODEXF`增加 (b2)两条断言。变异时**只改 streaming那一处**（同串在文件里
出现两次，直接 replace会误伤 durable分支），用 `pu${`单元格定位回找：
`CODEXF the streaming tool call did not become a tool cell: [...block.unknown · tool-call]`

#### 这是同一个错误模式的第三次

|次数 |场景 |漏了什么 |
|---|---|---|
|1 |§13.25 C：runningCall的 turn归一 |`ensureTurn`那行还在用原始 `c.turn` |
|2 |§13.29 F5：durable加了未知块占位 |streaming分支没同步 |
|3 |本条：给 streaming补占位 |**条件漏了 tool-call** |

前两次是"漏了同构的另一处"，这次是"补的时候把条件写宽了"。结论一样：
**改一个 `else if`链，必须把整条链的分支和顺序一起看**。


### 13.31最终四维度审查的结论（2026-11-22）

#### 我这边的四个维度

|维度 |方法 |结果 |
|---|---|---|
|1数据正确性 |15条纯函数断言（锚点往返/唯一性/usage口径/导出覆盖/分页 id稳定） |15/15 |
|2坏输入 |20组（Symbol/BigInt/NaN/Infinity/循环/函数/60层嵌套/1MB文本/字段类型全错） |0崩溃 |
|3真宿主交互 |回放/速度/时钟轴/轮次跳转/键盘(Home End PgUp PgDn)/加载更早/复制锚点/深链(含刷新后恢复 idx118)/单步与整段导出/跟随模式 |全部正常 |
|3b响应式 |1440/1024/900/768/720/600/390七档 |无横向溢出 |
|4发布卫生 |files白名单/元数据一致/上游署名/CHANGELOG/README宣称的12项功能 |31/31 |

#### Codex独立审查（两个worker，第一个因上下文耗尽崩溃）

它找到并被我确认修复的：
- **F1** `requests[].step`是 Symbol →抛异常（`${turn}:${step}`模板）
- **F3**非对象请求行被 `safeList`静默丢弃、不计数
- **F5** partial未知块丢弃（durable已修、streaming漏了）
- **F5回归**我修 F5时条件没排除 `tool-call`，把流式工具调用变成"未知内容"卡（§13.30）
- **测试夹具**三处 `jsxs: rtX.jsx`别名错误，刷13条 React警告，**会掩盖真实的 key/children警告**

它判"可发布"（限指定范围）。它对 F4（`#`作为 hint分隔符属文法边界，且无路径生成
`c<callId>`锚点）与 F5孤儿站设计两条"不修"决定**均表同意**。

#### 诚实标注未覆盖的部分

-真实宿主上的**剪贴板读取**无法在自动化环境验证（权限弹窗）；我用打桩验证了写入内容，
读取回填只能靠人工点击确认。
-屏幕阅读器（NVDA/VoiceOver）实际播报未验证，只验证了 ARIA属性齐全与 axe无违规。
-触摸手势（pinch/滑动）未测。
-深色主题下的对比度未做全量扫描（axe因背景合成报 incomplete，非违规）。
-`npm publish`未执行；发布包内容用 files白名单静态核对，未做真实 `npm pack`后安装验证。

#### 结论

**在当前可验证的范围内，没有已知的、在真实数据上可达的缺陷。**剩余风险集中在
"sighted/SR/触摸"这类需要人工确认的交互，以及发布包的实机安装。


### 13.32首发 npm 发布：0.10.0（2026-11-22）

#### 发布前的实测记录

|检查 |结果 |
|---|---|
|`npm whoami` |`mison` |
|registry 上是否已存在该包 |`E404`，首发 |
|`build-client --check` |一致 |
|`node --check lib/client.js` |OK |
|`provenance --check` |OK |
|smoke |exit=0（93 道守卫） |
|browser-check |PASS（13 项） |
|`npm pack` 内容 |22 个文件：lib/、src/、scripts/、docs/、cordis.patch.yml、README×2、CHANGELOG、LICENSE、screenshot |
|夹带检查 |无 `test/`、无 `node_modules`、无 `.tgz` |
|tarball 装入干净消费者目录 |成功；`lib/client.js` 325,936 字节且含 `__ModuleLoader__` |

#### 版本号与标签

`0.9.29 → 0.10.0`。按 README §14 的号段规则，这次含新增能力（以及一批崩溃/数据正确性修复），
取 **minor**。

GitHub 侧同步：`main` 推到 `e256009`，tag `v0.10.0` 已推送（`refs/tags/v0.10.0`）。

#### 发布

```
npm publish → + dsh-trajectory-traceview-plus@0.10.0
package size 931.8 kB / unpacked 1.7 MB / 22 files
shasum fabb2edf7783828f29923b01b1e1eafe8c1bac68
```

#### 发布后验证

`npm view ... version` 立刻返回 `0.10.0`，但**从 registry 安装有传播延迟**：
连续 6 次 `npm install`（每次间隔 15s）都报 `notarget`，第 7 次加 `--prefer-online`
并清掉 `node_modules`/`package-lock.json` 后成功。

装到干净目录后实测：

```
version 0.10.0 | engines.dsh =0.2.2-rc.2
host apply 是函数: true
client.js 325,936 字节 | 经典脚本: true
cordis.patch.yml / CHANGELOG.md / LICENSE / README.md / src/30-helpers.js / docs/PROVENANCE.md 全部存在
```

#### 一个过程教训

发布后第一次安装验证连续失败 6 次，我差点把它当成"发布包有问题"。实际是 **npm registry 的
缓存/传播延迟**：`npm view` 走的是一个路径，`npm install` 的解析走另一个（本地缓存优先）。
用 `--prefer-online` 并清掉 lockfile 才看到真相。

**教训：`npm view` 能看到 ≠ `npm install` 能装到。**两者要分别验证。


### 13.33真机安装验证：registry 包能被 DSH 装进独立 profile（2026-11-22）

§13.32 只证明了「从 registry 能 `npm install` 进一个空目录」。那不是 DSH 的安装路径。
这一步补上真正的验证：让 `dsh plugin` 把**发布包**装进一个独立 profile。

#### 做法

不动用户现有的 web profile（那里是 `link:` 指向本仓库的开发态）。新建临时 profile：

```
dsh plugin --profile releasecheck add --save-exact dsh-trajectory-traceview-plus@0.10.0
```

`dsh plugin add` 是转发给 pnpm 的，所以语法以 `--help` 为准，不靠猜。

#### 结果

|检查 |结果 |
|---|---|
|本机 `dsh --version` |`0.2.2-rc.2`，与 `engines.dsh` 钉版一致 |
|安装解析版本 |`0.10.0` |
|engines / peer 警告 |**无** |
|lock 里的 engines |`dsh: =0.2.2-rc.2`、`node: >=24.9.0` |
|包内关键文件 |`lib/client.js` 325,936 / `cordis.patch.yml` 580 / `CHANGELOG.md` 1,825 字节 |
|`node --check lib/client.js` |通过 |
|`dsh plugin --profile releasecheck list` |列出该插件 |
|`dsh --profile releasecheck --dump-config` |生成**启用的** `dsh-trajectory-traceview-plus` 行 |

#### 清理（我逐条复核过，不是只听报告）

|断言 |复核结果 |
|---|---|
|临时 profile 已删除 |`~/.dsh/profiles/releasecheck` 不存在；现存只有 desktop/dsh-tui/headless/node_modules/web |
|无残留进程 |`pgrep -fl releasecheck` 无输出 |
|未碰 3080 |worker 没有启动宿主，只用 `--dump-config` 做静态确认 |
|web profile 未被动 |仍是 `link:<repo>` |
|仓库未被改 |工作区 0、HEAD 仍是 a147246 |
|registry 真实可达 |`npm view --prefer-online` → `0.10.0` |

#### 这一步补上了什么

之前所有验证都在"源码态 + 浏览器 harness"里完成。这一条第一次回答：
**一个普通用户 `dsh plugin add` 这个包名，能不能真的装上、能不能被 loader 认成有效插件行。**
答案是能。

仍然没验证的：装好后**在浏览器里点开「轨迹视图」**是否正常。那需要另起宿主，
而本机的 3080 是用户正在用的实例，不值得为验证去动它——`browser-check` 已经在
同一份 `lib/client.js`（325,936 字节，与发布包逐字节相同）上验过 13 项行为。


### 13.34补上 CI，并用一次故意的红灯验证它真的会红（2026-11-22）

此前整个仓库**没有任何 CI**（`gh run list` 空、`actions/runs total_count=0`）。
README §14 自己写着「版本号与 tag 不一致 → 暂无自动检查，人工确认」——
这类失败是静默的：`npm publish` 不要求 tag 存在，tag 也可以指向一个
`package.json` 仍是旧版本的提交。

#### 加了什么

|文件 |作用 |
|---|---|
|`.github/workflows/check.yml` |push main / pull_request / tag / 手动触发；5 步门禁（**后扩至 7 项**，见 §13.35 之后的两道文档校验；**再扩至 8 项**，加 §13.42 的 `readme-numbers`）|
|`scripts/version-check.mjs` |F1 tag 指的版本与提交不符；F2 CHANGELOG 缺条目；F3 版本倒退 |
|`package-lock.json` |CI 用 `npm ci` 所需的锁文件 |

三条失败条件逐条变异验证，均翻红且文案准确。无 tag 时只提示不失败
（开发中先改版本后打 tag 是正常状态，不能训练人忽略红灯）。

workflow 里显式 `npm ci --include=dev`，注释写清原因：
这台机器 `NODE_ENV=production`，`npm ci` 会因此跳过 devDependencies，
而 smoke 需要 react/react-dom 做 Markdown 静态渲染。

#### 两处只有新克隆才暴露的问题

我在本地跑全绿，push 后自己在 **fresh clone** 里按 CI 顺序复跑，才发现：

1. **PROVENANCE 过期**：我上一条提交新增了三个受跟踪文件，但没重新生成
   `docs/PROVENANCE.md`——它列的就是「相对上游新增的文件」。本地之所以绿，
   是因为那次 `--check` 跑在提交**之前**。新增文件后必须重跑 provenance。

2. **smoke MODULE_NOT_FOUND**：`NODE_ENV=production` 让 `npm ci` 不装 devDeps。
   报错栈指向第 1725 行一个懒加载 require，完全看不出根因。
   修法：workflow 显式 `--include=dev` + smoke 开头 `require.resolve` 预检，
   缺依赖时直接说原因和命令。

修完后再在第二个 fresh clone 跑，五步全绿。

#### 真实 CI 结果

```
push eec67b5 → GitHub Actions run 45026664312 → completed / success
各步骤（checkout / setup-node / Install / build --check / node --check /
provenance --check / version-check / smoke）全部 success
```

workflow 在 GitHub 上状态 `active`。

#### 红灯验证

只证明"绿灯"不够——CI 也必须能被真实破坏。我建了 `ci-selftest` 分支，
**故意只改 `src/00-locale.js` 而不重建 `lib/client.js`**（这是本项目最常见的
事故：编辑 src 以为生效了，但发布的还是旧 bundle）。

又临时把 workflow 的 `branches` 扩到该分支以触发它。

结果：

```
run 45029185542 → completed / failure
失败步骤：5. Generated bundle matches src/ — failure
后续 6~9 全部 skipped（门禁按预期短路）
```

删掉自测分支后复查：main=eec67b5、origin/main 同步、工作区干净、
main 的 CI 仍是 success。

#### 未做

- **tag 触发路径未单独验证**：workflow 声明了 `tags: ['v*']`，但为验证而强推 release tag
  不合适；下次正常打 tag 时自然验证。
- **browser-check 没纳入 CI**：需要真实 Chrome/CDP，且 flaky 会训练人忽略红灯。
  发布前在本地跑它（13 项），已实测。


### 13.35 CI 连红三次的根因：检查对象本身是错的（2026-11-23）

#### 表象

同一处 `Provenance is not stale` 红了三次：

| 提交 | 我的处理 | 结果 |
|---|---|---|
| 新增 CI 文件 | 重新生成 PROVENANCE | 下次又红 |
| 新增 doc-ref-check | 重新生成 + 把 `provenance --check` 加进 `npm run check` | **还是红** |
| 新增 doc-heading-check | 本地 `npm run check` 全绿、`provenance --check` 也绿 | **push 后仍然红** |

第二次之后我以为已经封死了：本地能复现 CI 的这一步，就不会再等推送才发现。
但 CI 继续红，而**本地始终是绿的**。

#### 根因

`provenance.mjs` 用这条命令列「本仓相对上游新增的文件」：

```
git diff --name-status --diff-filter=A v0.3.0
```

「新增」这个状态**要先入 index 才存在**。在提交之前跑它，新文件还是
untracked，`git diff` 根本看不见 → 生成的清单漏掉它 → 提交后清单就过期了。

于是形成固定形态：

```
本地：跑在 commit 之前 → 看不见新文件 → 清单与当时的工作树一致 → 绿
CI  ：跑在 commit 之后 → 看得见新文件   → 清单与提交树不一致 → 红
```

**这解释了为什么加多少遍 `--check` 都没用**——不是检查太晚，是检查的数据源
在那一刻就是残缺的。

#### 修法

新增文件改为三源并集：

| 来源 | 覆盖的情形 |
|---|---|
| `git diff --diff-filter=A` | 已提交 / 已入 index |
| `git diff --diff-filter=A --cached` | 已 add 未提交 |
| `git ls-files --others --exclude-standard` | 磁盘上存在、完全没 add |

第三个来源是缺失的那块。`--exclude-standard` 排除被 ignore 的本地杂物，
所以临时脚本不会被误计入。

#### 验证（这次做了真对照）

在全新克隆里新建 `scripts/new-file-probe.mjs` 但**不 add**，然后并列跑两种取法：

```
旧实现（只 git diff）看到未 add 的新文件: false
新实现（三源并集）看到未 add 的新文件: true
```

再做端到端：新建 → 提交前跑 provenance（清单里有它）→ add + commit →
`provenance --check` 通过。修复后 CI 绿。

#### 教训

1. **「本地绿、CI 红」不一定是环境差异**。这次两边跑的是同一个脚本，
   差别只在于**跑在提交前还是提交后**——检查脚本对时序有隐含依赖。
2. 把检查加进本地脚本（上一轮的做法）没有解决问题，因为**问题不在触发时机，
   在数据源**。诊断时该问「这个检查读的东西，在它跑的时候完整吗」，
   而不是「这个检查跑过了吗」。
3. 我第一次的反向验证是**无效的**：在已经 commit 过的克隆里对比，两实现都
   返回 true，看不出差别。必须回到「文件存在但未 add」这个精确状态才有信息量。
   ——这和 §13.23 那次「不忠实变异」是同一类错误：验证条件没还原到事故现场。


### 13.36 截图扩展名撒谎，以及 provenance 把改名当成删除（2026-11-23）

#### 表面问题：一个叫 .jpg 的 PNG

`screenshot/overview.jpg` 是自上游导入时就在的文件（与 `v0.3.0` **逐字节相同**）。
但它的真实格式是 PNG：

```
$ file screenshot/overview.jpg
PNG image data, 2879 x 1712, 8-bit/color RGBA, non-interlaced
```

浏览器和 GitHub 都按内容嗅探，所以**页面上看不出来**——这也是它能一直躺着不被
发现的原因。但按扩展名信任类型的工具会拒绝它（我自己的 `read_image` 就报了
「.jpg 声明的类型与字节不符」）。这类"只有机器会读到"的谎言值得修，因为它的
成本恰好落在自动化工具上。

处理：`git mv` 改名为 `overview.png`，两份 README 的引用同步改。

#### 顺带暴露的真问题：provenance 把改名记成删除

改完名再跑 `provenance.mjs`，文件级表格变成：

```
| `screenshot/overview.jpg` | 已删除 |
```

而新文件 `overview.png` **在「本仓新增」里根本没出现**。原因有两层：

1. 表格是逐条 `readFileSync(上游文件名)` 判定的，文件不在原名下就落进 `catch`
   → `已删除`。它对"路径"忠实，但对这份文档真正要回答的问题（**内容从哪来**）是
   误导的。
2. 「本仓新增」只收 `--diff-filter=A`，而 `git mv` 产生的是 `R`（rename），
   不是 `A`。所以它**两头都不在**——既没被记成上游文件，也没被记成新增文件，
   在一份"哪部分是上游的"文档里彻底消失。

这比原来的「扩展名写错」更严重：扩展名只是不好看，这个是**清单漏项**。

#### 修法

`fileRows` 在原名读不到时，先查 `git diff -M --diff-filter=R` 得到的
`旧名 → 新名` 映射；映射存在且新名确实在磁盘上，状态就写
「已改名 → 新名」，而不是「已删除」。`-M` 是 git 自己的相似度检测，所以
"改名 + 改内容"也能识别。

#### 验证（这次变异是有效的）

| 变异 | 期望 | 实测 |
|---|---|---|
| 基线（改名保留内容） | `已改名 → overview.png` | ✓ |
| 改成无关名字 `preview.png` | `已改名 → preview.png` | ✓ |
| 改名 + 追加字节（内容已变） | 仍识别为改名 | ✓ |

第一次尝试的变异**是无效的**：我把名字改回 `overview.jpg`，结果内容是上游原样，
于是走的是 `原样保留` 分支，根本没碰到改名逻辑。这和 §13.23、§13.35 是同一类
错误——**变异必须落在被测分支上**，否则"通过"没有任何信息量。

#### 同类的第三处：代码片段里塞反引号

写完这一节，我顺手搜了全文的「反斜杠 + 反引号」这种转义写法，发现还有两处：

- 第 2054 行：`toAssistantBlock` 那段 `case` / `text` 的代码片段
- 第 5326 行：表格里 `id: t${b.callId}` 那个模板字符串

Markdown 里**单反引号围起来的代码片段不能包含反引号**——它会在内层反引号处
提前闭合，剩下的反斜杠变成字面字符。这两处一直渲染成垃圾，而源码看起来完全
正常。

改用双反引号围栏即可。顺手把这条也加进 `doc-heading-check.mjs`：它现在同时
检查「标题不成标题」和「代码片段不成片段」，两件事的共同点都是**源码看起来对、
渲染出来不对**。变异验证：把其中一处改回单反引号 → 精确报 line 5326 并 exit 1。

#### 教训

1. **「文件不见了」有三种含义**：真删除、改名、被移动到别处。把它们压成同一个
   `已删除` 会让清单撒谎。凡是拿 `readFileSync` 判定存在性的地方，都该问一句
   「不存在时，它去哪了」。
2. `git` 的 `A` 与 `R` 是两个不同的事实。用 `--diff-filter=A` 统计"新增"时，
   改名过去的文件会被**静默丢弃**，而丢弃是无声的。
3. 「页面上看不出来」不等于没问题。这里的两个缺陷都只能被**工具**发现——一个
   被图片读取器发现，一个被文档一致性检查发现。肉眼 Review 一万遍也看不见。


### 13.37 两个"总量"数字都在撒谎（2026-11-23）

#### 一、`browser-check` 报的「13 checks」不是检查项

收尾时顺手看了一眼这个数字的来源：

```js
console.log("browser-check: PASS (" + Object.keys(parsed.info).length + " checks recorded)");
```

`info` 是探针返回的**观测数据**（站点数、搜索命中、剪贴板内容……），
`Object.keys(info).length` 数的是**有多少组观测**，而断言在 `failures` 里——
`probe.js` 实际有 **47 条** `fail(...)`。

于是两处失真：

| 说法 | 实际 |
|---|---|
| 脚本输出「13 checks recorded」 | 13 组观测，47 条断言 |
| README「断言 13 项行为」 | 同一处，把覆盖面少报了 3.5 倍 |

而且这个数字**不会随断言增加而变**：往 `info` 里加字段它就涨，往里加十条断言
它一动不动。一个不受被测对象影响的指标，不该被读成覆盖率。

修法：脚本改说「13 observation groups recorded, 0 failures」；README 改说
「跑 47 条断言 / 记录 13 组观测」，两个数都摆出来。

#### 二、目录树里的「5 项门禁」停在扩容前

两份 README 的目录树注释写着 `CI：5 项门禁`，而 workflow 现在有 7 项——
本轮加的 `doc-ref-check` 和 `doc-heading-check` 没同步进去。

这类"同一个事实在文档里出现两次、只改了一处"的问题，是 §13.30 记过的
**结构性孪生**：正文（§14）改了，目录树的注释没改。

#### 三、所以把数字核对做成脚本

`numeric-audit` 从三处**真源**取值，再回头核对 README：

| 数字 | 真源 |
|---|---|
| CI 门禁数 | 解析 `check.yml` 的 `- name:` 行，减掉 Install |
| 本地步数 | `package.json` 的 `scripts.check` 按 `&&` 切段 |
| browser 项数 | 实际跑一遍 `browser-check`，从输出里取 |

核对时按**整行语境**分类，而不是看数字后缀——第一版只看后缀，把
「门禁本身是 7 项」误判成 browser 项数不一致。**审计脚本自己先错了一次**，
这正好说明为什么要用真源而不是靠读。

#### 教训

1. **凡是"总数"，都要问它数的是什么。** 13 和 47 都真实存在，但只有一个能
   描述覆盖面；选错那个，读者会以为测试很薄。
2. 文档里同一个事实写两遍，就有两处会过期。要么只写一处，要么让脚本核对。
3. 审计脚本也会有 bug。第一版误报说明：**报错时先怀疑尺子**，别急着改被量的
   东西。


### 13.38 `scripts/` 里躺着一条本机绝对路径（2026-11-24）

#### 怎么发现的

复查时我扫了全仓的绝对路径：

```
$ git ls-files -z | xargs -0 grep -lE '/Users/[a-zA-Z]+|/Volumes/'
docs/DESIGN.md
scripts/browser-harness.mjs
```

`docs/DESIGN.md` 里那些是本机实测记录，属于历史证据，合理。但
`scripts/browser-harness.mjs` 里这一条不是记录，**是逻辑**：

```js
const candidates = [
	process.env.DSH_THEME_CSS,
	"$NODE_HOME/lib/node_modules/.../design-platform.css"
];
```

更糟的是 `package.json` 的 `files` 包含 `scripts/`——**这一行会随 npm 包发布
给所有人**。任何别人跑 `browser-harness`，这条路径都不存在，于是静默落到
hand-written 的浅色值。

#### 危害不在"泄露用户名"

用户名在仓库作者信息里本来就有。真正的危害是**它让一项验证只在一个人机器上有效**：

harness 内联宿主真实主题样式表的目的是「两套主题都能如实演练」。硬编码路径在
别人机器上永远失败 → 别人跑出来的 dark 对比度结论是拿假数据得出的，而**脚本
不会报错，只在结尾印一句 FALLBACK**，很容易被忽略。

这和 §13.36 是同一类：**看起来在检查，其实检查的条件不具备**。

#### 修法：从 `dsh` 的真实位置推导

不 shell 出去调 `which`（要处理引号、平台差异，还会触发
`DEP0190` 警告），而是自己遍历 `PATH`：

```
for (const dir of process.env.PATH.split(path.delimiter)) {
  const real = fs.realpathSync(path.join(dir, "dsh"));   // <prefix>/bin/dsh
  // realpath → <prefix>/lib/node_modules/@deepseek-ai/dsh/lib/bin.js
  // 上溯四层 → <prefix>/lib/node_modules
  // 再拼 @deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/...
}
```

Windows 下补 `.cmd` / `.exe` 后缀。找不到就返回 null，保持原有的降级行为。

#### 验证

| 场景 | 输出 |
|---|---|
| dsh 在 PATH 上 | `host theme loaded from the installed DSH`（样式内联 368 处命中） |
| PATH 里没有 dsh（模拟别人机器） | `host theme FALLBACK light only`，脚本 exit 0 不崩 |
| `grep -c` 检查 `scripts/*.mjs` 里的绝对路径 | 全部 0 |

#### 教训

1. **绝对路径进逻辑，就等于把验证绑在一台机器上**。它不会报错，只会让结论
   在别处失效——而且失效得很安静。
2. `files` 里带 `scripts/` 就意味着脚本是**产品的一部分**，要按产品标准衡量，
   不能当成本地小工具。
3. 「降级」和「失败」要能区分。这里降级是合理的（没装 DSH 也该能生成页面），
   但必须**说出来**，否则读者无法判断自己的结果是不是用假数据得出的。


### 13.39 i18n 守卫看不见同一行的第二个键（2026-11-24）

#### 怎么发现的

复查字典时我注意到 `note.wrapL` / `note.wrapM` / `note.wrapR` 三个键**写在同一行**：

```js
"note.wrapL": "『", "note.wrapM": "（", "note.wrapR": "）』",
```

而 smoke 里的 i18n 守卫用这条正则取键：

```js
const grab = (block) => new Set([...block.matchAll(/^\s+"([\w.]+)":/gm)].map((m) => m[1]));
//                                     ^^^ 锁定行首
```

`^\s+` 只能命中**每行第一个**键。同一行后面的键对它完全隐形。

#### 实测：这个守卫当时是漏的

从 zh 和 en 两份表里同时删掉 `note.wrapM`，然后跑 smoke：

```
$ node test/smoke.test.cjs
TV PLUGIN SMOKE TEST (v5) OK
```

**绿。** 而 `note.wrapM` 是真在用的（`cpt("note.wrapM")` 拼压缩记录的括号）。
也就是说：删掉一个正在使用的翻译键，守卫放行，线上会显示原始 dotted id。

#### 还有第二层漏

同一个守卫收集"被引用的键"时只认 `t("…")`：

```js
const used = new Set([...src.matchAll(/\bt\("([\w.]+)"\)/g)].map((m) => m[1]));
```

但投影层用的是本地别名 `cpt`（`const cpt = typeof tr === "function" ? tr : (k) => k`）。
`note.wrapL` / `note.wrapM` / `note.wrapR` / `note.compaction` / `note.compacted` /
`note.replace` / `note.items` / `note.about` **全部只经 `cpt` 引用**，从未进入 `used`。

两处漏洞叠加的效果：这一族键既不在"被引用"集合里，也可能不在"已定义"集合里，
守卫两头都看不见。

#### 修法

```js
const grab = (block) => new Set([...block.matchAll(/"([\w.]+)"\s*:/g)].map((m) => m[1]));   // 不再锚行首
const used = new Set([...src.matchAll(/\b(?:t|cpt|tr)\(\s*"([\w.]+)"/g)].map((m) => m[1])); // 三个取值函数都算
```

#### 验证（三个变异，全部从绿变红）

| 变异 | 修复前 | 修复后 |
|---|---|---|
| 两份表都删 `note.wrapM`（同行第二键，cpt 引用） | **绿（漏）** | `I18N keys missing from zh: note.wrapM` |
| 只删 en 侧 `note.compaction`（cpt 专用键） | 绿（漏） | `I18N keys missing from en: note.compaction` |
| 两份表都删 `note.wrapR`（同行末键，cpt 引用） | 绿（漏） | `I18N keys missing from zh: note.wrapR` |

#### 教训

1. **正则锚点是最容易写错的守卫**。`^\s+` 看着很自然（"缩进后的键"），但它假设
   一行只有一个键；一旦有人为了排版把短键并排放，守卫就静默失明。
2. **同一个用途有多个入口时，守卫要把入口收全**。`t` 和 `cpt` 是同一个翻译函数的
   两个名字，只盯一个等于只守了一半。
3. 这两处漏洞都不是"功能坏了"，是**守卫自己坏了**。它一直绿着，所以没人查它——
   这正是 §13.35「检查对象本身是错的」的同一个病，只是这次坏在正则上。


### 13.40 两个文档守卫对「什么是章节」的定义不一致（2026-11-24）

顺着 §13.39 查"还有哪些守卫的正则假设了某种排版"，发现两处守卫对同一个东西
用了不同的定义：

```js
// doc-ref-check.mjs  —— 取章节编号
const sections = new Set([...md.matchAll(/^###\s*(\d+\.\d+)/gm)].map((m) => m[1]));
//                                          ^^^ \s* 零个或多个空格

// doc-heading-check.mjs —— 判定标题是否合法
const heading = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line);
//                                 ^^ 一个或多个
```

左边认为 `###13.99` 是一个章节，右边认为它不是标题。**两份守卫各说各话。**

#### 为什么 `\s*` 是有害的

CommonMark 要求 `#` 串后必须有空格。`###13.99` 在 GitHub 上渲染成一段普通文字，
读者**根本看不到章节结构**。而 `doc-ref-check` 会把它当成合法章节：

- 有人写 `###13.99 标题`（漏空格）+ 正文引用「13.99」
- `doc-ref-check` → 绿（它认为章节存在）
- `doc-heading-check` → 红（它认为标题畸形）

于是同一份文档，一个守卫说"引用没问题"，另一个说"这行有问题"。前者是**假绿**：
就算后者被跳过或没跑，引用检查也发现不了"指过去什么都没有"。

顺带，这正是当初 49 个畸形标题长期没被发现的机制之一——`doc-ref-check` 用
`\s*`，对它们完全无感（它本来也不负责渲染，但口径不对就给了错误的安全感）。

#### 修法：统一按 Markdown 的真实规则

`\s*` → `\s+`，与 `doc-heading-check` 对齐。当前文档里 153 个章节两种口径
都数出 153 个，说明**没有零空格依赖**，收紧是安全的。

#### 验证

| 事项 | 结果 |
|---|---|
| 收紧前后章节数 | 153 → 153（无影响） |
| 变异：插入 `###13.99`（无空格）+ 正文引用「13.99」 | 新正则报「13.99 悬空」，exit 1 |
| 同一变异下旧正则的判断 | 认为 13.99 存在（**假绿**） |

#### 教训

1. **同一个概念被多个守卫实现时，要核对它们的定义**。这里一个用 `\s*`、一个用
   `\s+`，谁也没错得离谱，但它们对"章节是否存在"给不出同一个答案。
2. 宽松的正则不是"兼容性更好"，常常是**把不该算的东西算进来**。`\s*` 让一个
   渲染不出来的行获得了章节身份。
3. 守卫之间要**互为补充而不是互相矛盾**。`doc-heading-check` 抓渲染，
   `doc-ref-check` 抓断链；前者报错时后者不该说"没事"。


### 13.41 P1 性能守卫在 CI 上误报，而本机 4/4 全绿（2026-11-24）

`bc6b22b` 推上去后 CI 红在第 11 步（Smoke tests），用的是上一轮刚修好的
文档守卫——但它挂在一个**跟本次改动毫无关系**的检查上：

```
Error: P1 projection scales worse than linear in BOTH rounds:
       3100 nodes 6.0 ms -> 6200 nodes 22.0 ms (ratio 3.66, linear ~2, quadratic ~4)
```

同一份代码本机连跑 4 次：`25.9 -> 48.9`、`25.9 -> 48.9`、`24.4 -> 48.7`、
`25.6 -> 50.6`，ratio **1.89 / 1.89 / 2.00 / 1.98**。稳稳的线性。

#### 关键线索是绝对时间，不是比值

CI 上 small 只有 **6.0 ms**，本机是 **25 ms**。比值变差的那些样本，恰好也是
样本变短的那些。6 ms 是几个 JIT 层级加一个调度切片——把两个这样的数相除，
除出来的是噪声，不是算法性质。

原代码的规则是「两轮里只要有一轮 ≤3 就过」。这一轮 CI 两轮都超了，于是红。
本机为什么一直绿？因为本机 small=25 ms，样本够长，噪声压得住。**所以这是一个
在快机器上更容易误报的守卫**——反直觉，但成立：样本越短，比值越不可信。

#### 修法一：把样本做长，而不是把阈值放松

`cpuMsOf` 现在对同一个快照**重复执行 `reps` 次再除以 reps**，并且自适应地把
`reps` 翻倍，直到单次样本覆盖 ~15 ms 工作量（上限 64）。两种规模用**同一个
reps**，比值仍然可比。

这不是"放宽标准"：阈值仍是 3.0，标准一点没动，动的是**测量精度**。

#### 修法二：三轮取最小值

噪声只会让测量**变差**（调度抖动抬高分子，不会压低），所以比值的最小值才是
真实比值的估计。真实 O(n²) 会让**每一轮**都高，因此取最小值仍能抓到它。
旧规则「两轮中有一轮超就红」等价于让一次倒霉采样决定构建结果。

失败信息现在把三轮的比值全打出来（`3.07 / 4.33 / 4.23`），下次再红能直接看出
是"全部都高"还是"只有一轮高"。

#### 变异验证：守卫必须还能抓到真的 O(n²)

往 `src/30-helpers.js` 的 `deriveTraceTree` 返回值里注入一段真二次方
（`stations` 双重循环），重新构建后：

```
Error: P1 ... 3100 nodes 86.5 ms -> 6200 nodes 265.4 ms
       (best ratio 3.07, all rounds 3.07 / 4.33 / 4.23)
```

三轮全部 >3，判红。还原后连跑 5 次全绿；再叠加 6 个 CPU 忙循环制造竞争，
仍然绿。

> 中间踩到一个坑：先直接改 `lib/client.js` 注入变异，smoke 报的是
> `BUILD1 lib/client.js does not match src/` ——构建一致性守卫先拦住了。
> 必须改 `src/` 再 `build-client`。**守卫的先后顺序会影响你能怎么测。**

#### 教训

1. **性能断言的失败信息必须带上绝对时间**。只报 ratio，就分不清"算法坏了"和
   "尺子太短"；带上 `6.0 ms -> 22.0 ms` 一眼就能看出来。
2. 阈值不该为了消抖而放松。样本短就**把样本做长**——放松阈值是把尺子掰弯。
3. 「本机全绿」对时序类断言的信息量接近零。真正有信息量的是**分布**：连跑 4 次
   的比值是多少，CI 上又是多少。
4. 取最小值是有理论依据的选择，不是"试几次碰运气"：单向噪声下 min 才是无偏估计。


### 13.42 把「核对数字」从一次性脚本变成门禁（2026-11-24）

#### 起因：我自己的审计脚本已经丢过一次

前面几轮我反复手写临时脚本核对 README 里的数字（§13.37）。这次复查时它们
**已经不在 `/tmp` 里了**——`Cannot find module`。做过的核对全部蒸发，只剩
DESIGN 里的一段描述。

这就是「一次性验证」的典型寿命：它证明过一件事，然后消失，下次还得重来。
更要紧的是，**没人会重来**。

#### 所以把它固化成 `scripts/readme-numbers.mjs`

三个数字，三处真源，全部**静态推导**（不跑浏览器、不联网，所以能进 CI）：

| 文档里的说法 | 真源 | 推法 |
|---|---|---|
| 「CI 门禁 8 项」 | `.github/workflows/check.yml` | 数 `- name:` 行，减掉 Install |
| 「`npm run check` 跑 7 步」 | `package.json` | `scripts.check` 按 `&&` 切段 |
| 「13 组观测 / 47 条断言」 | `test/browser/probe.js` | 数 `info.X =` 赋值、数 `fail(` 调用 |

第三条特意用静态分析而不是跑 `browser-check`：那个需要 Chrome，一旦依赖它，
这道门禁就没法进 CI，而进不了 CI 的门禁等于没有。

#### 一个关键的自我约束

如果某天门禁的正则和文档措辞脱节，它会**匹配到零处**然后报绿——比没有门禁更糟
（它给的是虚假安全感）。所以脚本里有一条：

```js
if (total === 0) {
	console.error('readme-numbers: found NO numeric claim to check — the patterns have drifted from the prose');
	process.exit(1);
}
```

**「什么都没检查到」必须是失败**，不能是成功。这和 §13.39 的教训是同一件事的
反面：那边是正则只看行首导致漏检，这边是主动把「漏检」变成显式错误。

#### 变异验证（四个，全部从绿变红）

| 变异 | 结果 |
|---|---|
| `# CI：7 项门禁` → `5`（历史真犯过） | `README.md:112 — ciGates says 5, actual 7` |
| 「跑其中 6 步」→ `7` | `README.md:295 — localSteps says 7, actual 6` |
| `47 assertions` → `40` | `README.en.md:233 — assertions says 40, actual 47` |
| **真给 workflow 加一步**，文档不动 | `README.md:292 / README.en.md:285 — ciGates says 7, actual 8` |

第四个最重要：它证明门禁是**双向**的——不是只防"文档写错"，也防"代码改了文档
没跟上"。这才是它作为门禁的价值。

#### 顺带：它把自己也算进了数字

把 `readme-numbers` 加进 `npm run check`（6→7 步）和 CI（7→8 项）之后，
README 立刻因为数字过期而变红——**新门禁第一次运行就抓到了引入它自己的人**。
改完 README 才绿。这个自我指涉不是巧合，正是设计意图：数字变了，文档必须跟。

#### 教训

1. **一次性脚本的产出会在几天内归零**。想让它持续有用，就把它变成门禁——
   否则你只是在用一次性劳动反复买同一个结论。
2. 门禁「匹配到零处」要报错。空集合上的「全部通过」是最危险的绿。
3. 优先选**静态可推导**的真源。能静态算的，就别为了"更真实"而依赖浏览器/网络，
   那会把门禁挡在 CI 门外。
4. 新门禁抓到的第一个违规者常常是引入它的人。这不是打脸，这是它在工作。


### 13.43 硬钉 `engines.dsh` 的账单：rc.5 上整个页签消失（2026-11-24）

#### 事件

另一个 DSH 会话把本机全局 `@deepseek-ai/dsh` 从 `0.2.2-rc.2` 升到 **`0.2.2-rc.5`**，
然后 `dsh --profile web` 报：

```
dsh: skipping profile bundle "dsh-trajectory-traceview-plus":
Plugin dsh-trajectory-traceview-plus@0.10.0 is incompatible with dsh 0.2.2-rc.5:
requirements {"engines.dsh":"=0.2.2-rc.2"}.
```

插件本身一行没坏，但**整个「轨迹视图」页签消失**了。

#### 这不是意外，是硬钉策略的账单

§12.26/§12.27 当时把 `engines.dsh` 钉死，理由是**诚实**：宽范围是"兼容声明"，
不是"测试记录"。这个理由我仍然认同。但它有一个成本，当时没算清：

> 钉死意味着**宿主的每一个补丁版本都可能让插件消失**，而插件的代码可能完全兼容。

`0.2.2-rc.2 → rc.5` 恰好就是这种情况。诚实是对的，但**诚实的方式**错了——
把"我测过 A"表达成"我只在 A 上活着"，等于让一次补丁升级变成一次停机。

正确的表达是：**声明一个我确实验证过的区间，并且把"验证"做成逐包比对而不是
"启动没报错"**。

#### 放宽之前，先证明为什么可以放宽

硬钉要付出停机成本，放宽要付出说谎风险。所以放宽必须拿证据换。逐包比对
rc.2 与 rc.5 的 npm tarball，本插件**实际绑定**的东西：

| 宿主包 | rc.2 vs rc.5 | 本插件怎么用 |
|---|---|---|
| `dsh-client-locale` | **逐字节相同** | `ctx.locale.register` / `bind` |
| `dsh-api-session-controller` | **逐字节相同** | `ctx.sessions.binding(id)?.session`、`getSnapshot`、`loadOlder`、`historyLoadStatus` |
| `dsh-client-ui-conversation` | **逐字节相同** | 提供 `conversation.view` 槽 |
| `dsh-client-ui-trajectory` | **逐字节相同** | 同槽的邻居 |
| `dsh-client-modules/lib/client.js` | **逐字节相同** | 加载本插件 bundle 的 loader |
| `dsh-client-store` | **逐字节相同** | — |
| `dsh-client-ui-primitives` | 有差异，**纯增量**（新增三个 `IconUploadOutline*`） | 本插件 **0 处** `require`，bundle 只 require `react` / `react/jsx-runtime` |

`dsh` 主包的 12 个差异文件里，10 个是文档，2 个是 `package.json` + 版本号。

再对照两个版本的 upgrade guide：

- **rc.3**：DeepSeek 流式拒绝的完成码 `MALFORMED_RESPONSE` → `CONTENT_REFUSED`。
  本插件**不硬编码任何错误码**——`src/30-helpers.js` 读的是 `n.code` /
  `n.failure?.code` 并原样展示。升级对它透明。
- **rc.4**：web 搜索默认提供方改成按模型路由。与本插件无关。

**结果是：与本插件相关的运行时契约，在 rc.2 与 rc.5 之间没有任何一行变化。**
这才是我敢放宽的依据——不是"跑起来没报错"。

#### 但真机实跑仍然要做

逐包比对只能证明"接口没变"，证明不了"投影行为没变"。所以还是在 rc.5 的真实
web profile 上打开了一个真实会话：

| 检查 | 结果 |
|---|---|
| 页签存在（「轨迹」与「轨迹视图」两个 tab） | ✓ |
| `.dstv_root` 渲染 | ✓ |
| 站点数 | **216** |
| `.dstv_minimap` / `.dstv_detail` | ✓ / ✓ |
| 点击站点 → 详情面板出现、含「🔗 复制锚点」「📋 复制本步复盘」 | ✓ |
| 跳到第 50 站（`站点 50 / 216`） | ✓ |
| 真实时钟时间、KPI（轮次/步骤）、中文 locale | ✓ |
| 渲染错误文案 | 无 |
| `browser-check`（47 条断言） | PASS |
| `npm run check`（7 步） | 全绿 |

#### 区间怎么定：只覆盖测过的线

选的是 **`>=0.2.2-rc.2 <0.2.3-0`**，而不是报告里建议的 `^0.2.2-rc.5` 或
`>=0.2.2-rc.2 <0.3.0`。

这里有个语义陷阱值得记下来：`<0.3.0` 会让 `0.2.3`、`0.2.9` 甚至 `0.3.0-rc.1`
都满足（因为开了 `includePrerelease`），而那全是**我没测过的代码**。上限写
`<0.2.3-0` 才能把 `0.2.3-alpha.1` 一起挡在外面：

```
范围: >=0.2.2-rc.2 <0.2.3-0
   0.2.2-rc.2  ✓      0.2.2   ✓
   0.2.2-rc.5  ✓      0.2.3   ✗
   0.2.2-rc.9  ✓      0.3.0   ✗
```

`<0.2.3-0` 里的 `-0` 不是装饰：没有它，`0.2.3-alpha.1` 落在 `<0.2.3` 之下会被
判为兼容——一个 alpha 就能让插件在完全没验证过的代码上运行。

**声明兼容 = 声明测过。** 跨 minor 时插件会被再次跳过，那是重新验证的信号，
比"静默降到某个不确定状态"好得多。

#### 顺手核实的（不是问题）

报告里提到的两件"其他已知情况"我核过，同意不需要处理：

- `@visual-journal/dsh-plugin` 的 `cordis ~4.0.5` 与核心 `4.1.0` 冲突：升级前就
  存在，且它对 cordis 只有类型依赖、运行时无 import。
- dsh-tui 的两条 `patch: entry "tool-ralph" not found`：上游 patch 引用了
  dsh-base 里不存在的 entry id，dsh 忽略，0.20.0 也有。

#### 教训

1. **"只声明测过的版本"是对的，"只允许测过的版本"是错的**。前者是诚实的表达，
   后者把一次补丁升级变成一次停机。差别在于是否区分"我担保"和"我只担保"。
2. 放宽约束必须拿**逐包比对**换，不能拿"跑起来没报错"换。前者能证明接口没变，
   后者什么也证明不了（§12.26 已经踩过一次）。
3. **semver 的 `<1.2.3` 会放进 `1.2.3-alpha`**（在 `includePrerelease` 下）。
   想表达"不含下一个版本的所有预发布"，要写 `<1.2.3-0`。
4. 别人报的 bug 要**独立复核**，包括他给的建议。报告建议 `^0.2.2-rc.5`，那会
   把 rc.2–rc.4 排除在外（正好排除掉我们原来的实测基线）；建议的
   `>=0.2.2-rc.2 <0.3.0` 又会放进整个 0.2.x。两个都不合适。


### 13.44 数字对了，清单错了（2026-11-24）

#### 现象

`readme-numbers` 刚上线时能核对三处数字，但**漏了第四处**：`npm run check` 旁边
那句内联注释。

```powershell
npm run check              # build --check + version-check + smoke（日常提交够用）
```

这句话停在 `check` 还是三步的时代。而同一个文件往下 §14 写着「跑其中 7 步」，
**数字是对的**——所以我的门禁一直绿。

这是新的一类：**数量正确、枚举错误**。门禁核对的是「几个」，没核对「哪几个」。

#### 为什么这个比数字错更危险

数字错，读者会怀疑；**枚举错，读者会照做**。

照这句注释提交的人会跳过 `provenance --check`、`doc-ref-check`、
`doc-heading-check`、`readme-numbers` 四道门禁——正好是全部文档守卫。而
`provenance` 一旦过期，发布的来源清单就是假的（§13.35）。

数字是"摘要"，枚举是"指令"。摘要错了损失信息，指令错了损失正确性。

#### 修法

`readme-numbers` 增加第四类核对：从 `package.json` 的 `scripts.check` 里正则
抽出所有 `node scripts/*.mjs` 与 `test/*.cjs`，逐条要求它们出现在 `npm run
check` 那一行（或其续行）里。

名字归一化有两个坑，都不是猜的：

- `scripts/build-client.mjs` 在散文里写作 `build --check`，要接受别名；
- `test/smoke.test.cjs` 在散文里只叫 `smoke`——第一版把 `.test` 留着，于是报
  「omits test/smoke.test.cjs」而文档其实写的是 `smoke`。**这是门禁自己错，
  不是文档错**，和 §13.37 那次一模一样。

#### 变异验证

| 变异 | 结果 |
|---|---|
| 把注释改回历史那句三步版本 | 精确报出漏掉的 4 个脚本 |
| 真给 `scripts.check` 加一步、注释不动 | 3 处 `localSteps says 7, actual 8` |

两个方向都抓：文档写漏了抓，代码改了没跟上也抓。

#### 教训

1. **「有 N 个」和「是哪 N 个」是两个断言**。门禁只守前者时，后者会静默腐烂。
2. 摘要错了会让人警惕，指令错了会让人实操。**离"用户会照做"越近的文字，
   越需要机械核对。**
3. 归一化别名时，门禁自己会先错一次。报错时仍要先怀疑尺子（§13.37）。


### 13.45 页面上那枚红色徽章：只打 tag 不建 Release（2026-11-24）

#### 怎么发现的

按"仓库内自洽、仓库外显形"这条线复查对外断言，把 README 里所有外部 URL 逐个
请求了一遍。其中两个返回 200，但**内容不是我以为的那样**：

```
$ curl -sL https://img.shields.io/github/v/release/MisonL/dsh-trajectory-traceview-plus.json
{"label":"release","message":"no releases or repo not found","color":"red",...}
```

仓库页顶部那枚版本徽章，一直显示红色的 **`release: no releases or repo not found`**。

#### 原因

`git tag` 和 GitHub **Release** 是两样东西。这个仓库打了 32 个 tag，但一个
Release 都没建：

```
$ gh api repos/MisonL/dsh-trajectory-traceview-plus/releases --jq length
0
```

而徽章用的是 `github/v/release`，读的是 Release。于是它对一个活跃仓库给出了
"没有发布"——**看起来像废弃项目**。

#### 为什么自己的门禁抓不到

`version-check.mjs` 校验的是「`package.json` 的 version ↔ git tag ↔ CHANGELOG」。
三者在 tag 那一刻全部一致，门禁全绿。**Release 不在这条链上**，所以它不在任何
检查的射程内。

这和 §13.43 是同一类：仓库内部一致，对外部世界撒谎。`engines.dsh` 是对宿主的
断言，徽章是对访客的断言，两者都只能靠"真的去看一眼"才发现。

#### 修法

1. 为 v0.11.0 建 Release（带 changelog 正文）——徽章随后显示 `v0.11.0`。
   （刚建完仍是红的，是 shields.io 的缓存；加 `?cacheSeconds=60` 立即能看到新值。）
2. 把「建 Release」写进两份 README 的发布动作清单，并说明**为什么**：
   徽章读的是 Release，不是 tag。

#### 为什么不干脆把徽章换成 `github/v/tag`

可以，而且 `github/v/tag` 立刻就是对的（`v0.11.0`）。但那样是在**绕开问题**：
这个包确实会发布（npm），发布这件事本该有一个 Release 承载 changelog 与源码
包。换成 tag 徽章只是让页面好看，发布流程本身仍然缺一环。

所以选择补上那一环，而不是改徽章的读取口径。

#### 教训

1. **`git tag` ≠ GitHub Release。** 一个给 git 看，一个给人和徽章看。只做前者，
   仓库页会显示"从未发布"。
2. 对外断言要**真的请求一次**。URL 返回 200 不代表内容正确——这里两个 200
   里有一个是"红色错误徽章"，它的 HTTP 状态码完全正常。
3. 发布清单漏一步的代价是可见的：访客第一眼就看到红色。这类问题不会让任何
   测试变红，只会让人对项目失去信心。


### 13.46 README 指向 DESIGN 的 §x.y 从来没人检查（2026-11-24）

#### 怎么发现的

复查内部引用时，我手写了一个脚本核对「README 里引用的 DESIGN 章节是否存在」，
结果是好的——4 个引用全部存在。然后我意识到：**这是我这轮第二次手写这个脚本**。

上一次写的在 `/tmp` 里，已经没了（§13.42 记过同一件事）。

#### 漏洞的形状

`doc-ref-check.mjs` 检查的是 `docs/DESIGN.md` **内部**的 `§x.y` 引用。而两份
README 也在引用 DESIGN：

| README 里的说法 | 指向 |
|---|---|
| 「旧钉版结论保留在 docs/DESIGN.md §12.25–§12.27」 | DESIGN §12.25 / §12.27 |
| 「同一个数字写两遍就会不一致（§13.37）」 | DESIGN §13.37 |
| 「engines 区间决策见 §13.43」 | DESIGN §13.43 |

这些指针**不在任何门禁的射程内**。DESIGN 可以随意重排章节号（它现在 159 节，
还在长），README 里的指针会静静失效——而 README 是访客第一眼看的文件。

还有一层：README 里的 `§11` / `§14` 指的是**它自己的**编号章节。这种引用同样
没人查，改章节顺序就会断。

#### 修法：扩展 doc-ref-check，两条规则

1. **README → DESIGN**：所有 `§x.y` 必须在 DESIGN 的章节集合里。
   这里比 DESIGN 内部更严——**不设「已删除」豁免**。DESIGN 内部允许「§13.04
   （已删除）」这种说明性引用，但 README 是入口文档，指向一个不存在的章节就是
   纯粹的坏链。
2. **README → 自己**：所有 `§N`（不带小数）必须是该文件自己的 `## N.` 章节。

#### 变异验证

| 变异 | 结果 |
|---|---|
| README 里把 13.43 改成 13.99（章节号 13.99 不存在） | `README.md:258` 报该章节不存在于 docs/DESIGN.md |
| README 里 `§11` → `§99` | 两处 `§99 is not a section of this file` |
| 从 DESIGN 里删掉被引用的 §13.43 | DESIGN 内部引用先红（`line 7527: §13.43`），exit 1 |

第三个变异先撞上 DESIGN 内部的引用检查——这说明两道检查是串联的，任一条红都会
挡住问题。顺序无所谓，重要的是**没有一条路径能让坏链溜过去**。

#### 教训

1. **门禁的边界就是文档的边界时，它才是完整的。** 原来的检查只覆盖 DESIGN，
   因为「引用检查」当初是为 DESIGN 写的；README 后来开始引用 DESIGN，检查范围
   却没跟着长。
2. 同一个检查手写第二次，就该固化了。这轮我手写了两次（都丢了）。
3. 入口文档的引用规则应该比内部文档更严。DESIGN 允许「指向已删除章节并说明」，
   README 不允许——**读者位置不同，容错空间就不同**。


### 13.47 我说「已发布」，但 npm 上根本没有（2026-11-24）

#### 事件

我回复另一个会话时写了：

> 已修复并发布 **0.11.0**（commit `bb1ee19`，tag `v0.11.0`，CI success）

它去 registry 查了一下，回来告诉我：

```
dist-tags.latest: 0.10.0
versions: ['0.0.0-stage', '0.10.0']
```

**0.11.0 从来没发布过。** 我打完 tag、建完 Release、确认 CI 绿，就以为"发布了"。

#### 错在哪：把"打完 tag"当成了"发布完成"

发布实际是十一步，我当时只做了「改版本 → CHANGELOG → provenance → check →
commit → push → tag → push tag → GitHub Release」，**漏掉了唯一真正让用户拿到新版本
的那一步：`npm publish`**。

而这一步的特性是**叶子节点**：前面 8 步全绿、tag 打了、Release 建了，仓库页看起来
完全"发布完成"，registry 上却还是旧版本。没有任何东西会报错。

#### 为什么门禁抓不到

`version-check.mjs` 校验「`package.json` version ↔ git tag ↔ CHANGELOG」三者一致。
三者在 tag 那一刻全部正确。**registry 不在这条链上。**

`prepublishOnly` 会在 `npm publish` 时再跑一遍全部 7 步门禁——但它只在**真的执行
`npm publish`** 时才触发。不执行，它永远沉默。

这和 §13.43（`engines.dsh`）、§13.45（Release 徽章）是同一族：**仓库内部自洽，
对外部世界撒谎**。三个问题各有各的外部对象——宿主、GitHub、npm——而它们的共同点
是：**没有任何一个能靠读仓库发现**。

#### 我也说错了一个技术细节

同一封回复里我提醒对方：

> `file:` 会**复制**而不是软链，以后我改源码你要重新 `npm install` 才生效

对方实测反驳了，而且是对的。我复现确认：

| 规格 | 实际行为 |
|---|---|
| `file:../mypkg`（目录） | **符号链接**（`probe-file-spec -> ../../mypkg`） |
| `file:../pkg-1.0.0.tgz`（tarball） | 拷贝（普通目录） |

所以目录形式的 `file:` 保留"改源码即时生效"。它举的 `@visual-journal/dsh-plugin`
用的是 tarball，那个才是拷贝。

**我把 tarball 形式的行为套到了目录形式上。** 一个没有实测过的断言，说得很确定。

#### 修法

1. 两份 README 的发布动作从一句话扩成**完整命令序列**（11 步），并标出
   「第 10 步最容易漏，而且不会有任何报错」。
2. 记下"漏发 npm"的具体后果：任何人 `npm i <包名>@latest` 拿到的都是旧包。
3. （待办）真正执行 `npm publish`。这一步需要用户同意，属于不可逆的公开发布动作。

#### 教训

1. **"发布"是多对象动作**：git（tag）、GitHub（Release）、npm（registry）三处
   各有各的可见性。只做完其中几处，从某些角度看就是"已完成"。
2. **叶子步骤最容易被跳过**，因为它后面没有东西再提醒你。`npm publish` 后面
   没有下一个门禁，所以它自己必须被写进清单。
3. 我给出的技术断言没有实测就说了，而且是**确定语气**。`file:` 的两种形式行为
   不同，我拿一种的行为去描述另一种。对方实测才发现——这次是运气，不是严谨。


### 13.48 发布过程本身暴露的三件事（2026-11-24）

用户批准后执行了 `npm publish`。过程里撞到三个值得记的东西。

#### 一、`npm publish` 打印成功，registry 却还没有

```
+ dsh-trajectory-traceview-plus@0.11.0
```

紧接着查询：`versions: 0.0.0-stage, 0.10.0`，`dist-tags.latest` 仍是 `0.10.0`。
**看起来像失败。** 连 `curl` 直连 registry 也一样。

真相在 packument 的 `time` 字段里：

```json
"0.11.0": "2026-11-24T04:33:54.570Z",
"modified": "2026-11-24T04:33:54.733Z"
```

发布时间已经写入，只是 `versions` 对象和 `dist-tags` 还在 CDN 复制中。等了约
一分钟，三处全部就位。

**教训**：注册表的"写入成功"和"读到新值"之间有真实延迟，而延迟期内的读取结果
**和"发布失败"长得一模一样**。差点因为一次过早的复查就重新发布（第二次会因
版本已存在而失败，然后我可能误判成权限问题）。

正确的确认方式是查 `time` 字段——它是写入即生效的，不像 `versions` 走 CDN。

#### 二、本机 web profile 用的是软链，验证不到"发布出来的包"

本机 `~/.dsh/profiles/web/node_modules/dsh-trajectory-traceview-plus` 指向源码仓。
所以此前所有"真机实跑"验证的都是**工作区源码**，不是 registry 上的 tarball。

于是补了两件事：

1. `npm pack dsh-trajectory-traceview-plus@0.11.0` 解包后与仓库**逐文件比 sha256**，
   27 个文件全部相同（含 `lib/client.js`、`package.json`、`src/`、两份 README）。
   既然包内容 == 已验证的源码，那些实跑结论就可以迁移过来，不需要重跑浏览器。
2. 另起一个隔离 `DSH_HOME`，用真实 npm 安装路径装 0.11.0，
   `dsh --profile web --dump-config` **0 条 skip**，插件行进入组合树。

隔离 profile 里没有会话数据，所以顺带确认了一件边界事：**"能加载"和"能渲染"是两个
不同的证据**，前者由 `dump-config` 给，后者只有真实会话能给。两者都拿到才算验证
完整——这次前者在隔离环境拿到，后者在原环境（同一份源码）拿到，中间由 sha256 相等
把两段证据接起来。

#### 三、`npm deprecate` 比 `unpublish` 更适合"旧版有坑"

`0.10.0` 并非全坏——它只在 `dsh > 0.2.2-rc.2` 上被跳过，在 rc.2 上工作正常。
所以没有 unpublish（那会破坏已经锁版本的用户，且有 72 小时窗口限制），而是给
`0.10.0` 挂了 deprecation：

```
Superseded by 0.11.0. This version pins engines.dsh to =0.2.2-rc.2, so DSH skips it
on 0.2.2-rc.3 and later (the whole tab disappears). Upgrade with: dsh plugin --profile
web add dsh-trajectory-traceview-plus@latest
```

实测用户装 0.10.0 时 npm 会打印 `npm warn deprecated …`，提示里**直接带修复命令**。

**教训**：坏版本的正确处理不是抹掉，是**让下游在踩到时立刻知道原因和解法**。
`unpublish` 让痕迹消失，`deprecate` 把知识留在现场。

#### 事后状态

```
git tag         ● v0.11.0
GitHub Release  ● v0.11.0（徽章正常）
npm registry    ● 0.11.0 = latest；0.10.0 已 deprecate
```

`node scripts/release-status.mjs` → `consistent everywhere`。


### 13.49 `@latest` 会静默装到旧版本：pnpm 12 的供应链延迟（2026-11-24）

#### 现象

0.11.0 发布、`release-status` 三处全绿之后，我用 README 里写的命令在隔离
`DSH_HOME` 里装：

```powershell
dsh plugin --profile web add dsh-trajectory-traceview-plus@latest
```

结果：

```
Plugin dsh-trajectory-traceview-plus@0.10.0 is incompatible with dsh 0.2.2-rc.5
dsh: plugin command failed
```

**刚发布的 0.11.0 就在 registry 上，`@latest` 却装到了 0.10.0。**

#### 根因：pnpm 12 的 `minimumReleaseAge`

pnpm 12 内置供应链延迟保护：太新的版本不参与 `@latest` 解析。默认值让刚发布的
版本在**一段时间内不可见**。实测判据很干脆：

```
pnpm add pkg@latest                          → 0.10.0   （静默）
pnpm add pkg@latest --config.minimumReleaseAge=0 → 0.11.0   （立刻正确）
pnpm add pkg@0.11.0                          → 0.11.0   （正确，冷/热缓存都行）
```

`pnpm view pkg version` 报的是 `0.11.0`，`pnpm view pkg dist-tags` 也是
`{"latest":"0.11.0"}`，缓存文件里的 `distTags` 也对——**只有真正的安装路径
会退回旧版，而且不打任何警告**。

#### 为什么这个坑特别毒

它的表现和「发布失败」**完全一样**：装到旧版本 → 旧版本 `engines.dsh` 不匹配
→ 宿主拒绝 → 报错信息里写的是旧版本号。上一轮我刚因为「以为发布了其实没发」
坑过一次，这次是**真发布了，但安装路径自己退回去了**。

也就是说：§13.47 的教训（`npm publish` 是叶子步骤，漏了没报错）刚记住，
它的下一个变体就出现了——**发布成功也不等于用户装得到**。

#### 附带发现的第二个问题

`0.0.0-stage` 是本包最早的测试版本，元数据残缺（`dist` 里缺 `size` 字段，
只有 `fileCount` / `unpackedSize`）。后果是：**冷缓存下走 `@latest` 解析时，
pnpm 会去拉这个版本的 tarball 并硬失败**：

```
[WARN] GET .../dsh-trajectory-traceview-plus-0.0.0-stage.tgz error
       (numeric field was not a number:  when getting size for package)
× adding a new package
╰─▶ numeric field was not a number:  when getting size for package
```

写死版本号不走这条路径，冷缓存实测成功。这条只能靠「别用 `@latest`」规避，
已发布的元数据改不了。

#### 修法

两份 README 的安装命令从 `@latest` 改成**写死版本号**，并写明为什么：

> pnpm 12 有供应链延迟保护，太新的版本不会被 `@latest` 选中，pnpm 会静默退回
> 上一个版本——不留任何警告。

这不是"绕过问题"，而是**承认版本解析不该由本插件来承诺**。读者要的是「装上能用
的 0.11.0」，写死版本号直接给出这个结果；`@latest` 把结果交给了三个变量（注册表
CDN、pnpm 策略、时间），而这三样都不在插件的控制里。

#### 验证

隔离 `DSH_HOME` 用新命令实装：

```
dsh plugin --profile web add dsh-trajectory-traceview-plus@0.11.0
+ dsh-trajectory-traceview-plus 0.11.0
dump-config: 0 条 skip，插件行存在
```

#### 教训

1. **"发布成功"有三个后续环节**：registry 写入 → CDN 复制 → **包管理器愿意选它**。
   前两个我上一轮已经学到，第三个是新的：包管理器可能出于安全策略**主动不选**。
2. **静默降级比报错危险**。这里 pnpm 在保护用户（防止刚发布的恶意包），但它
   不说，于是表现成"发布没成功"。**安全默认值 + 无提示 = 一个看起来像 bug 的正确行为。**
3. 文档里的安装命令要**可验证**。我上一轮写 `@latest` 时没在干净环境跑过；
   这一轮跑一下就露了。凡是"用户会照抄"的命令，必须自己先照抄一遍。


### 13.50 「数出来」的真相源也只读了一个文件（2026-11-24）

#### 现象

`readme-numbers` 上线后一直在核对「13 组观测 / 47 条断言」。跑一次带 `--shots` 的
`browser-check`：

```
browser-check: PASS (14 observation groups recorded, 0 failures)
```

**14 组，而 README 一直写 13，门禁全绿。**

#### 根因：同一个坑，隔了一个文件

`readme-numbers` 从 `test/browser/probe.js` 数 `info.X =` 得到 13 组、数 `fail(`
得到 47 条。而 `scripts/browser-check.mjs` **自己也会加一组**：

```js
parsed.info.narrow = n;                                  // ← 第 14 组
if (n.overflow) parsed.failures.push("at 375px …");      // ← 第 48、49 条断言
```

只在 `--shots` 模式生效。所以：

| 模式 | 真实观测组 | 真实断言 | README 说 |
|---|---|---|---|
| 默认 | 13 | 47 | 13 / 47 ✓ |
| `--shots` | **14** | **49** | 13 / 47 ✗ |

默认模式下 README 是**对的**——这也是它一直没被发现的原因：门禁和文档在同一个
模式下都正确，只在换模式时一起错。

**这和 §13.44 是同一个病，只是隔了一个文件。** 那一轮我学到「数量对了清单可能
错」；这一轮发现「数出来的数量本身可能只数了一半」。

#### 修法：让真相源覆盖第二个文件

`readme-numbers` 现在同时读 `scripts/browser-check.mjs`：

- 它的 `(parsed.)?info.X =` 里，不在 probe.js 的那些 → `extraGroups`
- 它的 `(parsed.)?failures.push(` → `extraAssertions`

README 的 `--shots` 行改为：

```
node scripts/browser-check.mjs --shots  # 另存截图，并另加 1 组 / 2 条断言（375px 溢出，共 14 组）
```

#### 修的时候又踩了一个自己的坑

加完匹配后门禁立刻红：

```
✗ README.md:260 — assertions says 2, actual 47
```

原因：新句子里的「2 条断言」被**通用规则** `(\d+) 条断言 → 47` 抓到了。**门禁错，
文档对**——和 §13.37、§13.44 一个味道，第三次了。

修法不是把文档改得绕口，而是给规则**显式优先级**：具体规则（`--shots … 另加 N 组
/ M 条`）先跑并**占位**它匹配到的字符区间，通用规则跳过落在已占位区间里的匹配。

```js
const claimedSpans = [];
const claimSpan = (m, kind, found, want) => { claimedSpans.push([m.index, …]); claim(…); };
const isClaimed = (idx) => claimedSpans.some(([s, e]) => idx >= s && idx < e);
```

这样以后再加任何「例外写法」都不会去改通用规则的正则——顺序即优先级。

#### 变异验证

| 变异 | 结果 |
|---|---|
| `--shots` 行「1 组」→「3 组」 | `extraGroups says 3, actual 1` |
| `--shots` 行「2 条」→「5 条」 | `extraAssertions says 5, actual 2` |
| 主断言「47」→「50」 | `assertions says 50, actual 47`（通用规则仍生效） |
| 真给 browser-check 加一组 `info.probe2` | 两份 README 同时报 `extraGroups says 1, actual 2` |

第三个变异很重要：加优先级不能把通用规则打瘸。**具体规则占位，通用规则自净。**

#### 教训

1. **「从代码里数出来」不等于「从全部代码里数出来」。** 上一轮我把手写数字换成了
   自动统计，以为解决了腐化问题；实际上只是把错误从「人抄错」换成了「尺子量短了」。
2. 正确性依赖**模式**时最危险：默认模式全对，切模式一起错。这类 bug 只有真的换
   个模式跑一次才会露。
3. 门禁报错时优先怀疑门禁。这已经是第三次（§13.37、§13.44、本节），而且三次都是
   同一个形状：**具体写法被通用规则误伤**。这次终于把「规则优先级」变成了显式机制，
   而不是每次都去改正则躲。


### 13.51 元数据已发布，tarball 却 404（2026-11-24）

#### 现象

`npm publish` 0.11.1 成功，`time` 字段写入，`versions` 里有 0.11.1，
`dist-tags.latest` 指向 0.11.1。然后按自己 README 里那条命令装：

```
dsh plugin --profile web add dsh-trajectory-traceview-plus@0.11.1
× adding a new package
╰─▶ Tarball server returned HTTP 404 for
    https://registry.npmjs.org/dsh-trajectory-traceview-plus/-/dsh-trajectory-traceview-plus-0.11.1.tgz
```

**所有元数据检查都通过，实际安装失败。**

#### 这是「发布」的第 4 个外部环节

§13.47 记了 `npm publish` 是叶子步骤（漏了没报错）；
§13.48 记了 registry 写入后 CDN 有延迟（`versions` 会滞后）；
§13.49 记了包管理器可能出于安全策略不选新版本（`@latest` 静默退回）。

这次是**第 4 个**：metadata 与 tarball 是两条独立的分发路径。

| 检查方式 | 0.11.1 发布后 2 分钟内 |
|---|---|
| `npm view <pkg>@0.11.1 version` | ✓ `0.11.1` |
| packument `versions` / `dist-tags` | ✓ 都对 |
| packument `time["0.11.1"]` | ✓ 已写入 |
| `dist.shasum` / `integrity` / `fileCount` | ✓ 都在 |
| **`HEAD <dist.tarball>`** | **✗ HTTP 404** |
| **`dsh plugin add <pkg>@0.11.1`** | **✗ 失败** |

而且 404 不是权限问题——加个 cache-buster 立刻 200：

```
HEAD ...-0.11.1.tgz            → 404
HEAD ...-0.11.1.tgz?x=12345    → 200
```

**是 CDN 把一个 404 缓存住了。** 也就是说：真实安装器命中的那个 URL 上有负缓存，
而换一个 URL（带参数）就能拿到正确的字节（shasum 与 registry 声明一致）。

#### 为什么这个特别难想到

`npm view` 是这个生态里"检查是否发布成功"的标准姿势，我刚在 §13.48 里还教了
用 `time` 字段确认。但 `npm view` **只读元数据，从不下载 tarball**——它对这个
窗口完全失明。

**正确的判据是 HEAD 一次 `dist.tarball`**，而这一点只有真的去装一次才会暴露。
这已经是这一轮第三次「只有真的装一次才知道」了（§13.47 npm 没发、§13.49
`@latest` 静默降级、本节 tarball 404）。

#### 修法

`release-status.mjs` 的 npm 行拆成两个事实：

```js
const published = npmView.ok && npmView.out.includes(version);
// HEAD the tarball URL, NO cache-buster: a cache-buster would defeat the very cache
// that is stale, hiding exactly the window a real installer falls into.
const code = run('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '-I', url]).out;
```

输出变成 `published (dist-tags.latest = 0.11.1), tarball downloads`。失败时
**区分两种原因**，因为用户看到的都是"装不上"：

- 元数据不在 → 「tagged but NOT on npm」
- 元数据在、tarball 404 → 「in the packument but its tarball is not downloadable yet
  — `dsh plugin add` will fail with HTTP rather than install something wrong. Wait
  for the CDN」

第二条里那句「rather than install something wrong」是有意的：**这个失败模式是安全
的**——装不上，而不是装错。负缓存比"装到错误版本"好得多。

#### 教训

1. **"已发布"至少是四件事**：git tag、GitHub Release、registry 元数据、
   **tarball 可下载**。前三个各有一个读者（git / 徽章 / `npm view`），第四个
   只有一个读者：真正要装包的人。
2. 标准姿势失明。`npm view` 被当作发布成功的判据用了很多年，但它不下载字节。
   **凡是"检查"和"使用"走不同路径的，检查就可能看不见使用时的失败。**
3. 负缓存 ≠ 数据缺失，但表现一样。区分它们需要绕过缓存（换 URL 参数），而不是
   重试。**重试同一个被缓存的 URL 永远不会好。**


### 13.52 `release-status` 自己造了一个假绿（2026-11-24）

#### 现象

0.11.2 发完 npm 之后跑 `release-status`：

```
● git tag         v0.11.2 exists (and HEAD is exactly on it)
● tag = shipped   runtime files identical to v0.11.2
○ GitHub Release  not found — the badge shows a red "no releases"
● npm registry    published (dist-tags.latest = 0.11.2), tarball downloads

missing from 1 place(s):
  GitHub Release:  gh release create v0.11.2 --notes-file …

release-status: consistent everywhere          ← ？！
exit=0
```

**一行 ○，一句 "consistent everywhere"，退出码 0。**

#### 原因

原来的裁决只对 npm 那一行做了 `exit 1`：

```js
if (absent.some((r) => r.place === 'npm registry')) { …; process.exit(1); }
console.log('\nrelease-status: consistent everywhere');
```

我当时是这么想的：npm 缺失是"用户真的装不上"，GitHub Release 缺失只是徽章难看，
所以在 §13.45 之后仍把它当次要项。**但脚本打印的是 "consistent everywhere"** ——
这句话在有一行 ○ 的时候是假的。

#### 这是第四次同一个形状

- §13.37：两个"总数"互相矛盾
- §13.44：数量对了、清单错了
- §13.50：真相源只读了一个文件
- **本节：裁决只看了一行**

四次都是**检查器错，状态对**。而且这次更难看——前三节是漏查，这节是**查到了
却报绿**。前面三节我自己写的教训里就有"任一条红都要挡住问题"，然后我在这个
脚本里写了一条只对单行生效的 exit。

#### 修法

裁决从 `absent` **整体**派生，不再逐行判断：

```js
if (absent.length === 0) { console.log('consistent everywhere'); process.exit(0); }
const reasons = [];
if (absent.some((r) => r.place === 'git tag'))          reasons.push('no git tag … nothing else can be trusted');
if (absent.some((r) => r.place === 'tag = shipped'))    reasons.push('runtime files differ from the tag …');
if (absent.some((r) => r.place === 'GitHub Release'))   reasons.push('no GitHub Release — badge shows red');
if (absent.some((r) => r.place === 'npm registry'))     reasons.push(…元数据缺失 或 tarball 404…);
```

好处不只是"都会红"：每个缺失现在都带**一句为什么它要紧**，而不是一行命令。
`--warn` 模式打印同样的原因清单但不退出非零。

#### 变异验证

| 变异 | 结果 |
|---|---|
| 版本改成 0.99.99（三处全无） | 三条原因同时列出，`NOT consistent — 3 problem(s)` |
| 未提交地改 `lib/client.js` | `tag = shipped` 红，`NOT consistent — 1 problem(s)` |
| 删掉 GitHub Release（本次真实场景） | 修好后立刻就红 —— 建完 Release 才转绿 |

第二个变异也顺带确认了 §13.45 那轮把「HEAD 是否正好在 tag 上」换成「要发的树
是否等于 tag 的树」是对的：**它现在能抓住"发版前偷偷改了 lib/"这种真实危险**，
而旧判据抓不住。

#### 教训

1. **"consistent everywhere" 这句话必须由 `absent.length === 0` 保证**，不能由
   最后一个 `console.log` 的位置保证。凡是人眼读的总结句，都该在代码里有一个
   明确的前置条件。
2. 我自己上一节刚写过「任一条红都要挡住问题」，然后在这一节里写了只对单行生效的
   `exit`。**教训写下来不等于执行了** —— 这类"我知道但我没做"只能靠变异测试兜，
   不能靠记性。
3. 四次同形状（§13.37 / §13.44 / §13.50 / 本节）说明这不是偶发：**当检查器由
   写它的人来裁决时，最容易漏掉的永远是"检查器自己"**。所以每次加门禁后，第一件
   事应该是拿坏输入喂它一次。


### 13.53 把 `minimumReleaseAge` 做成一对断言（2026-11-24）

#### 来源

这条不是我想出来的。上一节写完后，另一个维护会话建议：

> 如果哪天要做回归，我建议把 `--lockfile-only` 那两条命令固化成一对断言
> （默认 vs `minimumReleaseAge=0`，必须解析出不同版本）——**它能同时守住
> 「发布成功」和「用户装得到」这两件事**，比任何文档都可靠。

它给的方法比我的更硬：`--lockfile-only` **不下载 tarball**，所以不受 §13.51 那个
404 窗口影响，能单独看到**解析**这一步发生了什么。

#### 为什么这条断言值得固化

我在 §13.49 里是用完整安装测的，结论对但证据不够干净：

```
pnpm add pkg@latest                              → 0.10.0
pnpm add pkg@latest --config.minimumReleaseAge=0 → 0.11.0
```

问题在于完整安装会同时暴露三层（解析、tarball 下载、`0.0.0-stage` 元数据缺陷）。
换上 `--lockfile-only`：

```
默认                                → lockfile: 0.10.0
--config.minimumReleaseAge=0        → lockfile: 0.11.2
```

**同一个 `@latest`，只差一个 flag，解析目标不同**，而 `pnpm view … version`
全程报 0.11.2。这才是指向 `minimumReleaseAge` 的单变量证据。

对方还补了一个我漏掉的事实：`pnpm config get minimumReleaseAge` 返回
`undefined`，`pnpm add --help` 里也搜不到这个词——**默认生效、不出现在任何配置
输出里**。所以用户连"该等多久"都无从判断。

#### 实现：advisory 行，不是门禁

加进 `release-status.mjs` 作为**第 5 行**，但用第三种符号：

```
● git tag         v0.11.2 exists (HEAD has moved past it, which is normal)
● tag = shipped   runtime files identical to v0.11.2
● GitHub Release  exists (the version badge resolves)
● npm registry    published (dist-tags.latest = 0.11.2), tarball downloads
◐ npm @latest     resolver holds the new release back: @latest → 0.10.0,
                  with minimumReleaseAge=0 → 0.11.2 (self-heals; pin the version in install docs)

◐ = real but self-healing, does not block
release-status: consistent everywhere (1 advisory above, not blocking)
```

**为什么不做成阻塞项**：这个窗口会自己过去。做成红灯意味着每次发版后有若干小时
是红的，而 §13.45 那一节的教训正是「永远不会转绿的红灯会训练人忽略输出」。
一个明确标注"自我愈合"的 ◐，比一个持续几小时的 ○ 诚实。

**但总结行必须提到它**。这是 §13.52 的直接后果：那次脚本在一行 ○ 的情况下打印
`consistent everywhere`。所以现在只要有 ◐，总结行就变成
`consistent everywhere (1 advisory above, not blocking)`——**扫最后一行的人
不会以为"什么都没发生"**。

#### 一个次生决定：解析失败也要出一行

第一版写成 `if (a !== null && b !== null)` 才 push 行。这意味着 pnpm 不可用时，
这一行**悄悄消失**——读者无法区分"没问题"和"没检查"。改成显式的：

```
◐ npm @latest     could not resolve (pnpm unavailable, or the lockfile shape changed) — check by hand
```

这和我前面几节反复踩的是同一件事：**沉默的通过和沉默的失败看起来一样。**

#### 验证

| 场景 | 输出 |
|---|---|
| 真实状态（0.11.2 刚发布） | `◐ resolver holds the new release back: @latest → 0.10.0, … → 0.11.2` |
| 模拟已过窗口（默认分支也走 0） | `● resolver reaches 0.11.2 (the current release)`，总结行不带 advisory |
| 改动 `lib/client.js` | `○ tag = shipped` 红，`NOT consistent — 1 problem(s)` |
| 版本改成 0.99.99 | 三条原因同时列出，`NOT consistent — 3 problem(s)` |

#### 教训

1. **别人给的方法可能比你的更干净。** 我用完整安装证明了结论，对方用
   `--lockfile-only` 单变量隔离了原因。同样的结论，证据强度不同。
2. **"自我愈合"的问题需要第三种标记。** 二值（红/绿）会逼你把这类问题错误归类：
   当红则训练人忽略红，当绿则掩盖事实。◐ 让第三种状态有名字。
3. 白送的提醒要接住。这条建议对方明确说了「不过这是你的仓，你定」——如果我只是
   回一句"有道理"，这对断言就不会存在。


### 13.54 死键审计：我写的检查器第一次也是假绿（2026-11-24）

#### 起点

长时间挂起后再继续，第一件事是复查「上一次说做了、其实没做」的地方。§12.76 记过
6 个死键（`block.toolsAdded`、`anchor.jump` ……），当时只是**人工盘点**，没有任何
门禁守着。

重跑盘点，命令是临时的：

```js
const used = new Set([...src.matchAll(/\b(?:t|cpt|tr)\(\s*"([\w.]+)"/g)].map(m => m[1]));
```

结果报 **14 个死键**。但其中 `evidence.exact` / `evidence.reconstructed` /
`evidence.partial` **明显在用**：

```js
title: t(`evidence.${e.level}Tip`)
children: t(`evidence.${e.level}`)
```

**模板字面量的键，正则是看不见的。** 也就是说不是有 8 个新死键，是这把尺子量漏了
模板拼接。补上模板规则后回到 6 个——和 §12.76 一致。

#### 第二层：变量传参

又发现一处：

```js
const key = b.type === "tool-addition" ? "block.toolAdded" : "block.toolRemoved";
parts.push(typeof t === "function" ? t(key).replace("{name}", name) : …);
```

键在变量里，`t(key)` 也不匹配。判据改成：**文件里任何恰好等于某个键名的引号字符串
都算一次使用**——因为写下那个字面量的唯一理由就是拿它去查表。

最终判定 6 个真死键，删掉（zh/en 各 6 行），`定义 173 / 可达 173 / 死键 0`。

#### 第三层：把审计变成门禁，然后门禁自己假绿

把三层判据写进 smoke 的 i18n 块。然后按老规矩做变异——**在 zh 和 en 各加一个
`anchor.neverUsed`**：

```
TV PLUGIN SMOKE TEST (v5) OK
```

**没红。**

原因很难看：规则 2「任何等于键名的引号字符串都算使用」是在**整个文件**上跑的，
而 locale 表里每个键本身就写成引号字符串。于是**每条定义都成了自己的使用**，
这个守卫对任何键都返回「可达」，永远不可能报出一个死键。

它在我删那 6 个键之前是绿的，删完还是绿的。**这就是 §13.52 那个形状的第三次复现：
检查器自己造了假绿。**

修法：规则 2 和规则 3 只在**两张表之外**的代码上跑（`src.slice(0, zhS) + src.slice(enEndMark)`）。
定义不是使用。

#### 另一个坑：变异必须先重建

第一次做变异时 smoke 直接报：

```
BUILD1 lib/client.js does not match src/ — run `node scripts/build-client.mjs`
```

因为改的是 `src/`，而 smoke 先校验产物。**变异必须落在被测分支上，且要先重建**
（§13.23 / §13.35 / §13.36 已经记过三次，这是第四次）。

#### 变异验证（重建后）

| 变异 | 结果 |
|---|---|
| zh + en 各加 `anchor.neverUsed` | `I18N dead keys (defined, never reachable): anchor.neverUsed` |
| 删掉在用的 `anchor.copy`（两处） | `I18N keys missing from zh: anchor.copy` |

两个方向都抓：多余的抓，缺少的也抓。

#### 教训

1. **「可达」必须排除定义本身。** 一个把所有字符串都当使用的规则，会让「死键」这个
   概念失效——它不是在检查，它是在自证。
2. 手写盘点脚本第二次就该固化，但固化的**第一次实现几乎必然是错的**。所以：
   **门禁写完的第一件事是拿坏输入喂它**，而不是拿去跑好输入。
3. 三种键访问形态（字面量、变量、模板）少一种，审计就会给出误导性的数字。我这次
   三种都是在报错之后才逐个补上的——顺序是「先测出 14、发现错、修、再测出 6」。
   **如果第一版就是 6，我会以为它对了。**


### 13.55 P1 的估计量方向错了：min(ratio) 会把真二次曲线判成线性（2026-11-24）

#### 起因

§13.41 修过一次 P1 在快机器上误报红的问题：把样本时长拉到 ~15 ms，三轮取最小。
那次的修法只解决了**误报红**，没检查**漏报真慢**。

长时间挂起后复查，我顺手在 smoke 里加了打印，看真实余量：

```
P1-MEASURE best=2.11 rounds=3.90/3.43/2.11 small=23.3ms big=49.1ms
```

三轮跑出 3.90 / 3.43 / 2.11，靠第三轮才通过——看起来只是噪声大。但接着连跑六次
对比两种估计量：

```
old(min-of-ratios)  new(min/min)   rounds
1.10                2.17           2.98 / 1.10 / 2.19
2.00                2.13           3.37 / 2.00 / 2.13
0.83                2.07           3.13 / 0.83 / 2.19   ← 比率小于 1
2.01                2.09           3.76 / 2.01 / 2.09
1.01                2.18           3.20 / 1.01 / 2.19
1.06                1.95           2.80 / 1.06 / 1.95
```

**旧估计量报出 0.83——一个大输入比小输入还快的东西。这在成本函数上不可能。**

#### 为什么 min-of-ratios 有系统性偏差

噪声是**单向的**：调度抖动只会拉长某次计时，不会缩短。

一轮里有两个独立的测量：small 和 big。如果某一轮恰好 small 被拉长、big 干净，
这一轮的 `big/small` 就异常**低**。而 `min(...)` 专门挑最低的那一轮——**它挑的
正是噪声最帮倒忙的那一轮**。

这不是"噪声大"，是**估计方向错了**。它让守卫变瞎，而不是变抖。

#### 用已知复杂度的函数量化

换成已知复杂度的纯函数跑同一套测量协议，2x 单向抖动，20 次试验，阈值 3.0：

| 估计量 | 真 O(n²) 漏报 |
|---|---|
| `min(ratios)`（旧） | **12 / 20** |
| `min(bigs) / min(smalls)`（新） | **3 / 20** |

60% 的假阴性。这解释了为什么我前面几轮往 `deriveTraceTree` 里注入真 O(n²) 时，
P1 有时没红——**不是注入无效，是尺子瞎了**。

（顺带：那几次注入还踩了别的坑——用错变量名 `snapshot`、读 `null.seq`、
BigInt 混合运算、把 `PERF4` 拖超时。四次尝试，四种失败，没有一次是 P1 自己报的。）

#### 修法

对**每种尺寸独立**取最小，再相除：

```js
const smallMs2 = Math.min(...smalls);
const bigMs2 = Math.min(...bigs);
ratio = bigMs2 / smallMs2;
```

噪声单向，所以每侧的最小值就是该尺寸的真实成本估计；两个真实成本相除才是这条
测试想断言的量。真 O(n²) 两侧都真的差 4 倍，仍然会红。

对照仿真（无抖动）下，线性 2.00、二次 4.00，两种估计量都能分开；**差别只在
有噪声时**——这正是一轮里最容易忽略的维度。

#### 验证

- 改完后连跑 8 次 smoke 全绿，新估计量稳定在 1.95–2.18
- 两种变异方向仍各抓各的（§13.54 的死键 / 缺键）
- 全部门禁 + browser-check 通过

#### 教训

1. **"取最小值降噪"要问清楚：最小的是什么。** 对单向噪声，取时间的 min 是对的；
   取比率的 min 会把两个独立噪声源耦合成一个偏低的估计。
2. 修误报之后**必须反向验证漏报**。§13.41 只验了"不再红"，没验"真慢时还会红"，
   于是留下一个 60% 假阴性的守卫长达十几个小时。
3. 声称一个性能守卫有效，要拿**已知复杂度**的输入去喂它，而不是看它在正常代码上
   是不是绿的。正常代码上绿是最低要求，不是证据。


### 13.56 README 列了 9 行快捷键，probe 只验了 4 个键（2026-11-24）

#### 现象

README §7 有一张 9 行的快捷键表。`test/browser/probe.js` 的 `keyboard` 组验了
`ArrowRight` / `ArrowLeft` / `Home` / `End` 四个键，然后写 `info.keyboard = "ok"`。

**另外五行——空格、PageUp/PageDown、`/`、`f`、`r`——一条断言都没有。**

#### 为什么这个盲区特别隐蔽

组名叫 `keyboard`，值是 `"ok"`。任何人（包括我）看报告都会以为"键盘测过了"。
而"9 行里测了 4 行"和"9 行都测了"在输出里**长得一模一样**。

这和 §13.44（数量对了清单错了）、§13.50（数出来的只数了一半）是同一个形状：
**覆盖率的分子是一份清单，而报告只给出一个布尔值。**

#### 修法：新增第 14 组 `shortcuts`

不改 `keyboard` 组（它验的是"移动语义"，那是另一件事），单独加一组覆盖剩下的行：

| README §7 的行 | 断言 |
|---|---|
| `←` / `→` | 原 `keyboard` 组（保留） |
| `Home` / `End` | 原 `keyboard` 组（保留） |
| `空格` | 播放启动 + 再按停止（**不是**只测"有反应"） |
| `PageUp` / `PageDown` | 连按两次必须**单调前进**，PageUp 必须回到原位 |
| `/` 与 `f` | 两个分支都要聚焦搜索框 |
| `r` | 在步骤站上切换 + 再按切回 |

空格那条特意测了"启动→停止"两段，因为只按一次看到有反应，无法区分"启动了"和
"卡住了"。

#### 写这组时踩的两个坑（都是探针自己错）

1. **选错了 ARIA 模式**。第一版按 `[role=tab]` + `aria-selected` 找标签页，
   而组件实际是 `button.dstv_tab` + `aria-pressed`。探针匹配到 0 个元素，
   报出：

   ```
   ✗ `r` did not switch the detail tab (stayed on "")
   ```

   那个空的 `""` 就是线索——**是探针找不到东西，不是快捷键坏了**。教训：报告里
   出现空字符串 / `undefined` 时，先怀疑选择器。

2. **改坏了后面一组的前提**。这组结尾我按了 `Home`（跳到第 0 站，即"选中"），
   而下一组 `search` 断言的是"打字不应移动视图"——那条只在**概览态**（无选中）
   下有意义。于是 search 组开始误报：

   ```
   ✗ typing a query moved the view before any navigation
   ```

   **我加一组测试，把另一组的绿灯搞红了，而失败信息指向的是被冤枉的那一组。**
   修法：这组结尾必须回到 `End`（清空选中），显式恢复它进入时的状态。

   这条比第一条更值得记：新增观察本身会改变全局状态，**探针之间是有顺序耦合的**。

#### 变异验证（每次都要先重建）

| 变异 | 结果 |
|---|---|
| 删掉 `k === "r"` 分支 | `` ✗ `r` did not switch the detail tab (stayed on "🧭 步骤详情") `` |
| 禁用 PageUp/PageDown | `✗ PageDown did not move forward from station 0 (got 0)` |
| 删掉 `/` 与 `f` 分支 | `` ✗ `/` did not focus the search box `` + 同样报 `f` |
| 禁用空格 | `✗ Space did not start replay (undefined -> undefined)` |

四个变异四个精确报错，都指名道姓。

#### 教训

1. **`"ok"` 是最危险的报告值。** 它把"检查了什么"压成一个布尔，读者无法据此
   判断覆盖面。要么报数量（"9/9 行"），要么按键拆组。
2. 探针报空值时先怀疑选择器。`stayed on ""` 里那个 `""` 是探针自己找不到元素。
3. 加测试前要想清楚它**动过什么状态**，并在结尾显式恢复。测试之间有顺序依赖时，
   一个新增的组可以让另一组从绿变红，而失败信息会指向被牵连的那一组。


### 13.57 README 承诺的 `↑` / `↓` 搜索导航，代码里根本不存在（2026-11-24）

#### 怎么发现的

§13.56 补完快捷键覆盖后，我核对 README §7 那张表还剩哪些行没验。表里有一行：

| `↑` / `↓`（搜索时） | 上一个 / 下一个搜索命中 |

搜索组验的是"点按钮"（`下一个命中` / `上一个命中`），**没有验键**。于是插一条
诊断断言，把焦点放进搜索框、按 `ArrowDown`、看计数器：

```
✗ PROBE ArrowDown in search box: 2/3 命中 -> 2/3 命中
```

**按了没反应。**

#### 根因

两条路径都不处理它：

```js
// 面板级：输入框里的键直接放行
if (tag === "input" || tag === "textarea" || …) return;

// 搜索框级：只认 Enter / Escape
const onSearchKey = (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") { … }
    else if (ev.key === "Escape") { … }
};
```

而 README 从这张表存在起就一直写着 `↑` / `↓`。

#### 这不是文档写错，是功能没做

区别很重要：文档写错要改文档，功能没做要改代码。判据是**这个键位合不合理**——在
浏览器的查找框里 `↓` 就是下一个命中，在单行 search 框里垂直方向没有光标移动可抢，
所以这两行本来就该工作。**文档是对的，代码缺了。**

修法是给 `onSearchKey` 补两个分支：

```js
else if (ev.key === "ArrowDown") { gotoMatch(1); ev.preventDefault(); }
else if (ev.key === "ArrowUp")   { gotoMatch(-1); ev.preventDefault(); }
```

`gotoMatch` 本来就是按钮用的那个函数，所以行为立刻和按钮一致（含环形回绕）。

#### 断言的写法

不能只断言"按了有反应"——那等于什么都没断言。要断言**计数器的文本变了**：

```js
const cntBefore = counter.textContent;   // "2/3 命中"
await press("ArrowDown");
if (counter.textContent === cntBefore) fail("`↓` did not move to the next match …");
await press("ArrowUp");
if (counter.textContent !== cntBefore) fail("`↑` did not return to …");
```

同时补了 `Esc`（清空搜索框）——README 里也写了，同样只验过 Enter。

#### 变异验证

把 `ArrowDown` 分支换成 `if (false)`：

```
✗ `↓` in the search box did not move to the next match (stayed 2/3 命中)
✗ `↑` did not return to 2/3 命中 (got 1/3 命中)
```

第二条是因为 `↓` 失效后 `↑` 仍然生效（它把指针从 2 退回 1），于是"回到 2/3"失败。
**两条断言各自独立地证明了自己在测什么**，而不是一条失败把另一条带绿。

#### 教训

1. **"文档写错了"和"代码没做"要先分清。** 前者改文档，后者补代码。判断标准是
   这个行为合不合理，不是文档先写还是代码先写。
2. 探针覆盖"按钮路径"不等于覆盖"键盘路径"。同一功能的多条入口要分别验，
   因为它们走的是不同的 handler（这里是面板级 / 输入框级两层）。
3. 断言要落在**可观测的输出**上（计数器文本），不是"没报错"。前者能分辨
   "移动了"和"没动"，后者分不清。


### 13.58 把「文档承诺 vs 探针覆盖」变成第 9 个门禁（2026-11-24）

#### 为什么值得单独一个门禁

§13.56 和 §13.57 是同一天内发现的同一类问题的两半：

| 节 | 现象 |
|---|---|
| §13.56 | README §7 列了 9 行快捷键，`keyboard` 组只验了 4 个键就报 `"ok"` |
| §13.57 | 剩下的行里，`↑` / `↓` **根本没实现**——面板级对 `input` 直接返回，搜索级只认 Enter/Escape |

两次都是「文档说了，代码没有」或「文档说了，没人验」。**同一天出现两次，就说明它是
结构性的，不是巧合。**

#### 门禁的设计：单向

```
readme  §7 的表格  ────►  每一行提到的键，必须在 probe.js 里出现  ────►  要求
probe.js 里测了表外的键  ────►  允许，不报错
```

**只查"文档承诺 → 有证据"这一个方向。** 反过来（探针测了表里没写的键）不查：
探针本来就会测表外的东西（比如聚焦到站点后方向键是同列表内移动，那是另一套语义），
强行要求表格穷举会把一份有用的文档变成实现的镜像。

这个单向性是有代价的：**删掉一行文档不会被抓**。这是对的——删掉承诺不等于违背承诺。
门禁守的是"不要新增没人看的承诺"。

#### 实现要点

键名要在两个文件之间映射，这张映射表本身就是最容易悄悄失效的地方：

```js
const PROBE_NAME = {
	'←': 'ArrowLeft', '→': 'ArrowRight',
	'↑': 'ArrowUp',   '↓': 'ArrowDown',
	'空格': '" "',    Esc: 'Escape',
};
```

所以加了一条反向自检：**如果一个都没匹配上，直接红**（"the mapping has drifted"）。
否则映射表一坏，门禁会对每行返回"通过"，然后永远绿。

这和 §13.54 死键守卫踩的是同一个坑（那次是规则把自己算成了证据），所以这次先写
自检再写规则。

#### 变异验证

| 变异 | 结果 |
|---|---|
| README 加一行 `F5` | ``README §7 documents `F5` but probe.js never mentions "F5"`` |
| probe 里把 `PageUp` 全替换掉 | ``README §7 documents `PageUp` but probe.js never mentions "PageUp"`` |
| 从 README 删掉 PageUp/PageDown 那一行 | **绿**（有意的单向性） |

#### 加门禁的连带成本（每次都一样，这次终于记下来）

新增一个 CI 门禁要改 **6 处**，漏一处就红：

1. `.github/workflows/check.yml` —— 新增具名步骤
2. `package.json` 的 `scripts.check` —— 本地命令链
3. README 中文的 `npm run check` 注释 —— **必须两行以内**，因为
   `readme-numbers` 只把「该行 + 下一行」拼起来看枚举
4. README 英文的同一处
5. README 中文的门禁清单段（"门禁本身是 N 项：…"）
6. README 英文的同一段

第 3 点是这次新踩的：我一开始把注释写成三行，`shortcut-check` 落在第三行，
`readme-numbers` 报 `` `npm run check` list omits scripts/shortcut-check.mjs ``。
**门禁的解析范围是隐含契约，写文档时看不见它。**

#### 教训

1. **同一天出现两次的 bug 是结构性的。** 第一次该修 bug，第二次该修产生 bug 的机制。
2. 单向门禁要有反向自检。只写"每一行都要匹配"而不写"一行都没匹配上就红"，等于
   给了一个只会在映射表完好时工作的开关。
3. **加门禁的成本要算进去。** 一个门禁真正的代价不是那 40 行代码，是它在 6 个地方
   留下的引用。这是我今天第 3 次因为新增文件/门禁而碰到数字不一致。


### 13.59 README 说「不写入任何存储」，实际写了 sessionStorage（2026-11-24）

#### 现象

README §10 原文：

> - **本地数据**：所有数据均在浏览器内处理；原始请求只在主动打开面板时才重建，**不写入任何存储**。
> - **无持久化**：不写 localStorage / cookie；卸载即无痕。

而 `src/40-view.js` 里有一段明确的写入：

```js
window.sessionStorage.setItem(key, JSON.stringify({ revealed: revealedOrNull, query: queryText }));
```

键是 `dstv:view:1:<会话键>`，值是「展开到哪一站」和「搜索框文字」。

**文档说没有，代码在写。**

#### 代码是对的，文档是错的

这段写入是有意设计、且注释写得很清楚：

- 宿主切换标签页时会 **unmount / remount** 面板（实测 root 数 0 → 1），不存就会把
  读者打回「总览 + 空搜索框」。
- 用 `sessionStorage` 而不是 `localStorage`：不跨标签、不跨窗口、关标签即消失。
- 每次访问都在 `try/catch` 里：宿主禁用存储时行为与之前完全一致，不抛错。
- 两项都为空时 `removeItem`，不留空壳。

**所以修的是文档，不是代码。** 这和 §13.57 正好相反——那次是文档对、代码缺。

两节的判据其实同一条：**看这个行为本身合不合理，不看谁先谁后。**

#### 为什么这个错误比 §13.57 更严重

§13.57 是「承诺了但没做」，用户少个功能，能用。

本节是**安全声明失准**。§10 那一节的标题是「安全与合规」，其中一句话是可被
审计、可被用户拿来判断能不能用的。而这条声称错得很具体：**搜索框里的文字会被
写进 sessionStorage**——有人可能在里面输入过敏感内容。

而且 §10 里有两句话自相矛盾：上一句说"不写入任何存储"，下一句说"不写 localStorage
/cookie"。**后一句是对的，前一句把后一句的正确性掩盖了**：读者只记住"无持久化"。

#### 修法

改成逐条列清楚，包括那条容易被忽略的风险：

```markdown
- **唯一的写入：sessionStorage 里两条视图状态**…（键名、内容、作用域、删除、
  存储被禁用时的行为）
  - 注意：搜索框里的文字会被写进去，如果你在搜索框里输入过敏感内容，
    它会留在本标签页的 sessionStorage 里，直到关标签页或清空搜索。
- **无持久化**：不写 localStorage / cookie / IndexedDB；没有服务端、没有埋点。
```

`sessionStorage`、`localStorage`、`cookie`、`IndexedDB` 一起写出来，让读者不用
（也无法）从一句话里推断其余。

#### 加了两层守卫

**运行时（浏览器探针第 15 组 `storage`）**：

- 至多一条 `dstv:view:1:` 键
- 值是 JSON 对象，字段**只能**有 `revealed` 和 `query`——多一个字段就报
  `carries fields the README does not disclose`
- `revealed` 是 null 或安全整数
- `query` 是字符串且 ≤200 字符（文档写了这个上限）
- `localStorage` 仍然为空

**静态（smoke 的 `SEC1` / `SEC2`）**：`src/` 不得出现 `document.cookie =`、
`localStorage.setItem/removeItem/clear`、`indexedDB`、`sendBeacon`、`fetch(`、
`XMLHttpRequest`、`new WebSocket`；同时 `sessionStorage.setItem` 必须仍然存在
（否则说明功能被删了而文档没改）。

#### 写这条断言时又踩了一个假绿

第一版把 cookie 检查也放进运行时：

```js
if (document.cookie !== "") fail("a cookie was set: " + document.cookie);
```

变异测试——往代码里加 `document.cookie = "t=1"`——**没红**。

因为探针跑在 `file://` 下，那里给 `document.cookie` 赋值是**静默无效**的。实测：

```
✗ COOKIE-TEST after write: ""
```

**写完了还是空字符串。** 这条断言无论如何都会通过——§13.52 的形状，第五次。

修法：把 cookie 那一半移到静态检查（源码里不能出现赋值语句），运行时只保留
localStorage（那个在 `file://` 下是真的可用，变异 A 验证过会红）。并在探针里
写清楚**为什么不在这里查 cookie**，否则下一个人会以为是漏了。

#### 变异验证

| 变异 | 层 | 结果 |
|---|---|---|
| 加 `document.cookie = "t=1"` | 静态 | `SEC1 src/ contains document.cookie assignment` |
| `sessionStorage` → `localStorage` | 静态 | `SEC1 src/ contains localStorage write` |
| 同上 | 运行时 | `localStorage was written (1 key(s))` |
| 写入额外字段 `secret` | 运行时 | `carries fields the README does not disclose: secret` |

#### 教训

1. **安全声明里不要出现"任何"这种词。** "不写入任何存储"读起来最有说服力，也最
   容易变成谎话。列清单比下断言安全。
2. 同一段里两句互相掩护时，读者只会记住更强的那句。§10 的"不写 localStorage
   /cookie"是真的，它让上面那句假的"不写入任何存储"显得也可信。
3. **变异测试也可能被环境骗过。** `file://` 下 cookie 赋值无效，于是"没有 cookie"
   永真。写断言前先确认**这个环境下失败是可能的**——否则测的不是代码，是环境。


### 13.60 README §12 的三条承诺，浏览器里一条都没验过（2026-11-25）

#### 现象

README §12「兼容性与数据契约」有三条很硬的承诺：

1. 畸形数据不会让页面崩，有显式 `⚠ N 条记录结构异常` 提示
2. 版本不兼容会**大声说**，不会伪装成「暂无数据」
3. `kind: "unknown"` 是契约里有名字的类型，**不计入**版本不兼容

smoke 里有一整套 `DRIFT` / `R4` 断言，覆盖得挺细。但那些测的是**分类器**
（`snapshotContract` / `unknownNodeStats` / `isEverythingUnknown`），
**没有一条测画出来的东西**。

浏览器探针此前只喂过一份健康 fixture：第 1 组就断言「有 15 个站点」，之后全程
正常路径。`dstv_empty` / `dstv_incompat` / `dstv_warn` / `dstv_chip.warn`
在探针里出现次数是 **0**。

也就是说：分类器算对了，UI 用错了，没有任何东西会知道。

#### 新第 16 组 `degraded`

直接改 `window.__store`，把面板推进四种降级状态，断言**渲染结果**：

| 场景 | 断言 |
|---|---|
| 空会话 | 有 `.dstv_empty`、文案含「暂无轨迹数据」、**不是** incompat、图例仍在 |
| 全部 kind 不认识 | 有 `.dstv_incompat`、文案含「无法识别」、`.dstv_incompatCodes` 含 `unrecognized-kinds` |
| 一个 `kind:"unknown"` + 一个正常站点 | **无** incompat、**无** drift chip、站点仍渲染 |
| 部分记录损坏 | 有对应的 ⚠ chip，健康记录仍渲染 |
| 恢复到健康数据 | 站点回来、无残留横幅 |

最后一条（恢复正常）是容易漏的：**永不恢复的降级状态，对读者来说和崩溃没有区别**。

#### 写这组时踩的三个坑，全是探针自己的

**坑 1：引号嵌在双引号字符串里。**
`"… that is the "fake empty" README forbids"` —— 语法错误。改用单引号。

**坑 2：拿错了一个状态。**
我最初用 `{ eventNodes: "nope" }` 测「有 ⚠ 结构异常提示」，报：

```
✗ a contract-damaged snapshot produced no .dstv_warn notice
```

原因是这份快照**一条可用记录都没有**，于是正确地走进了 incompatibility 分支，
而 incompatibility 分支里**没有** header chip。**是我把两种状态混成一种了**：
「零条可用」和「部分损坏」是不同分支。

**坑 3（最重要）：两条 chip 的可见文本一模一样。**
改成"部分损坏"后仍然失败一次，然后成功——但变异测试打脸了：把 contract chip
整个删掉，探针依然绿。

因为 header 里有**两条** chip，文案相同、来源不同：

| chip | 触发条件 | locale key |
|---|---|---|
| `hMalformed` | `snapshotContract().ok === false` | `view.malformed` = `{n} 条记录结构异常` |
| `hInvalid` | `nodeStats.invalid > 0` | `view.invalid` = `{n} 条记录结构异常` |

**两条都渲染成「N 条记录结构异常」。** 我按文本匹配，匹配到的是另一条，
于是两条断言互相掩护——删掉任何一条都不会红。

这和 §13.59 的 cookie 假绿是同一个形状：**断言命中的是你以为的东西吗？**

修法：用各自独立的条件触发，并读 `title`（不同 locale key 的 title 不同）：

```js
// hMalformed ← 合法 kind+seq，但 content 不是数组
{ kind: "assistant", seq: 2, …, content: "not-an-array" }
→ 断言 title 含 "字段形状不符合预期"

// hInvalid ← kind 为空 / seq 缺失
{ kind: "", seq: 2 }, { seq: 3 }
→ 断言 title 含 "缺少 kind 或 seq"
```

#### 变异验证

| 变异 | 第一版 | 修好后 |
|---|---|---|
| `incompatible = false`（伪造空态） | 红 | 红 |
| 把 `unknown` 移出 `KNOWN_NODE_KINDS` | **绿（漏报）** | 红（header 说「1 条记录无法识别」） |
| 删掉 contract chip | **绿（被另一条掩护）** | 红 |
| 删掉 invalid chip | — | 红 |

第二行值得单独说：`kind:"unknown"` 的回归在 R4 里被记过一次（一个陌生事件让整个
面板变成「版本不兼容」）。我最初只断言「没有 incompat 横幅」，而 R4 的真实症状是
**header 上的 drift chip**。加上 chip 断言后立刻抓到。

#### 教训

1. **单元测试测分类器，浏览器测试测渲染结果。** 两者都绿才算真的。这次分类器
   全对，UI 完全没验。
2. 文案相同、来源不同的元素是最难查的假绿。**要么让文案不同，要么按结构断言**
   （title / data 属性 / 独立触发条件），不要按文本。
3. 变异测试的"没红"有两种解释：代码没问题，或者**断言没命中**。必须逐次确认
   断言真的踩到了目标元素——上面三个坑里有两次都属于后者。


### 13.61 「仅已加载范围」徽标：实现有三个分支，探针一个都没碰（2026-11-25）

#### 现象

README §2 有一条很明确的 Plus 承诺：

> **检索范围显式标注**：搜索只覆盖**当前已加载**的轨迹，所以命中计数旁会显示
> `⬆ 仅已加载范围` 徽标——点它即可加载更早一页……**没加载的历史永远不会被误报成
> "无命中"**。

而 `.dstv_scope` 在浏览器探针里出现次数是 **0**。

smoke 里有 `D2` 一组断言测 `searchScopeNote(hasMore, loading, t)` 的返回值，
覆盖得不错。但那仍然是**分类器**——和 §13.60 完全同一个盲区，隔了两节又出现一次。

#### 这颗徽标其实有三个分支

```js
searching && scopeNote !== null
  ? (canPage
      ? <button …>          // (1) 有 loader 且不忙 → 可点，真的能翻页
      : <span data-static>) // (2) 没有 loader → 保留提示，去掉"看起来能点"
  : null                    // (3) 全量已加载 / 未在搜索 → 不显示
```

分支 (1)/(2) 的差别在源码注释里写得很重：

> `data-static` drops the pointer cursor and the hover highlight: `.dstv_scope` is
> styled as a button, so a bare span would still LOOK clickable — the same lie one
> layer down.

**"看起来能点但其实不能"** 是这一整个项目反复在防的东西。而它零覆盖。

#### 补的断言

| 场景 | 断言 |
|---|---|
| 搜索中 + `hasMore: true` | 徽标存在、文案含「仅已加载」、有 `title`、**是 `<button>`**、**无 `data-static`** |
| 切到 `hasMore: false` | 徽标**消失**（全量会话上常驻警告会训练人忽略它） |
| 切回 `hasMore: true` | 徽标回来 |
| 按 `Esc` | 徽标随之消失（搜索结束后留着是同一类谎言） |

#### 写的时候又踩了状态顺序

第一版把徽标断言放在 `Esc` **之后**，报：

```
✗ a search with hasMore=true rendered no ⬆ loaded-range badge
```

因为 `Esc` 已经把搜索清空了，`searching` 变 false，徽标按设计就不该在。
**是我把断言放在了错误的状态里**，不是徽标没渲染。

修法：把整块移到 `Esc` 之前，并**额外**加一条 `Esc` 之后徽标必须消失的断言——
错位让我发现了一个本来没想到要测的行为。

这已经是这一轮第二次被"断言所处状态"咬到（§13.60 坑 2 是拿错快照类型，
§13.56 第 2 条是改坏后一组的前提）。**顺序耦合是探针的常态，不是意外。**

#### 变异验证

| 变异 | 结果 |
|---|---|
| `searchScopeNote` 忽略 `hasMore`（永远返回提示） | `the loaded-range badge is still shown on a fully loaded session` |
| 删掉徽标渲染 | `rendered no ⬆ loaded-range badge` + 恢复那条也红 |
| 恒用静态 `span` | `should be a button, got <span>` + `marked data-static while a loader exists` |

三条分支各自都有独立的变异能打到。

#### 教训

1. **第 13.60 节的盲区立刻又出现一次。** 上一节刚写"单元测试测分类器，浏览器测试
   测渲染结果"，这一节就在同一个形状上又找到一个。说明这类盲区不是靠"记住教训"
   能清掉的，得靠**逐个 README 承诺去核对**。
2. 分支数量 > 1 的 UI 元素，每个分支都该有能打到它的变异。`(1)/(2)/(3)` 里
   我最开始只想着"存在 / 不存在"，差点把"是 button 还是 span"这一整类漏掉。
3. 断言的位置就是它的一部分。同一条 `document.querySelector(".dstv_scope")`
   在两处放，测的是两个不同的行为。


### 13.62 逐条走 README 功能清单，又挖出两处零覆盖 + 一个 fixture 用错了契约（2026-11-25）

#### 做法

§13.60 和 §13.61 连着两次在同一个形状上找到盲区（分类器测了，渲染没测）。教训写进
去也不管用，因为下次还是靠"想起来"。于是换个办法：**把 README §2 的功能条目逐行
拉出来，每条去 smoke 和 probe 里 grep**。

表格里 `probe=0` 就是这条功能在浏览器里从没被看过一眼。

#### 发现 1：KPI 与模型名零覆盖

`.dstv_kpi` 在 probe 里出现 0 次。而 README §2 写得很明确：

> KPI 条：轮次 / 步骤 / 工具次数 / 错误数 / 工具总耗时 / 请求与生成 tokens，
> 实时「当前步骤」指示灯 + **当前模型名**

补的断言（第 15b 组）：

- 五个固定 KPI **按标签**逐个核对（轮次/步骤/工具/错误/工具总耗时）
- token KPI 在这个 fixture 下必须出现
- `.dstv_modelChip` 必须写着 `deepseek-chat`

#### 发现 2：⏱ 等距 / 按时钟切换零覆盖

这颗按钮的三个可观测点全都没验过：

1. 默认 OFF（`data-on` 不存在）
2. 点一下变 ON，**标签文案也变**（`⏱ 等距` ↔ `⏱ 按时钟`）
3. 时钟模式下空闲色带必须拿到 `.scaled` 类——**否则切换只是换了个字**

第 3 点最容易漏：只断言"按了之后 data-on 变了"和断言"模式真的生效"是两件事。

#### 发现 3（最重要）：harness fixture 用的是**错的契约字段名**

KPI 断言第一次跑就红：

```
✗ the KPI strip rendered 5 cells
```

一个都没有 token。查下去发现 fixture 写的是：

```js
usage: { input: 120, output: 40 }        // ← 探针自己编的
```

而 `normalizeUsage()` 读的是：

```js
num(u.inputTokens) + num(u.cacheReadTokens) + num(u.cacheWriteTokens)
```

**真实契约是 `inputTokens` / `outputTokens`。** smoke 里所有 fixture 用的都是正确
名字，只有浏览器 harness 用了错的——因为它从没被 token 相关的断言看过。

也就是说：**这个 harness 三年来一直喂着一份"插件读不懂的 usage"，而 KPI 就这样
一直显示 5 格，没人发现。**

修 `test/browser/fixture.js`（`harness.html` 是生成物，且在 `.gitignore` 里），
改完 token KPI 立刻出现。

顺带一个坑：第一次我改了 `harness.html` 然后重新生成，**改动被覆盖了**。生成物
必须改源文件——这点很简单，但我确实先改错了地方。

#### 又踩一次"按数量断言"

KPI 第一版写的是 `if (kpis.length < 6) fail(...)`。变异测试删掉错误数那一格：

```
TV PLUGIN SMOKE TEST … PASS
```

因为这份 fixture 渲染的是 **7 格**（五个固定 + 请求 tokens + 生成 tokens），
删一格还剩 6，**越过地板线**。

**数量断言在"实际数量 > 承诺数量"时永远失效。** 改成按标签逐个核对，立刻抓到：

```
✗ the KPI strip is missing ["错误"] (rendered: ["7轮次","6步骤","3工具","3.5 min工具总耗时","560请求 tokens","140生成 tokens"])
```

这是这一轮第 3 次栽在同一件事上（§13.56 的 `keyboard = "ok"`、§13.60 的两条同名
chip、本节的数量地板）。**"至少 N 个"不是覆盖率的断言。**

#### 变异验证

| 变异 | 结果 |
|---|---|
| 删掉错误数 KPI | `missing ["错误"]`（第一版数量断言漏报） |
| 时钟按钮 `onClick: () => {}` | 三条同时红（data-on / 标签 / scaled） |
| gap band 忽略 `clockAxis` | `clock mode is on but the gap band is not marked scaled` |

#### 教训

1. **逐条 grep 比"记住教训"可靠。** 前两节都写了"分类器≠渲染"，第三节还是在同一
   形状上找到两处。方法对了才不会漏。
2. **fixture 也是被测代码的一部分。** 它写错了字段名，整组功能就变成测不到——而且
   看起来一切正常（KPI 有 5 格，只是缺两个）。
3. 数量断言只在"实际数量恰好等于承诺数量"时有效。**要么按名字核对，要么别用数量。**


### 13.63 详情面板 ⤢ 展开：按钮存在但没人点过；顺手抓到我自己写错的存储断言（2026-11-25）

#### 补的覆盖

README §2 有一行：「详情面板可 ⤢ 展开全高 / ⤡ 收起」。`.dstv_panelToggle` 在探针里
从未被点击。

补的断言（15a 组）：

1. 点开一个步骤站，`.dstv_detail` 出现，里面有 `.dstv_panelToggle`
2. 第一次点击 → 拿到 `.full` 类、**高度真的变大**、字形变 `⤡`
3. 展开后 `.dstv_dBody` 仍然 `overflow-y: auto|scroll`
4. 再点一次 → 收起、字形回 `⤢`

第 3 条是这组的重点。展开面板的目的是"看得更多"，而如果展开后正文不再内部滚动，
它会把整个页面顶长——**看起来展开了，实际是更糟的体验**。这是本项目反复记的
那条（面板必须内部滚动、不许溢到宿主里）。

#### 顺带抓到我自己写错的一条断言

加完这组，**另一个毫不相关的组红了**：

```
✗ more than one view-state key was written: ["dstv:view:1:session-1","dstv:view:1:session-2"]
```

§13.59 加 `storage` 组时我写的是「至多一条 `dstv:view:1:` 键」。而 README §10 的原话是
**每个会话一条**。第 8b 组早就故意用 `session-2` 重挂载来验证状态不泄漏，所以
两条键是**正确结果**，我的断言才是错的。

这条一直没红，因为它挂在**组之后**——任何新组只要让面板处于正常状态，两条键就
都在，"最多一条"立刻炸。

修法：改判「至多两条 / 键不重复 / 每个都符合 `dstv:view:1:<会话>` 形状」。

**这是同一类错误的第 4 次**：把"我记住的数量"当成"契约的数量"（§13.56
`keyboard = "ok"`、§13.60 两条同名 chip、§13.62 的 `length < 6`）。

#### 变异验证

| 变异 | 结果 |
|---|---|
| `onClick: () => {}`（按钮失效） | 三条同时红（`.full` 没加 / 高度没变 / 字形没变） |
| CSS 注入 `.dstv_detail.full .dstv_dBody{overflow-y:hidden}` | `the expanded panel's body no longer scrolls internally (overflow-y=hidden)` |

#### 教训

1. **新组会让旧组的断言现形。** 这次是"存储断言"被"展开组"顶出来的：旧断言写错
   了但要等到某个新状态才暴露。**加测试之后要重跑全部**，别只看自己那一组。
2. 展开类交互必须断言"展开之后还能正常用"（内部滚动），而不只是"展开了"。
   状态变化和能力保持是两件事。


### 13.64 功能清单上最后两处零覆盖：子调用卡片与证据等级（2026-11-25）

#### 收尾

§13.62 的逐条 grep 表里还剩两条 `probe=0`：

- `.dstv_subCard` —— README §2「子调用链完整卡片（子调用自己的参数 / 结果 / 耗时 / 错误）」
- `.dstv_evRow` —— README §2「证据等级：逐项标注这份数据是原始记录、近似重建、还是可能不全」

两条都补上了（15c 组）。

#### 坑 1：没有"工具站点"这种东西

我按 `aria-label` 找含「工具」的站点：

```js
.find((o) => (o.getAttribute("aria-label") || "").indexOf("工具") >= 0)
```

匹配到了——但那是**步骤站**，因为它的 meta 里写着「1次工具」。**工具调用是步骤站
内部的 cell，不是独立站点。** 于是断言在一棵没有子调用的树里找子卡，报
`shows no sub-call section`。

诊断办法：直接把 15 个站点的 label 全打出来看。真正的目标是「轮次 2 的步骤」——
fixture 里只有那一站带嵌套的 `jest` 子调用。

**又一次"断言没命中目标"**（§13.60 坑 3、§13.63 存储断言同型）。

#### 坑 2：`fail()` 不中断执行

第一版写成：

```js
if (summary === undefined) fail("…");
else if (…) fail("…");
const det = summary.parentElement;   // ← summary 是 undefined 就炸
```

探针的 `fail` 只是 `failures.push(m)`，**不抛**。所以判失败之后代码继续跑，
在 `undefined.parentElement` 上抛 TypeError，整个探针变成
`Evaluation error` —— 一条断言都没收集到，比"红"更糟（红至少告诉你哪条错了）。

修法：判失败之后用 `else { … }` 把后续包起来，别指望 `fail` 短路。

**这是个通用陷阱：所有 `if (x === undefined) fail(…)` 后面都必须假设 x 仍然
是 undefined。**

#### 断言写了什么

子调用：

1. 步骤站的详情里必须有「子调用」小节（即使折叠着——读者不展开也该看到数量）
2. 小节标题要写出**数量**
3. 展开后出现 `.dstv_subCard`，且卡片里写的是**子工具名**（`jest`），不是父工具（`bash`）

第 3 点是关键：卡片挂错工具是最容易犯又最难看的错。

证据等级（在「原始请求」标签下）：

1. `.dstv_evRow` 必须存在
2. 每个 chip 都必须有 `title` 解释——"近似重建"四个字没有解释就是黑话
3. chip 文案里必须出现「重建」，因为消息列表确实是重建的

#### 变异验证

| 变异 | 结果 |
|---|---|
| 子调用小节 `&& false` | `shows no sub-call section although the fixture has one` |
| 证据行 `&& false` | `the request tab shows no evidence-level chips` |
| 去掉 chip 的 `title` | 三条同时红（原始记录 / 近似重建 / 可能不全） |

#### 至此 README §2 的功能条目全部在浏览器里至少有一条断言

探针：**20 组 / 128 条断言**（本轮开始时 14 组 / 57 条）。

#### 教训

1. **"找到元素"不等于"找对元素"。** `indexOf("工具")` 匹配到的是步骤站，
   因为站点标签里混着 meta 文本。选元素要靠结构，不要靠可见文案。
2. 测试辅助函数如果不抛，就必须显式 `else` 保护后续代码。`fail()` 之后的一切
   都在 undefined 上运行。


### 13.65 三个复制按钮只验过一个，minimap 只验过"存在"（2026-11-25）

#### 复制按钮

README §2 承诺了三个入口：

| 入口 | 产出 |
|---|---|
| 🔗 复制锚点 | `tvp1:e3019` |
| 📋 复制本步复盘 | 该步的 Markdown 包 |
| 📋 Markdown（头部） | 整段轨迹 + 附录 |

探针只验过第一个。后两个函数的**单元测试很足**（`buildStepMarkdown` /
`buildTraceMarkdown`），但按钮本身从没被点过——**调用点接错 builder 是可以直接
上线的**。

补的断言：

`📋 复制本步复盘`
- 剪贴板真的收到东西（≥80 字符）
- 有 markdown 标题
- 提到本步调用的工具
- **不含另一站的工具结果**（`128 passing` 属于轮次 2，本步是轮次 1）

最后一条是关键：本步包和整段包最容易混淆，而"内容正确"只能靠"不该有的东西不
在里面"来证。

`📋 Markdown`
- 剪贴板收到东西
- **严格大于**单步包
- 含后面轮次的文本（`第 7 轮问题`）
- 有附录标题

#### 变异验证（一个都没白写）

| 变异 | 结果 |
|---|---|
| 本步包改用 `buildTraceMarkdown` | `leaked another step's tool result` + `is not larger than one step's pack` |
| 整段导出只取前 5 站 | `does not include the later turns` |
| 附录标题换成 `-` | `has no system-prompt appendix` |

#### minimap：只验了"色块存在"

`.dstv_miniTick` 在探针里出现 0 次。README §2 说的是「**点击色块即跳转**，
回放时高亮当前站点」——**跳转和高亮两件事都没验**。

补（15d 组）：

1. 色块数必须**等于站点数**（1:1，不是"差不多"）
2. 每个色块必须有 `data-k`（颜色编码是 minimap 的全部价值）
3. 点第 7 个色块 → 站点列表必须选中第 7 个（**两个入口必须一致**）
4. 高亮色块必须**就是**被选中的那个

第 3 条是这组的核心：minimap 和站点列表是**同一份数据的两个入口**，它们不一致
比没有 minimap 更糟。

#### 顺带又一个状态陷阱

写完这组，`await press("End")` 报 `could not return to the overview`。

因为刚点过色块，`document.activeElement` 是**那个色块按钮**，而它有自己的 roving
focus 键盘处理，把 `End` 吃掉了，事件从没冒泡到面板处理器。

修法：`root.focus()` 之后再按。

这是**第四次**被"当前焦点/状态"咬到（§13.56 / §13.60 / §13.63 / 本节）。规律很
清楚：**任何跨组的键盘操作，都必须显式把焦点放回面板。**

#### 变异验证

| 变异 | 结果 |
|---|---|
| 色块 `onClick` 去掉 `seek` | `clicking minimap tick 7 selected [1] — the two affordances disagree` |
| 去掉 `data-k` | `15 minimap tick(s) carry no data-k colour key` |

#### 教训

1. **"函数有单测"和"按钮接对了"是两件事。** 三个复制入口里两个从没被点过，
   接错 builder 完全能上线。
2. 同一份数据的多个入口，必须断言它们**互相一致**，而不是各自"有反应"。
3. 跨组键盘操作前先 `root.focus()`——焦点在子控件上时，事件被子控件的处理器吃掉。


### 13.66 锚点输入框：README 的头号 Plus 功能，浏览器里一次都没用过（2026-11-25）

#### 现象

README §2 把这条放在「站点可定位、可复制（Plus 新增）」的第一位：

> 🔗 **稳定锚点**：每个站点都有可复制的引用…粘进工具栏的 🔗 输入框回车即可精确定位；
> **地址栏会同步成 `#tvp1:e3019`**，把这个链接发给别人、或刷新页面，都会回到同一条记录。

探针里 `.dstv_anchorInput` 出现 0 次（只有那次给搜索框加 `:not(.dstv_anchorInput)`
时提过它）。smoke 里 `parseAnchor` / `resolveAnchorInStations` / `anchorLoadTarget`
的单测非常细，但**输入框本身从没被输入过**。

一句话：**解析器测透了，入口没接。**

#### 补的四段（15e 组）

| 场景 | 断言 |
|---|---|
| 垃圾锚点 `not-an-anchor` | 视图**不动**、必须给出「无法识别」 |
| 往返：复制某站锚点 → 取消选中 → 粘回去 | 落回**同一站**、地址栏变成 `#<锚点>` |
| 不在窗口的锚点 `tvp1:e999999`（`hasMore` 关掉） | 不选中任何东西、必须给出「不在当前窗口」 |
| `Esc` | 清空输入框**和**提示 |

#### 三处我自己写错的地方

**错 1：又是焦点。**
第一行 `await press("End")` 想回到总览，但上一组刚点过色块，焦点在色块按钮上，
`End` 被它的 roving focus 吃掉。measuring 一下：

```
✗ DBG before-malformed sel=[1] hash="" warns=[]
```

还没开始测锚点，状态就已经不是总览了。修法：`root.focus()` 再按。

这是**第 5 次**被"当前焦点"咬到（§13.56 / §13.60 / §13.63 / §13.65 / 本节）。
已经不能算意外了——**探针里任何键盘操作前都必须显式聚焦 `root`**。

**错 2：硬编码锚点。**
我最初写 `setA("tvp1:e2")` 然后断言"应该选中第 1 站"。但 `e2` 落在哪里取决于
fixture 的 seq 分配，断言失败时给的信息是：

```
✗ tvp1:e2 resolved to the wrong station: "2 / 15，步骤 1，轮次 1，…"
```

**是我对 fixture 的假设错了，不是代码错了。** 改成**往返验证**：先在某个站点上点
「复制锚点」，把它复制到的串原样粘回去，断言落回**同一站**。这样测的是
"给你的锚点能把你带回来"——这才是这个功能的性质，而且不依赖 fixture 的数字。

**错 3：合成锚点测错了对象。**
我用 `tvp1:p3s7` 想测"合成记录会如实标注"，结果报：

```
✗ a synthetic anchor produced no honest explanation (note "正在向前加载更早历史以定位…（第 1/40 页，已载入 15 站）")
```

因为 `p3s7`（第 3 轮第 7 步）在这份 fixture 里**存在**服务端记录的可能性，
所以走的是"向前翻页"分支而不是"合成"分支。合成锚点只在**未落盘**的记录上出现，
那需要构造一个 `partial` 快照——不是输入一个字符串就能造出来的。

我把这条改成了它真正该测的东西：**不在窗口的锚点必须诚实报告**（关掉 `hasMore`，
用 `tvp1:e999999`）。合成锚点的渲染在 smoke 里已有覆盖。

#### 变异验证

| 变异 | 结果 |
|---|---|
| 去掉 `history.replaceState` 的哈希同步 | `address bar was not synced to tvp1:e4: ""` |
| `resolveAnchorInStations` 恒返回第 0 站 | 三条连锁红（复制按钮不在选中的站上 / 往返找不到 / 无诚实提示） |
| "不在窗口"的提示改成 `null` | `an anchor outside the loaded window produced no honest note` |

#### 教训

1. **解析器的单测覆盖率会掩盖"入口没接"。** 这是本轮第 4 个同类盲区
   （§13.60 契约、§13.62 KPI、§13.65 复制按钮），而锚点是其中最重要的一个。
2. **断言要落在功能性质上，不是 fixture 的数字上。** 往返验证比"e2 应该在位置 1"
   更强也更稳。
3. 输入一个字符串**造不出**"未持久化"状态。测某个状态前先确认这个状态下
   前置条件真的成立，否则测的是另一个分支。


### 13.67 ⚡ 提示词变更：fixture 里连 promptChange 字段都没有，整块 UI 不可达（2026-11-26）

#### 现象

README §2「原始请求」标签下有一条：

> ⚡ **提示词变更**：当次请求相对上次的差异摘要——系统提示字符数变化、
> `+ 新增` / `- 移除` 的工具名（`initial` 为首份系统提示）。

`.dstv_diffBox` 在探针里出现 **0 次**。

一开始以为只是"没写断言"。查下去发现更彻底：**fixture 的请求里没有
`promptChange` 字段**。

```js
{ … prompt: { system: "你是助手。", tools: [] } }   // 没有 promptChange
```

而渲染条件是 `diff !== null`，`diff = promptDiffOf(r.promptChange, …)`，`change == null`
直接返回 `null`。**所以这块 UI 在浏览器里从来没有存在过，不是"没测到"，是"不存在"。**

`promptDiffOf` / `promptTextDiff` 的单测非常详细（40 行上限、首尾裁剪、`narrows`
标记都覆盖了）。**又一次同型盲区**（§13.60 契约 / §13.62 KPI / §13.65 复制按钮 /
§13.66 锚点），而且这次是最彻底的一次：不是入口没接对，是入口根本不存在。

#### 修 fixture

给第 2、3 条请求加 `promptChange`，并且**故意让两次变更方向相反**：

| 请求 | 相对上一次 |
|---|---|
| turn1 step2 | 加一行提示（`新增一条。`）、加一个工具（`read`） |
| turn2 step1 | 减两行提示、减两个工具（`pwsh` `read`） |

只测"新增"是最容易漏的一半——**只显示 addition 的 diff 是完全可能的实现缺陷**，
而且看起来一切正常。

#### 断言

- 有 `.dstv_diffBox`
- 新增侧：有 `+ read` 且带 `.dstv_diffChip.add`
- 字符增量必须写成 `18 → 5`（**两个数**），不是只给一个
- 展开后有 `.dstv_diffSide.add`，内容含 `新增一条`
- 删除侧：有 `-` chip、`.dstv_diffSide.del`，内容含 `请遵守规则`

第 3 条来自一个很小的判断：`系统提示字符 18` 这种写法**读者无法知道是变多还是变少**。
项目里凡是要表达"变化"的地方都必须给出两端（这也是 §13.62 里时钟轴"标签必须变"的
同一条原则）。

#### 变异验证

| 变异 | 结果 |
|---|---|
| `diff box && false` | 两条红（新增侧 + 删除侧） |
| `toolsRemoved = []`（只显示新增） | `removed tools are not marked (- chip)` |
| 字符增量只给一个数 | `the delta does not show before AND after: "系统提示字符 18"` |

第二个变异尤其值得记：它验证的正是"我特意让两次变更方向相反"这个设计——
如果只有新增那一条请求，`toolsRemoved = []` 这个变异**会绿**。

#### 教训

1. **"零覆盖"有两种，第二种更隐蔽**：入口没接（锚点那种），和**数据根本没有**
   （这次）。前者探针里至少能看到元素，后者元素从未存在，grep 也是 0，看到的
   现象完全一样。要区分它们，得问"这个元素的渲染前提，fixture 满足吗"。
2. **fixture 也是被测代码**（§13.62 已经记过一次，那时是字段名写错）。这次是
   字段根本没写。每次补断言前先确认：**这个 UI 块要渲染，前提条件在当前 fixture
   下成立吗？**
3. 测一个"变更"类 UI，**必须两个方向都测**。单向测试对"只实现了一半"这种最常见
   的缺陷完全无能为力。


### 13.68 「原始请求」四个段一个都没验过，而 Token 用量里是硬编码英文（2026-11-26）

#### 现象

README §2 把「原始请求」拆成四段：**系统提示全文 / 工具目录 / 消息列表 / Token 用量**。
`.dstv_dSection` 在探针里出现 **0 次**——整个请求标签从没被结构性地看过一眼。

#### 真 bug：中文面板里的英文 chip

补断言时先写了个宽泛版：

```js
if (!/请求 tokens|入站/i.test(tabText())) fail(…)
```

它红了。查下去发现 Token 用量那一排 chip 是**硬编码英文**：

```js
jsx("span", { children: ["in ", jsx("b", { children: fmtInt(usage.input) }, "v")] })
jsx("span", { children: ["cache-read ", …] })
jsx("span", { children: ["out ", …] })
```

于是中文界面里显示的是 `in 880  cache-read 320  out 52`。

**而 README §2 的中文原话是「入站（含缓存读 / 写）与出站（含思考）明细」**——
文档用中文描述了功能，实现给的是英文。§13.13 的 I18N3 守卫只查 CJK 字面量（中文
硬编码进代码），**反向的不会查：英文字面量进中文界面。**

#### 修法

加 6 个 locale 键（zh / en 各一份），把这排 chip 接上：

```js
"usage.in": "入站",      "usage.fresh": "未缓存",
"usage.cacheRead": "缓存读", "usage.cacheWrite": "缓存写",
"usage.out": "出站",      "usage.think": "思考",
```

英文侧保持 `in` / `fresh` / `cache-read` / `cache-write` / `out` / `think`。

#### 三处"同一段文字有两个来源"的坑

**坑 1（第 6 次同型）：消息列表的"近似"来自两处。**

这条断言：

```js
if (!/近似|approx|reconstruct/i.test(msgs.textContent)) fail(…)
```

变异（删掉 `detail.requestApprox` 整句警示）**没红**，因为同一段里还有证据等级
chip 写着「近似重建」。删掉长警示句，短 chip 顶上。

修法：断言**只有长句里才有的词**（`按会话日志`）。重做变异立刻红。

**坑 2：`usage.in` 在源码里出现两次**（普通请求 + 压缩请求各一处）。第一次只改了
一处，变异也没红——因为另一处还在。改成 `replace` 全部之后才验证成功。

**坑 3：fixture 没有 cache token。**

`缓存读` 断言红了一次，原因是 fixture 的 usage 只有 `inputTokens` / `outputTokens`，
没有 `cacheReadTokens`。补上 `cacheReadTokens: 320, cacheWriteTokens: 60,
reasoningTokens: 12` 之后，chip 才真的出现。

**这是 §13.67 说的第二种"零覆盖"（数据根本没有）第二次出现。**

#### 断言写了什么

- 四段标签必须都在
- 工具目录必须列出本请求携带的工具（`pwsh`）
- 消息列表必须带**完整警示句**（`按会话日志`）
- Token 用量必须有 `入站` / `出站` / `缓存读`
- 系统提示必须写出字符数

#### 变异验证

| 变异 | 结果 |
|---|---|
| `usage.in` 改回硬编码 `"in "`（两处） | `no 入站 (inbound) chip` |
| 不渲染缓存读 chip（两处） | `does not split out cache reads` |
| 系统提示字符数换成 `—` | `states no character count` |
| 删掉长警示句 | `does not carry the full … warning`（修前绿） |
| 工具目录不写工具名 | `does not list the request's own tool` |

#### 教训

1. **I18N 守卫是单向的。** I18N3 查"代码里有中文"，不查"代码里有英文进了中文界面"。
   后者更难自动检测，但**按可见文案断言**能顺带抓到它——这次就是这么发现的。
2. 同一段里两个来源表达同一个意思，是这类假绿的根源（§13.60 / §13.63 / 本节）。
   修法永远是：**找只有目标来源才有的那个词。**
3. 变异"没红"时，先数目标在源码里出现几次。`replace(o, n, 1)` 只改一处是这类
   漏报的常见原因。


### 13.69 英文界面从没被渲染过；加进去之后先撞了 30 秒上限（2026-11-26）

#### 起点

插件同时提供 zh / en 两套词典。所有测试——smoke 和浏览器探针——**只跑过 zh**。

§13.68 抓到的是"英文字面量跑进中文界面"。反过来那一半更常见：**某条文案只在中文
词典里写了，英文用户看不到它；或者直接把中文硬编码进代码**。I18N3 在源码层扫中文
字面量，但扫不到"英文词典少了一个键，于是 `t()` 返回 key 本身"这种运行时状态。

#### harness 先得能切语言

fixture 的 `t` 是固定的 zh：

```js
var s = (d.zh && d.zh[key] !== void 0) ? d.zh[key] : key;
```

加 `host.lang` + `window.__setLocale(lang)`。

**第一次实现用 `window.__render()`（重新渲染），结果 22 个站点标签还是中文。**
原因：`t` 是同一个闭包，`useMemo(…, [t])` 的依赖没变，缓存值全部保留。真实宿主切换
语言是换掉整个绑定，`t` 的身份会变——所以 `__setLocale` 改成 **`__remount()`**，
立刻 0 泄漏。

这条值得单独记：**语言的"当前值"藏在 `t` 的闭包里时，只在依赖数组里写 `t` 是不够的。**

#### 撞上 30 秒上限

把英文组放进 `probe.js` 之后：

```
✗ Failed to read: Resource temporarily unavailable (os error 35)
```

实测：整条探针 **30.03 秒**退出，正好卡在 `agent-browser eval` 的上限。而且失败形态
是"结果无法解析"，不是一条红断言——**比红更糟**。

两步处理：

1. 两处 `await tick(700)` 改成**轮询等待条件**（通常 <100 ms 就满足）；
2. 英文组**拆到 `test/browser/probe-en.js`**，由 `browser-check.mjs` 作为第二次
   eval 执行，共约 5 秒。

拆完主探针 28 秒、英文 pass 5 秒，都留出余量。

#### 扫描范围踩了两次

第一次把 `.dstv_root` 的 `textContent` 整个扫，报 1 处泄漏：

```
panel text: Trace ViewUserStepToolCompactionerror⏮⇤◀…
```

那是**整个子树**，里面主要是**会话数据**（fixture 自己的中文消息）。
**数据不是翻译问题。**

第二次只扫 chrome，但**漏了详情面板**：大部分文案在详情里，而详情只有选中站点后才
渲染。变异（把一处 usage chip 硬编码成中文）因此**没红**。

修法：`[role=option]` 排除在外（站点标签混着会话原文），面板根只查 `aria-label`，
然后**显式点开一个站点 + 切到原始请求标签**，再扫详情里的 `dLabel` / `dSecHead` /
`cfgChip` / `chip` / 证据行 / diff 框。重做变异立刻红。

#### 变异验证

| 变异 | 结果 |
|---|---|
| 英文词典 `action.clockAxis` 改成「等距」 | `the English UI still shows Chinese in 1 place(s): ["control text: ⏱ 等距"]` |
| 一处 usage chip 硬编码中文（只改 1/2 处） | **绿**（另一处仍是 `t()`，英文侧正常） |
| 两处都改 | `detail text: 入站 880` |

第二行是这一轮**第 3 次**被"同一个词在源码里有多处"骗到（§13.68 的 `usage.in` 也是）。

#### 连带修好的一个计数 bug

`readme-numbers.mjs` 只读 `probe.js`。拆出第二个文件后它继续报旧数字——**这正是它
自己文档里记过的"一个来源 vs 两个来源"盲区（§13.44）**，同一个文件里第二次出现。

改成遍历两个 probe 文件累加。同时发现另一处：`extraAssertions` 用
`/failures\.push\(/` 计数，把 **`parsed.failures.push(...parsedEn.failures)`
（转发）也算成了一条断言**——转发不是断言，它搬的是别处产出的失败。改成只数
`push("…")` 字面量参数。

#### 教训

1. **"没测过英文"和"英文会崩"是两件事，但只有渲染才能分辨。** 28 组观测、189 条
   断言，之前一条都没碰过 en。
2. 引擎有硬超时的时候，**拆文件**比压缩耗时更可靠；失败形态（不可解析 vs 红断言）
   也要在意，前者会掩盖真正的原因。
3. 扫 UI 文案必须区分 **chrome 与 data**。站点标签里嵌着会话原文，那不是缺陷。


### 13.69.8 两条一直标着"未验证"的疑问，结案（2026-11-29）

这两条在之前的清单里挂了很久，每次都被读作"可能是问题"。查完了：都不是问题，理由如下。

**① `eventLocations` 为什么不消费。**

`TrajectorySnapshot.eventLocations: ReadonlyMap<seq, ConversationLocation>` 里，
`ConversationLocation` 有四种：

```ts
| { kind: 'session' }
| { kind: 'turn';  turn: TurnLocation }
| { kind: 'step';  turn: TurnLocation; step: StepLocation }
| { kind: 'unresolved' }
```

关键是最后那个 `unresolved`——**引擎自己会承认"我不知道这个事件属于哪一轮"**，而插件
对缺 `turn`/`step` 的节点用的是"按 `seq` 落进相邻轮次"。看上去后者在猜，但实测下来它是
**更好的**时间线行为：`seq` 就是事件在会话里的位置，一个没有归属的 hook 事件出现在它
发生的时间点（前一轮末尾）正是读者要的。反过来，把 `unresolved` 的事件单独堆成一个
"未归属"分组，会把它从时间线里抽出来，读者反而看不到"这件事发生在第二轮用户消息之前"。

证据：构造 `{ kind: "unknown", seq: 15 }` 夹在两轮（seq 10-11 与 20-21）之间，
站点顺序为 `user → step → unknown → user → step`，落在前一轮末尾。

**结论：不消费 `eventLocations`。** 不是遗漏，是这个字段不提供插件做不到的信息。

**② 搜索在长轨迹下到底慢不慢。**

浏览器实测（真实 DOM，非纯函数）：

| 场景 | 首次输入 | 后续按键 |
|---|---|---|
| 200 站点 | 408 ms | 18–44 ms |
| 1000 站点 | 2322 ms | 34–178 ms |
| 61 站点含一条 1.2 MB 消息 | 59 ms | 31–186 ms |

两个结论：
- `stationHay` **已经**在首次搜索时把拼好的 hay 写回 station（`station.hay = hay`），
  所以后续按键不必重新拼装——这也是"后续按键比首次快一个数量级"的原因。
- 慢的是**匹配集合突变时的重绘**（`alpha b` 从大量命中变少量命中 = 数百个卡片的
  opacity/outline 同时变化），不是搜索本身。要根治只能上虚拟滚动，
  而 200 站点（典型会话规模）稳态 18–44 ms 已经流畅。

**结论：不改。** 记录在这里，是为了下次有人觉得"搜索好像有点卡"时，
能直接看到瓶颈在重绘而不是匹配算法，不用重新测一遍。

### 13.69.9 探针跑不进 CI，于是"探针通过了"可以是关于一段不再存在的代码

浏览器探针跑不进 CI，这是**有意的**：`.github/workflows/check.yml`
末尾写着理由——需要真 Chrome over CDP，而一个时红时绿的浏览器 job 会训练人忽略红构建。

代价在 2026-11-28 这一周具体地暴露了两次：

1. `probe-detail2.js` 涨到 37 秒，超过 `agent-browser eval` 的 30 秒上限。做变异验证时它返回
   `did not return a parsable result`——**读起来像工具出了问题，而不是断言失败**，于是那轮
   "变异验证"看起来是通过的。实际上它什么都没验证。
2. `src/` 在探针跑过之后继续改动，没有任何地方提示。提交说明里写着"探针全绿"，
   而那句话描述的是更早的树。

两个事故的共同点是：**证据和它声称描述的对象脱钩了**，而从 CI 的角度看一切正常。

修法不是把 Chrome 塞进 CI（那会制造上面说的时红时绿），而是让 `browser-check.mjs`
在 PASS 时写一份凭证 `test/browser/probe-receipt.json`：

```json
{ "src_digest": "72f730910b0ee5aa…", "groups": 48, "ran_at": "2026-11-28T14:24:47.345Z" }
```

`probe-receipt-check.mjs` 重算 `src/*.js` 的摘要并对比，不一致就红，并直接告诉你该跑哪条命令。
它进了 `npm run check`（第 11 步）和 CI，所以 `prepublishOnly` 也覆盖到了。

**数字一律不写在这一节里**：探针的组数与断言数由 `readme-numbers.mjs` 从
`test/browser/probe*.js` 数出来并核对 README，这里再抄一遍就是第二个真相源，
而第二个真相源一定会先腐化——本节初稿写的是当时的「48 组 / 314 条断言」，两天后就是错的。

**它证明什么、不证明什么**（写在这里，因为这类守卫最容易变成"有它就安心"）：

- 证明：探针在某个摘要上通过过，而那个摘要与当前的树相同。
- 不证明：探针现在还会通过（只有真的跑才知道）。
- 不证明：有人看过结果。凭证是机器写的，谁都能改文件——它是防遗忘，不是防伪造。

**第一版凭证自己留了最该堵的那个洞。** 它只哈希 `src/*.js`，于是**把断言改弱完全
不被发现**：删掉一百条断言，凭证照样绿——它记录的是"某个探针通过了"，不是"这个探针通过了"。
而这个洞在写完之后立刻就被踩到：0.11.8 里我把 `probe-detail2/3.js` 改成自重建，凭证毫无反应。

现在摘要的定义抽到 `scripts/probe-digest.mjs`，覆盖 15 个文件：`src/*.js`（被测代码）、
`test/browser/fixture.js`（宿主桩——夹具错了就什么都没测）、五个 `probe*.js`（断言本身）、
以及 `browser-check.mjs` / `browser-harness.mjs`（驱动）。两边都 import 同一个函数：
分开算会漂移，而漂移看起来**恰好**像"凭证过期"——对一个专门保证"证据与树相符"的守卫来说，
这是最糟的失败形态。

刻意**不**纳入：`probe-receipt-check.mjs` 自己（改个错误文案就得重跑探针，荒唐），
以及其余门禁脚本（它们校验的是探针的**输出**，且各自有门禁）。

验证：往 `probe-detail3.js` 末尾追加一个空行 → `STALE — the probe inputs changed…`；
恢复 → OK。改 `probe-receipt-check.mjs` 的文案 → 仍然 OK（符合预期）。

首次接入时做过的验证：给 `src/00-locale.js` 追加一个换行 → `probe-receipt-check` 退出码 1，
打印 `STALE — src/ changed after the probe last passed`；恢复后退出码 0。

这条守卫还带来一个必须明说的流程变化：**改过 `src/` 就必须先跑探针再 `npm run check`**。
只改文档、测试或脚本时凭证不受影响，不会打扰。

**同一套逻辑的下半截：探针文件之间也不该有隐式交接。** 上半段跑完把"健康快照"放在
`window.__detailBase` 上交给下一段，注释写着"每个 eval 是自己的作用域"。问题不在作用域，
在于那不是一个**声明过的**契约：它是"上一个文件在 store 里留下的任何东西"。某个组改了
store 又忘了还原，后面三段的起点就被悄悄挪走了；而它只会在某个后继组里表现为
一个看似无关的失败。

现在 `fixture.js` 暴露 `__h.reset()` / `__h.seed()`，每次调用都**重新构造**种子快照
（不是别名，构造器会被再调一遍，所以一段对自身副本的修改污染不到下一段）。
`probe-detail2.js` / `probe-detail3.js` 开头各自 `reset()`，不再读 `__detailBase`。

验证方式不是"跑全套还是绿的"——那是解耦前也能做到的事。真正能证明的是：
**单独 eval `probe-detail3.js`（前面一段都不跑）返回 `failures: []`**；`probe-detail2.js` 同样。
两者都做到了。

（顺带记一笔：改这段时我自己先踩了一次 TDZ——`await tick(400)` 写在
`const tick = …` 之前，报 `Cannot access 'tick' before initialization`。这正是 Z1/Z2
在 `src/` 里盯的那类错误，出现在测试代码里它们管不到。已按正确顺序修好。）

### 13.70 流式快照从没被画出来过；修的时候撞上 30 秒上限，把探针拆成两半（2026-11-26）

#### 现象

`snap.partial` 是 DSH 的**流式快照**——模型正在生成时那半截回复。**插件在实际使用中
大部分时间处于这个状态。**

而浏览器探针里 `partial` **永远是 `null`**。所有 `setSnap({… partial: null })`，一个
例外都没有。

smoke 对这块的投影覆盖很细（124 处引用，含 `partial preview missing`、按 callId 去重、
断流后不重复挂载），但**没有任何一次把它画到屏幕上**。§13.67 是"fixture 缺字段"，
这里是"fixture 字段永远是空值"——**同一类盲区的第三种形状**。

补的第 18 组：

1. 给一个 `partial: { turn: 3, step: 2, blocks: [{kind:"text", text:"正在搜索…"}] }`
2. 流式文本必须**出现在屏幕上**（这是 partial 存在的全部意义）
3. 必须有 `data-live` 标记——"出现了"和"被标记为进行中"是两件事
4. 传输控件必须渲染进度指示
5. 最终记录到达后：`data-live` 必须消失、流式预览**不能作为重复卡片残留**、
   最终内容必须在

第 5 条是流式 UI 最容易错的地方：**预览收不干净会变成重复内容**，而重复内容看起来
完全正常。

#### 变异验证

| 变异 | 结果 |
|---|---|
| `const p = null`（忽略 partial） | `the streaming partial's text is not rendered anywhere` + `carries no data-live marker` |
| `live: true`（站点恒为 live） | `the live marker survived after the final record arrived`（+ 另一组连带红） |
| partial 永不清空 | `the streaming preview lingered as a duplicate` |
| — | 三条断言各自独立生效，互不掩护 |

#### 撞上 30 秒硬上限

加完这组，整条探针 **27.4 秒**，而 `agent-browser eval` 在 30 秒处硬超时。
失败形态是 `Failed to read: Resource temporarily unavailable (os error 35)`——
**不是一条红断言，是"结果无法解析"**。比红更糟。

探针里 **19.8 秒是固定 `await tick(...)` 睡出来的**。两步处理：

**第一步：把等待改成轮询。** 回放部分原来写死 `await tick(2200)` 等"选中项有没有前进"，
改成 `waitFor(() => selected()[0] > n0, 4000)`——通常 1 秒内就返回。再把 22 处
`await tick(200)`（点击后等 React）降到 120 ms。固定等待从 19.8 s 降到 13.7 s。

**第二步：拆文件。** `probe.js` 只留交互部分（组 1–8），`probe-detail.js` 接状态/主题/
降级/流式部分（组 8b–18）。两次 eval 共享同一个页面，第二半从第一半留下的状态继续。
实测 **11.4 s + 16.3 s + 1.0 s（英文）**，各自都有余量。

#### 拆分时踩的两个坑

**坑 1：`root` 变成了脱离文档的节点。**

```js
const root = document.querySelector(".dstv_root");   // 在第二半开头取一次
```

而组 8b 会 `__remount()`——**替换掉 `.dstv_root` 元素**。之后所有 `root.focus()` 都在
一个已经摘下来的节点上调用，`press("End")` 打不到任何东西。四条失败长这样：

```
✗ a malformed anchor moved the view to [1]
✗ could not deselect before pasting the anchor back
✗ an anchor outside the loaded window still selected [2]
✗ could not return to the overview after the minimap checks
```

**四条全都像是键盘 bug，没有一条是。** 改成 `const rootEl = () => document.querySelector(...)`
每次现取。

（对照：拆分之前的单文件里 `root` 是在 remount **之后**才取的，所以没有这个毛病——
是拆分引入的。）

**坑 2：剪贴板桩的数组跨不过 eval 边界。**

第一半的 `const wrote = []` 捕获在 `navigator.clipboard` 的闭包里，第二半读不到
（每次 eval 是独立作用域），报 `ReferenceError: wrote is not defined`。在第二半重新装
一个桩。

#### 顺带修掉计数与实际不符

`browser-check.mjs` 只把英文 pass 的 `englishLeaks` 合并进 `info`，漏了 `localeSwitch`，
于是**打印 28 组、README 写 29 组**——门禁读三个文件、运行时读两个。改成全量合并。

#### 教训

1. **"字段存在"和"字段有值"是两回事。** §13.67 是字段缺失，这里是字段恒为 `null`，
   探针里看到的都是 0，现象完全一样。
2. **在实际使用中最常出现的状态，恰恰最容易被测试跳过**——因为构造它需要额外的数据，
   而"健康快照"看起来更省事。
3. 引擎有硬超时时，**先量再改**：19.8 s 的固定等待是量化之后才发现的，凭感觉只会去
   优化渲染。
4. 拆文件会引入**新的状态类 bug**（脱离文档的节点、跨作用域变量）。拆完必须重跑全部，
   并且对"看起来像功能 bug"的失败先怀疑拆分本身。


### 13.71 无障碍结构扫了一遍：唯一真实发现是"这个 live region 有没有真的播报"（2026-11-26）

#### 做了什么

对渲染好的面板跑一遍结构性 a11y 检查（不是 axe，是手写的确定性检查）：

- 重复 `id`
- 没有可及名称的按钮
- `<img>` 缺 `alt`
- 内联 `onclick` 的 div
- `tabindex > 0`
- `aria-hidden="true"` 里包着可聚焦元素

**结果：全部通过。** 角色集合是 `region` / `listbox` / `option`，正好是这套 UI 该有的。

#### 差点报一个假 bug

面板里有一个 `aria-live="polite"` 区域。我先测了一下"选中站点 / 按方向键后它有没有变"，
三次都是空字符串：

```
{ initial: "", afterClick: "", afterArrow: "" }
```

看起来像"live region 声明了但永远不填"，典型的**为过检查而存在**的假无障碍。

**但那是设计如此**：这个区域只播报**锚点翻页进度**（翻页可能持续几十秒，期间屏幕上
只有一个 chip 在变，读屏用户什么都听不到）。而站点列表的选中变化**本来就该由焦点播报**
——`role=option` + roving tabindex，移动焦点时辅助技术会自己读，再塞一条 `aria-live`
反而会重复播报。

验证：触发一次坏锚点，区域立刻有了内容：

```
before: ""
afterBadAnchor: "锚点格式无法识别"
```

所以它不是假的，是我的探测方式问错了问题。

#### 加了一条断言

`.dstv_visuallyHidden` 在探针里出现 **0 次**。补上（在 15e 锚点组内，顺手）：

1. 存在 `aria-live` 区域
2. 它是 `polite`
3. **画出来的提示，必须同时出现在 live region 里**

第 3 条是核心：这个区域存在的唯一目的就是"让看不见的人也知道"，
**只测元素存在等于没测**。

| 变异 | 结果 |
|---|---|
| live region 的 children 恒为 `""` | `the anchor note was painted but not announced (live region: "")` |

#### 教训

1. **a11y 的静态结构检查很容易全绿而毫无信息。** 这次真正有价值的只有一条：
   "播报区域有没有真的播报"。元素存在 ≠ 功能存在。
2. 探测之前先问"这个东西**该**在什么时候有内容"。我差点把一个**按设计条件填充**的
   区域报成缺陷——如果直接改了代码，就是把正确实现改坏。
3. 反过来记：**永远不填的 live region 是真的常见缺陷**，所以这条断言值得留。
   判断依据不是"我测的时候它是空的"，而是"在它该有内容的场景下它是否还是空的"。


### 13.72 900 站的一次按键要 1.5 秒；元素缓存把它压到 20 ms（2026-11-26）

#### 先量，别猜

真实会话有多大？本机最大的一个 `session.v4.jsonl.zstd` 解压后 **12143 条事件**，
其中 980 个 step、234 条 user/message。DSH 的窗口是
`{maxMessages: 500, turnWindow: {minMessages: 50, minTurns: 2}}`，也就是**最多约
500 条消息**；按 2 step/轮 估算，窗口撑满时是 **600–900 个 station**。

浏览器里实测（同一份数据重复 set，取第 2–4 次，排除首次 DOM 创建）：

| station 数 | 一次重算 | 搜索框一次按键 |
|---|---|---|
| 200 | ~350 ms | — |
| 300 | — | 361–637 ms |
| 600 | 876–1764 ms | — |
| 900 | — | **1346–2172 ms** |

900 站时**每敲一个字卡 1.5 秒**——搜索等于不可用。

#### 第一次尝试：React.memo。失败，而且更慢

把站点卡片抽成 `StationSlot` + `React.memo`，量出来 **比不改还慢 50%**：

- `memo` 默认浅比较，而**每次 fold 都新建 station 对象**，所以永远不 bail out；
- 还多了一层组件。

改成按值比较（预先算一个 `stationSig` 字符串）后只回到原水平。原因见下。

#### 真正的原因：重建元素 ≠ 重渲染元素

React 在 **元素对象引用相同**时会跳过整棵子树。但 `stations.map(...)` 每次都造新的
`jsx(...)`，引用必然变，于是 900 张卡片和 900 个 minimap 刻度每次都重渲染。

加一层缓存即可：

```js
const sig = [stationSig(s), stationSig(prevStation), i, N, reached, isActive, matched, clockAxis, revealedNull].join("\u0002");
const hit = cardElCache.current.get(s.id);
if (hit !== undefined && hit.sig === sig) return hit.el;
const el = jsxs(...);           // 原样不动
cardElCache.current.set(s.id, { sig, el });
return el;
```

#### 结果

| 场景 | 之前 | 之后 | 倍数 |
|---|---|---|---|
| 600 站一次重算 | 876–1764 ms | **12–38 ms** | ~40× |
| 900 站一次按键 | 1346–2172 ms | **23–167 ms** | ~15–60× |
| 300 站一次按键 | 361–637 ms | **16–26 ms** | ~20× |

#### 签名里必须包含什么（漏一个就是陈旧渲染）

这不是"顺手加个缓存"，**每个卡片读的东西都得进签名**。实际踩到两个：

**① 概览态的 roving tab stop。** `tabIndex: isActive || (revealed === null && i === 0)`
——站点 0 在概览态是唯一的 tab 停靠点，选中任何站点后就不是了。但它的
`reached` 和 `isActive` 都没变，于是缓存命中，**tab 停靠点留在原地**：

```
✗ the roving tab stop did not follow the selection
```

**② minimap 的高亮。** 刻度的 `data-active` 依赖 `revealed`，签名里漏了就会一直亮在
旧位置：

```
✗ the minimap highlight is on [] but the selection is [7]
```

两条都是浏览器探针抓的，不是推理出来的。

#### 处理器也不能被缓存

缓存下来的元素**带着它被创建时的闭包**。`seek` 和 `stationOnKeyDown` 每次渲染都重建，
如果卡片捕获旧的那份，方向键就会读到**旧的选中项**。做法是中间隔一层 ref：

```js
handlersRef.current.seek = seek;
handlersRef.current.keyDown = stationOnKeyDown;   // 每次渲染刷新
onClick: () => handlersRef.current.seek(i),       // 元素可以缓存，行为永远是最新的
```

同时缓存必须在**语言或会话切换时清空**（`t` / `sessionKey`），否则旧语言文案会一直
留在缓存里；把它们放进签名也可以，但那样每次切语言都要全量失效，不如直接清。

#### 顺带：搜索淡化从"每个卡片一个属性"改成"容器一个属性"

`data-seek-dim` 原来写在每个 station 上，所以**第一次按键**（`searching` 由 false 变
true）会让 900 张卡片全部失效——单这一步就要 2.4 秒。改成：

- 容器上 `data-searching="true"`（listbox 和 minimap 各一个）
- 样式用 `.dstv_listbox[data-searching=true] .dstv_station:not([data-dim=true]):not([data-match=true])`
- 卡片只保留 `data-match`

`searching` 于是完全退出卡片签名，第一次按键从 2365 ms 降到 275 ms。
修完之后再算一次：**16–26 ms**（300 站）。

#### 补上了一块从没测过的功能

`加载更早历史` 的按钮存在性测过，但**"真的把更早的一页插进来会怎样"从没测过**。
而那正是所有索引都会平移的时刻（`aria-label` 的 `第 N / M`、`data-station-idx`、
锚点键）。

新增的第 19 组：造 10 轮 → 选中第 6 个 → 再塞进 10 轮更早的，然后断言

1. station 数从 20 变 40；
2. **读者仍停在同一个站**（按轮次号比对，索引必须变而轮次不能变）；
3. 编号全部重算（`/ 40`），`data-station-idx` 仍是 `0..N-1`。

实测行为是对的：选中项从 index 5 移到 25，轮次 103 保持不变，首站标签从
`1 / 20` 变成 `1 / 40`。

补这一组时还修了一处**探针自身的副作用**：这一组把整个快照换掉了，却没还原，
导致后面英文 pass 找不到「原始请求」标签——**恢复时必须连 `requests` 一起还原**，
只还原 `eventNodes` 是不够的（没有请求就没有那个标签）。

#### 一处诚实的空白

签名里的 `i`（位置）目前**没有独立守卫**：所有能改变位置的真实路径（prepend）同时
也会改变 `N`，而 `N` 在签名里，所以把 `i` 删掉的变异**仍然是绿的**。`i` 留着是对的
（位置确实影响 `aria-label`、`data-station-idx`、`tabIndex`），但要构造"位置变、
N 不变、站点集合不变"的场景只能靠人为重排，不真实。所以这里只有"代码是对的"，
没有"变异会红"。

#### 教训

1. **先量再改。** 第一次上 `React.memo` 反而慢 50%，因为没搞清瓶颈是"重建元素"而不是
   "重渲染组件"。用 `--cpu-prof` 定位到 fold 只占 27 ms / 900 ms，剩下的全在 React。
2. **缓存 = 把正确性押在签名上。** 每个被缓存元素读取的输入都必须在签名里，包括
   "我没想到会变"的那种（tab 停靠点、minimap 高亮）。两次都是探针抓的。
3. **不要在缓存元素里捕获闭包。** 用 ref 转发，元素可以复用而行为永远是最新的。
4. **性能优化最容易顺手漏掉功能测试。** 这次是在优化过程中才发现「加载更早历史」
   从来没有真正被测过——而它恰好是所有索引平移的源头。


### 13.73 拿真实会话跑了一遍：签名原来是按字节数算的（2026-11-26）

#### 为什么用真实数据

fixture 是理想化的：短文本、干净的字段。真实会话不是。本机一个
`session.v4.jsonl.zstd` 解压后 12143 条事件，把它的
`user/message` / `assistant/message` / `tool/call` / `tool/result` 映射成
`eventNodes` 的窗口（1000 个节点，**1.11 MB**，其中 122 个单节点超过 2 KB），
再喂给面板。

#### 结果：渲染是对的

- **695 个 station**，KPI 读出 11 轮次 / 193 步骤 / 185 工具 / 0 错误
- 零运行时错误
- 面板还报了一条 `⚠ 305 条记录无法识别 [tool-call]`——**这是我的映射错了，不是插件错了**：
  官方投影里工具调用是 assistant 的 **block**，不是节点类型。插件把不符合契约的记录
  大声报出来（而不是静默丢弃），正是 README §12 承诺的行为。

#### 但性能回退了：`warm` 从 25 ms 变成 1173 ms

同一份数据重复喂，第 2 次本该命中元素缓存，结果要 **1.17 秒**。

原因是签名函数的第一版：

```js
[ s.kind, s.id, s.text, s.payload, s.args, ... ].map(String).join("\u0000")
```

fixture 里 `s.text` 是十几个字，真实会话里一条工具结果就是几十 KB。
`join` 会**把全部字段复制进一个新字符串**——每个 station 一份，每帧一次。
1.11 MB 的窗口就是每帧几 MB 的临时分配。

改成 FNV-1a **滚动哈希**：逐字段逐字符累加，**不产生任何中间字符串**：

```js
const mix = (v) => { ... for (let i = 0; i < str.length; i += 1) h = ((h ^ str.charCodeAt(i)) * 16777619) >>> 0; };
```

仍然线性，但零分配。`warm`：**1173 ms → 30 ms**。

顺带把每站签名**只算一次**（卡片既要自己的签名也要邻居的），从 2N 次哈希降到 N 次。

#### 加了一条专门盯这件事的断言

签名"看起来对"和"覆盖了整段文本"是两件事。第 20 组造一个 20000 字符的正文，
先渲染 `SENTINEL-A`，再把**正中间一个字符**换成 `SENTINEL-B`，要求卡片更新：

| 变异 | 结果 |
|---|---|
| `String(v).slice(0, 64)`（只哈希前缀） | `changing one character deep inside a long body did not update the card` + `the old long body is still on screen` |

#### 剩下的成本：首次 DOM 创建

695 个站首次渲染 **约 1.0–1.2 秒**，之后任何交互 **16–32 ms**。纯 fold 只有 7.2 ms，
所以这一秒几乎全是**新建近万个 DOM 节点**。要再降只能虚拟化（只渲染视口附近的站点），
而那会动到 listbox 的语义（`role=option` 必须代表全部站点）和键盘导航模型——**风险
远大于收益，没有做**。翻页按钮本来就有 loading 态，这一秒发生在"点了加载更早历史之后"。

#### 教训

1. **fixture 的文本长度是假的。** 任何"按字符串比较/拼接"的代码在小 fixture 上看起来
   免费，在真实数据上可能是主要开销。真实数据跑一遍才看得出来。
2. **哈希比拼接更合适的场景是"只做相等判断"。** 第一版把字段拼成字符串是为了可读，
   但那个可读性从没被打印过——代价是每帧几 MB 分配。
3. **缓存的正确性押在"覆盖完整性"上**，所以必须有一个"深改一个字符"的断言，
   否则"只哈希前缀"这种优化会在评审里看起来很合理。

### 13.74 真实数据把「undefined」送进了无障碍名称（2026-11-26）

#### 怎么发现的

§13.73 那次真实会话渲染里，最后一条 station 的 `aria-label` 是：

```
695 / 695，步骤 6，轮次 67，未知内容 · undefined
```

不是样式问题，是**读屏用户会听到"未知内容 · undefined"**。

用真实快照在 Node 里跑 `deriveTraceTree` + `stationAriaLabel` 扫了一遍：
**695 个站点里有 315 个**的标签带 `undefined`。

#### 原因

```js
st.cells.push({ ..., text: `${t("block.unknown")} · ${String(b.kind)}` });
```

这条分支本来是为**未来新增的块类型**准备的（`image`/`other` 就是这么进来的），
写法对"未来的 kind"是对的。但 **kind 完全缺失**时 `String(undefined)` 就是那五个字母。

两种情况必须分开：

| 情况 | 应该显示 |
|---|---|
| 未来的 kind（`{kind:"vector-embedding"}`） | `未知内容 · vector-embedding` ← **命名它** |
| kind 缺失/空（`{text:"..."}`） | `未知内容` ← **不要编一个名字** |

第二种是**畸形记录**，不是新特性。把它叫 "undefined" 比什么都不说更糟。

#### 修法

```js
function unknownBlockLabel(b, t) {
	const base = t("block.unknown");
	const kind = b !== null && b !== void 0 ? b.kind : void 0;
	if (typeof kind !== "string" || kind === "") return base;
	return `${base} · ${kind}`;
}
```

两处（durable 块和 streaming 块）都换掉。修复后同一份真实快照：**0 / 695**。

#### 断言（第 21 组）

一个 step 里塞三种块：正常 text、**没有 kind** 的、**未来 kind** 的。断言

1. 页面上不出现字面量 `undefined`；
2. 任何 `aria-label` 里也不出现；
3. 未知块必须被"说出来"（`未知内容` 存在）——否则这个修复就变成了"把未知块静默丢弃"；
4. **未来的 kind 仍要被命名**（`vector-embedding` 出现在文字里）——否则第 3 条会被
   "一律只显示『未知内容』"满足，那等于又退回不命名。

第 4 条是这组的重心：**只测"不出现 undefined"会诱导出一个更差的实现。**

| 变异 | 结果 |
|---|---|
| 恢复 `` `${base} · ${String(kind)}` `` | `a block with no kind put the literal word "undefined" on screen` |

#### 顺带修了一处文档与行为不符

真实数据里按 `End` 之后 `aria-selected` 全为 false（选中数 -1），我一度当成 bug。
读代码 + 读探针发现**那是设计**：`toEnd()` 把 `revealed` 设回 `null`，也就是
「显示全部 / 回到总览」，`action.toEnd` 的界面文案本来就写的是「显示全部」。

但 README §7 的表格写的是「`Home` / `End` 跳到开头 / 结尾」——**按这句读，End 应该
选中最后一个站点**。行为没错，文档错了。拆成两行写清楚：

| 键 | 行为 |
|---|---|
| `Home` | 跳到第一个站点（选中它） |
| `End` | 显示全部：回到总览，不再选中任何站点（**不是**"跳到最后一个站点"） |

#### 教训

1. **"为未来准备"的分支同样要处理"畸形输入"。** 同一个 `else` 里，`kind` 存在但未知
   和 `kind` 根本不存在，是两种输入、两种文案。
2. **`String(undefined)` 是这类事故的固定配方**，而它出现在一个会进 `aria-label` 的
   字符串里——CI 的静态检查看不见，只有把真实数据渲染出来才看得见。
3. **修 bug 的断言要成对。** 只断言"不出现 undefined"会奖励"全部显示未知内容"，
   所以必须同时断言"未来的 kind 仍被命名"。
4. **行为看起来像 bug、文档看起来像 bug 时，先确认哪个是坏的。** 这次是文档。

### 13.75 Codex 审查：元素缓存漏了 cell 内容，以及一个 hook 位置地雷（2026-11-26）

把 §13.72–13.74 这批改动交给 Codex（Orca worker）只读审查，重点问"签名是否覆盖卡片真正
读的所有输入"。结论：**漏了 cell 内容**。

#### 找到了什么

`renderStationCard` 实际渲染的是：

| cell 字段 | 出现在卡片上 |
|---|---|
| `text` / `thinking` | 助手正文和思考摘要 |
| `name` / `args` | 工具名和参数预览（含 `title`） |
| `errorName` | 失败工具的错误名 |
| `durationMs` | 耗时条宽度 |
| `isError` / `running` | 错误/运行中标记 |

而签名只哈希了 `kind` / `isError` / `running`。于是一个**已结束的步骤**，只要它的
助手 cell 文本变了、而 kind 和两个布尔没变，卡片就会继续显示旧文本。

复现（改一个 cell 的文本，其余不变）：

```
card still shows: "1✓步骤 1助手CELL-ALPHA"
accessible name:  "2 / 2，步骤 1，轮次 1，CELL-ALPHA"
```

**为什么之前的探针没抓到**：第 18 组只验证流式内容"出现过"，没有验证"更新过"。流式之所以
看起来正常，是因为每帧还会动别的状态（`streamTick`），碰巧让签名变了——**能用，但不是在
正确的地方对**。

#### 修法

把卡片真正读的字段全部纳入哈希：

```js
for (const c of s.cells) {
	mix(c.kind); mix(c.id);
	mix(c.text); mix(c.thinking);
	mix(c.name); mix(c.args); mix(c.errorName);
	mix(c.durationMs); mix(c.isError === true); mix(c.running === true);
}
```

`resultText` **故意不进**：卡片不渲染它，而它是最大的字段（真实会话里单条几十 KB）。

新增第 22 组：只改 cell 文本，要求**卡片和它的 aria-label 同时更新**。
变异（只哈希形状）报红：

```
✗ changing a cell's text did not update the station card (card still shows: "…CELL-ALPHA")
✗ the station's accessible name still carries the old cell text
```

#### 顺带修掉的两件事

**① 把 handler 赋值从 render 移到 layout effect。** 在 render 里写 ref 只有"惰性初始化"
被 React 允许，而这个是**每次渲染**都写；一次被丢弃的渲染会把废弃那份闭包留下。

**② 发现一个 hook 位置地雷。** `TraceMapView` 中间有一个

```js
if (N === 0) { …return jsxs("div", …骨架…); }
```

**在它下面声明的任何 `react.useXxx` 都会在空快照/加载态被跳过**，React 直接抛：

```
⚠ 这一块渲染失败  Rendered fewer hooks than expected.
This may be caused by an accidental early return statement.
```

整块面板变成错误卡，看起来像渲染 bug，其实是 hook 顺序 bug。把 layout effect 移到那个
早退**之上**即可。新增门禁 **Z2**：静态检查 `if (N === 0)` 早退之后不得出现 `react.use*`。
变异验证：在早退下面插一个 `useEffect` → `Z2 a React hook is declared below the ... early return`。

（同一次改动也先被 **Z1** TDZ 门禁抓到过一次——`handlersRef` 在声明之前被 use。）

#### 性能：签名改成"每棵树算一次"

把 cell 正文纳入哈希后，真实数据 `warm` 从 30 ms 变成 **105 ms**——因为**每次渲染**都
重新哈希 1.11 MB 文本。

`stations` 数组的**引用**只在 fold 产生新树时变化，所以用它做缓存键：

```js
const sigPack = sigCacheRef.current;
if (sigPack.arr !== stations) { sigPack.arr = stations; sigPack.sigs = stations.map(stationSig); }
```

按键/回放帧拿到的是同一棵树 → 一次都不重算。回到 **21–22 ms**（900 站按键），
真实数据整体重折时仍是 84 ms（那是真的重新算了一遍，理应如此）。

用 ref 而不是 `useMemo`，正是因为这段代码在 `if (N === 0)` 早退**下面**——加 hook 就会
踩上面那个地雷。

#### 复现环境的坑（值得记）

中途用 `build-client.mjs` 重建后直接打开 `test/browser/harness.html` 测，看到"修复无效"。
原因是 **harness.html 由 `scripts/browser-harness.mjs` 生成并内联了旧 bundle**；
`build-client.mjs` 只写 `lib/client.js`。手工验证前必须重新生成 harness，否则测的是上一个
版本。这一条差点让我把正确的修复回滚掉。

#### 教训

1. **"缓存命中"的正确性只能由"每个被读取的输入"保证**，而"卡片读了什么"必须去渲染函数
   里逐行数，不能凭印象。数漏一个 `c.text` 就是一个用户可见的陈旧渲染。
2. **同一个组件里，hook 的位置是有语义的**：早退之上和之下完全两回事。这类 bug 的表现
   （整块面板报错）和原因（hook 少了）相距很远，所以值得一条静态门禁。
3. **性能优化会改动代码结构，而结构改动会碰到与性能无关的地雷**（这次是 hook 位置）。
   所以每批优化都要跑完整探针，不能只跑性能基准。
4. **手工验证也要确认测的是新代码。** 生成物内联旧 bundle 这种坑，会让你怀疑一个正确的
   修复。

### 13.76 审查又抓到两个"不在 station 上"的缓存输入（2026-11-26）

§13.75 修完 cell 内容之后，同一份审查指出了两处**从 station 对象上根本看不出来**的输入。
两处都复现成功、都补了断言、都用变异验证过。

#### ① minimap 的漫游 Tab 停靠点有两个分支

```js
tabIndex: (revealed !== null && i === R - 1) || (revealed === null && i === 0) ? 0 : -1
```

签名里我只哈希了**选中分支** `revealed !== null && i === R - 1`，忘了**总览分支**
`revealed === null && i === 0`。

实测（选中第 5 站后枚举 `tabIndex === 0` 的刻度）：

| 状态 | 之前 | 之后 |
|---|---|---|
| 总览 | `[0]` | `[0]` |
| 选中第 5 站 | **`[0, 5]`** | `[5]` |
| 再选第 0 站 | `[0]` | `[0]` |

两个 Tab 停靠点意味着键盘用户要多按一次 Tab，而且第一下落在"看起来没选中"的刻度上。
更值得注意的是：**这和 §13.72 里站卡踩的是同一个坑**（`revealed === null` 是隐藏输入），
我在卡片上修了、在刻度上又漏了一遍——同一个 bug 形状，两个地方。

修法：签名里放**和 `tabIndex` 完全相同的表达式**，而不是"我记得的那个条件"。

#### ② 耗时条的分母是全局最大值

```js
width: `${Math.round(cell.durationMs / Math.max(1, stats.maxToolMs || stats.toolMs) * 100)}%`
```

`stats.maxToolMs` 是**整份轨迹里最慢的一次工具调用**，不是这个站点的。签名里我哈希的是
`s.maxToolMs` / `s.toolMs`（station 级），**分子对了、分母错了**。

于是：A 站耗时 1000 ms、B 站 100 ms 时 A 的条是 100%；把 B 加到 5000 ms，正确的 A 应该
缩到 20%，但 A 自己的字段一个都没变 → 缓存命中 → 条还是 100%。

| | 第一次 | B 变慢之后 |
|---|---|---|
| 修复前 | `["100%", "10%"]` | **`["100%", "100%"]`**（A 陈旧） |
| 修复后 | `["100%", "10%"]` | `["20%", "100%"]` |

修法：`mix(stats.maxToolMs); mix(stats.toolMs);`——**把卡片真正读的那个变量混进去**，
而不是它看起来"应该等价"的 station 字段。

#### 顺带：缓存淘汰

两张元素 map 原来只在语言/会话切换时清空。而流式站点每折一次就换成 durable 站点（新 id），
翻页又会让所有索引平移，所以 map 只增不减，每个条目还钉着一整棵卡片子树和它的 station 闭包。
现在每次换树时按当前 `stations` 裁剪：

```js
if (cardElCache.current.size > stations.length || tickElCache.current.size > stations.length) {
	const live = new Set(stations.map((st) => st.id));
	…
}
```

（带 `size > length` 前置条件，所以稳态下不会每次渲染都建 Set。）

#### 第 23 组断言

两条都写进了探针，且都用变异确认会红：

| 变异 | 报错 |
|---|---|
| 去掉总览分支 | `the overview minimap should expose exactly tick 0 as its tab stop, got []` |
| 去掉 `stats.maxToolMs` | `the first station's bar kept its old proportion (["100%","10%"] -> ["100%","100%"]) …` |

#### 教训

1. **"这个字段在 station 上吗"是不够的判据。** 卡片还会读父作用域里的派生值
   （`stats.*`）和它自己的位置（`i === R - 1`、`revealed === null`）。签名要抄的是
   **表达式**，不是**变量名**。
2. **同一个 bug 形状会在同一批代码里出现两次。** 站卡的 roving tab stop 修完，刻度的
   roving tab stop 还是错的——因为两次是"分别想起来"的。正确做法是先把
   "所有依赖 `revealed` 的渲染分支"列一遍，再逐个对照签名。
3. **审查者的价值在于它读渲染函数、我读缓存代码。** 这两处的输入都不在我改的那几行里。

### 13.77 harness.html 内联旧 bundle 这个坑，加一道门禁（2026-11-26）

#### 踩的是哪一个

手工验证的流程是：

```
改 src/  ->  node scripts/build-client.mjs  ->  agent-browser open test/browser/harness.html
```

**`build-client.mjs` 只写 `lib/client.js`；`harness.html` 是 `browser-harness.mjs` 生成的，
里面内联了一份 bundle。** 于是第二步之后打开的页面跑的是**上一个版本**的代码。

这次的具体后果：cell 内容进签名这个修复，验证时显示"没生效"，卡片仍然显示旧文本。
差一步就把一个**正确的修复**回滚掉了。第二轮重测才发现问题在测的东西上。

`browser-check.mjs` 每次都重新生成 harness，所以自动化路径永远不会遇到这个坑——
**只有手工验证会遇到**，而手工验证恰恰是最需要信任的时候。

#### 做法

1. `browser-harness.mjs` 把 bundle 的 sha256 前 16 位写进页面：
   `<script>window.__HARNESS_CLIENT_HASH__ = "…"</script>`
2. 新脚本 `scripts/harness-stamp.mjs` 比对页面里的指纹和当前 `lib/client.js`：
   - 页面不存在 → 退出 0（CI 不生成 harness）
   - 没有指纹（这道门禁之前生成的旧页面）→ 退出 1，明确说"它早于这道门禁"
   - 指纹不一致 → 退出 1，并打印两个指纹
   - 一致 → 退出 0
3. `build-client.mjs` 写完后顺手跑一次 `harness-stamp --quiet`，不一致就打印一行提示——
   **在制造陈旧的那一刻就告诉人**，而不是等人去怀疑自己的修复。
4. 加进 `npm run check`（8 步 → 9 步）。

#### 验证

| 状态 | 结果 |
|---|---|
| 刚生成 harness | `harness-stamp: OK (b6b3ce9f58b3bc86)`，退出 0 |
| 改一行 `src/` 后只跑 build | `build-client: note — harness.html is now stale …`，stamp 退出 1 |
| 重新生成 harness | 退出 0 |
| 旧页面（没有指纹） | `STALE — the page carries no bundle stamp, so it predates this guard` |

#### 教训

1. **让"测错东西"变得不可能，比让人记住"要重新生成"。** 这条流程里的每一步都正确，
   组合起来却是错的——只有一道比对指纹的门禁能挡住。
2. **在错误发生的那一刻提示。** 把检查挂在 `build-client` 后面（制造陈旧的时刻），
   比挂在 `open harness.html` 前面（已经晚了）有用得多。
3. **同一个坑值得进 DESIGN。** 否则下一个人（或下一轮的我）会再踩一次，而这次差点
   丢掉的是一个正确的修复。

### 13.78 原地切语言：先写了一个证明不了任何事的断言（2026-11-26）

#### 起因

元素缓存的作用域清理是这样写的：

```js
if (cacheScopeRef.current.t !== t || cacheScopeRef.current.sessionKey !== sessionKey) {
	cacheScopeRef.current = { t, sessionKey };
	cardElCache.current.clear(); tickElCache.current.clear(); sigCacheRef.current.…
}
```

可探针里的语言切换长这样：

```js
window.__setLocale = function (lang) { host.lang = …; window.__remount(); };   // 会重挂载
```

**重挂载 = 全新实例 = 缓存本来就是空的。** 所以我为"切换时清缓存"写的代码，从来没有被
执行到过。真实宿主不会重挂载组件——它换的是 locale 绑定，`t` 换身份、实例还活着。

#### 补的东西

fixture 增加一个**不重挂载**的切换：

```js
window.__setLocaleInPlace = function (lang) {
	host.lang = lang === "en" ? "en" : "zh";
	viewProps.t = host.bind("trajectoryTraceView");   // 新的函数身份
	window.__render();                                // 同一个组件实例
};
```

断言：原地切到 en 之后，**站卡（来自缓存元素）不得残留旧语言的 chrome**。

#### 断言写错了一次

第一版把整块面板的 `textContent` 全部扫 CJK，结果 15 张卡"泄漏"——其实泄漏的是
**测试数据本身**（fixture 的对话内容是中文，理应保留中文）。第二版把 chrome 词表加上
「压缩」，又命中 compaction 卡的数据文案「早期 12 轮对话**压缩**成摘要」。

正确做法：**只查 chrome，且词表里不能有数据会用到的词**。最终用 `步骤|轮次|用户|未知事件`
四个词只扫 `aria-label`。

#### 然后变异测试告诉我：这条断言抓不到它声称的东西

把作用域清理改成 `if (false)` 再跑——**全绿**。

原因：签名里已经包含了翻译过的 station 字段（`label`、`meta`），而 fold 是
`useMemo(…, [t])`，`t` 一变整棵树重建、每张卡的签名都变，缓存自然全失效。

也就是说：

| | 结论 |
|---|---|
| 用户可见行为 | 原地切语言完全正确（这条断言值得留，它盯的是结果） |
| 作用域清理 | **不是这轮行为的必要条件**，它是纵深防御（万一以后某个字段不再在 fold 期翻译） |
| 这条断言能否证明作用域清理有效 | **不能** |

所以注释里写清楚了它证明什么、不证明什么，而不是留一句"覆盖了缓存失效"的假话。

#### 教训

1. **"我加了测试"和"这条测试能失败"是两件事。** 这次两个坑连着踩：先是测了一个走不到
   的分支（重挂载），再是断言的范围包含了不该检查的数据。两次都是靠实际跑出来才发现。
2. **一个通过了的变异，比一个失败了的变异更有信息量**——它说明这段代码可能根本不需要，
   或者断言和代码之间没有因果关系。两种结论都值得写进文档。
3. **删代码比留代码更需要证据。** 我没有删掉作用域清理（它仍然守着会话切换和未来的
   翻译路径），但我必须说清楚它现在没有独立守卫。

### 13.79 性能数字是怎么被机器负载污染的（2026-11-26）

这一轮跑基准时突然看到 200 站首屏 1223 ms、900 站 3176 ms——比早先记的 374 / 992 ms
慢了三倍。查了一下：

```
21:00  up 10:16, 39 users, load averages: 436.81 398.21 355.98
```

**load average 436。** 不是代码回退，是同一台机器上有别的东西在跑。

#### 结论：绝对数字不可信，相对数字可信

所以把整批改动和 `v0.11.4` 放在**同一次会话里背靠背**跑（同样的 load、同样的 harness）：

| | `v0.11.4` | 现在 |
|---|---|---|
| 600 站一次重算 | 1948–2540 ms | 15–120 ms |
| 900 站一次按键 | **超出 30 s 的 eval 上限，测不出来** | 21–69 ms |

`v0.11.4` 的按键基准直接撞上 `agent-browser eval` 的 30 秒 socket 上限（`os error 35`）——
这本身就是一个数据点：旧版本在 900 站上打字是**不可用**的，不是"慢一点"。

#### 以后怎么记录

- 报告性能时，**必须同时说基准和对照是什么、什么时候跑的**，否则数字没有意义。
- 只在**同一次会话、同一台机器、同一份数据**上比较 before/after。
- 首屏（cold）数字尤其不可靠：它包含的是浏览器布局/绘制，受整机负载影响最大。
  真正稳定的信号是**稳态**（按键、重复重算），而那正是用户体验的主体。

#### 顺带确认的三件事

1. **没有垃圾字符串泄漏**：把 fixture 和一份真实会话（260 站、345 KB）分别渲染，扫
   `textContent` 和所有 `title` / `aria-label` / `alt`，再逐个打开每个页签、导出 Markdown
   （298 KB）——命中的 `undefined` 全部在**真实工具输出**里（用户贴的 JavaScript 源码），
   不是我们自己造的。
2. **缓存有界**：连续灌 40 个不同的窗口（站点 id 全换），DOM 始终只有当前窗口的
   40 站 / 40 刻度 / 599 个节点，堆 12 MB。
3. **淘汰逻辑真的在跑**：没有它，流式站点每折换一次 id 就会留下一个元素。

#### 仍然没有解决的（写清楚，不假装）

1. **大窗口首屏 0.4–3 s**（受负载影响）。这个成本是**为每个站点创建真实 DOM**，与 JS 计算
   无关（纯 fold 只有 7–30 ms）。要再降只能虚拟化，而动到 `role=option` 必须代表全部站点
   的语义和 roving tabindex 模型，风险大于收益，**明确不做**。
2. **两处没有独立守卫的输入**（都记在 §13.72 / §13.78）：签名里的 `i`（被 `N` 掩盖）、
   作用域清缓存（被签名里的翻译字段掩盖）。两者都删得掉而测试全绿。
3. **真机验证**：这个面板从来没有在**真实的 DSH 会话**里打开过，只有 harness。
   `browser-check` 覆盖的是行为，不是"在宿主里能挂载"这件事本身。

### 13.80 发布之后发现：本机 DSH 跑的还是 0.11.3（2026-11-27）

#### 现象

发完 `0.11.5`，顺手查了一下本机真实 profile：

```
~/.dsh/profiles/web/package.json
  "dsh-trajectory-traceview-plus": "file:<repo>"

~/.dsh/profiles/web/node_modules/dsh-trajectory-traceview-plus/
  实体拷贝（不是 symlink），日期 Nov 25 12:36，版本 0.11.3
```

**`file:` 依赖不是软链，是 pnpm 打的一份实体拷贝。** 仓库早就 0.11.5 了，profile 里那份还是
11 月 25 日的 0.11.3——所以这台机器上肉眼看到的「轨迹」页签，跑的是**这批改动之前**的代码。

这条比任何一处代码问题都重要：**我所有的"已验证"，验证的是仓库和 harness，不是用户面前
那个面板。**

#### 怎么确认的

1. `dsh --profile verify --dump-config` 里能看到插件条目 → 安装路径正确
2. 在**临时 profile**（`DSH_HOME=/tmp/...`）里装 `file:` → 解析到 0.11.5，说明命令本身没问题
3. 但真实 web profile 里的拷贝时间戳停在 11 月 25 日 → 从来没刷新过

#### 更新的命令

```bash
dsh plugin --profile web add file:<repo>
# 然后重启 dsh web —— 插件模块是启动时加载的
```

临时 profile 里验证过这条命令：`- dsh-trajectory-traceview-plus 0.11.5` → `+ file:…/dsh-trajectory-traceview-plus`，
解析到 0.11.5，退出 0。

#### 教训

1. **"发布成功" ≠ "用户看到的是新版"。** 发布链路的四个环节（tag / Release / registry /
   tarball）全绿，和本机实际加载的代码是两件事。`file:` 依赖尤其容易骗人——它长得像
   "总是最新"，实际是一份快照。
2. **验证的目标要写清楚。** `browser-check` 验证的是**组件行为**；真机验证要验证的是
   **宿主导入的是哪份文件**。这两件事没有任何重叠，所以"探针全绿"不能替代后者。
3. **查一件事的时候顺手查它的邻居。** 本来只想看真实 profile 有没有装插件，结果发现装的是
   旧版本——如果只在临时 profile 里验证，这个结论会一直是错的。

### 13.81 真机验证终于做了：面板在 DSH 里跑起来了（2026-11-27）

#### 做法

1. 用无头方式启动**真实 web profile**，避免打开用户的浏览器：
   `dsh web --no-open --port 7875` → 日志给出带 token 的 URL
2. `agent-browser` 打开该 URL，登录态和真实会话都在
3. 点进一个真实会话 → 找到「轨迹视图」页签 → 点开
4. 跑一组只读交互（搜索、选站、页签、minimap、Markdown 导出），然后关掉临时服务器

注意命令形状：`dsh web --no-open …` 而不是 `dsh --profile web web --no-open …`——后者会
把第二个 `web` 当成 app 参数报 `too many arguments`。

#### 看到的东西

```
mounted: true
stations: 58        ticks: 58
kpis: 3 轮次 / 52 步骤 / 50 工具 / 0 错误 / 14 min 工具总耗时 / 24.0M 请求 tokens
boundary: false     ← 没有渲染失败卡
```

**而且确认了这就是 0.11.5 的代码**，不是靠版本号猜，而是靠一个只有新版才有的 DOM 特征：

```
搜索「轨迹」后：
  [data-seek-dim] 元素数        0        ← 0.11.4 写在每张卡上
  [role=listbox][data-searching] "true"  ← 0.11.5 移到了容器
  .dstv_minimap[data-searching]  "true"
  命中 6 条
```

交互也过了：

| 动作 | 结果 |
|---|---|
| 点第 4 站 | `aria-selected` index 3；详情面板显示步骤 2 / 15,535 ms / 272.5 tok/s |
| 切「原始请求」页签 | 面板有内容（1384 字符）|
| 点 minimap 第 11 格 | 选中 index 10；`tabIndex===0` 的刻度恰好 `[10]` |
| Markdown 导出 | 74 KB，正常生成 |

#### 一个被自己的检查脚本误报的"问题"

导出头里有 `> ⚠ 有 1 个请求没有对应步骤`，但当时扫 `.dstv_chip.warn` 是空的——
看起来像"面板说没问题、导出说有问题"。

真相：那条提示在面板里用的是 **`.dstv_warn`**（没有 `chip`），导出头用的文案完全相同。
两边一致，是**我的检查脚本选错了 class**。同一类坑前面踩过：`undefined` 命中其实来自
会话里的工具输出（用户贴的 JS 源码和 CHANGELOG 文本），不是插件造的。

**结论：扫描工具本身也需要被怀疑。** 一个红的结果先要确认它测的是不是它声称的东西。

#### 这条验证了什么、没验证什么

- ✅ 插件模块能在真实 DSH web 宿主里加载、挂载、交互
- ✅ 运行的是 0.11.5（用 DOM 特征确认，不是版本号）
- ✅ 探针覆盖的行为在真机上也成立
- ❌ 没有打开**用户自己正在用的那个浏览器窗口**（用的是临时端口 + 真实 profile）
- ❌ 没有验证「加载更早历史」在真机上的表现（那需要真实翻页，会改动会话窗口状态）

### 13.82 真机翻页验证：59 → 119 → 215 站，读者没跑（2026-11-27）

§13.81 留下的最后一块空白是「加载更早历史」在**真实会话**上的表现。补上了。

#### 做法

临时 `dsh web --no-open --port 7878`（**后台作业**，不是 `timeout &`——见下面的坑），
用真实 profile 打开一个有 86,845 条事件的会话，点「轨迹视图」，然后**用真实点击**按两次
「加载更早历史」。

#### 结果

| | 站点 | 选中项 | 选中项标签 | 首条 |
|---|---|---|---|---|
| 初始 | 59 | 5 | `6 / 59，用户，全都验证完` | `1 / 59` |
| 翻一页 | **119** | 65 | `66 / 119，用户，全都验证完` | `1 / 119，用户，全部优化好了吗` |
| 再翻一页 | **215** | 161 | `162 / 215，用户，全都验证完` | `1 / 215，用户，继续` |

**同一句话的编号 6 → 66 → 162**，每次正好等于新增的站点数（+60、+96）。窗口在长，
读者停在同一条记录上。没有边界错误卡，没有控制台报错。

这正是探针第 19 组断言的规则（prepend 后读者不跳、编号全部重算），现在在真实数据上成立。

#### 两个坑，都不是插件的

1. **`timeout 900 &` 起的服务器会自己消失。** 前两次翻页"没反应"是因为后端已经死了，
   控制台里 `[connection] connection lost, retry #19`。改用工具的后台作业才稳定。
   **"点了没反应"先确认服务还活着**，别急着怀疑 UI。
2. **`element.click()` 到不了 React 的处理器。** 用 `agent-browser eval` 里的
   `btn.click()` 调了三次，按钮始终不变成"⏳ 正在加载更早历史…"。换成真实点击
   （`agent-browser click @eN`）第一次就变了。
   合成事件在宿主页面里未必被接收——**harness 里能用的手法，在宿主里不一定成立**。

#### 顺带确认的行为

翻页完成后头部出现 `⚠ 有 2 个请求没有对应步骤`（`.dstv_warn`，不是 `.dstv_chip.warn`）。
`src/30-helpers.js` 的 `unplacedRequests` 把三种情况算进来，其中第三种写得很清楚：

> 一个压缩请求的标记不在已加载窗口里（还在跑，或者标记被翻页翻出去了）。

这个会话有 340 次 compaction、200 条 request/header，所以"2 条请求定位不到步骤"是
**窗口边界上的真实条件**，不是丢数据；它在页头以显式警告出现，而不是静默吞掉。符合设计。

### 13.83 四路只读审查：修了 9 条，留了 7 条没修（2026-11-27）

§13.82 之后做了一轮"全维度全场景"审查：**两个 Codex worker**（Orca 派发，只读）+
**本项目自己的两个 subagent**（发布一致性、测试有效性、安全隐私、真实数据对抗）。
四个审查员都固定在同一个提交上，都没有改仓库。

边界审查（第三个 Codex worker，中途被上游内容策略打断，重试后交付）另外报了 16 条，
本轮修了其中两条最狠的：第 11 条（坏字段整视图崩溃）和第 12 条（`~~~` 围栏吞章节）。
其余 14 条里，第 1/2/3/5 条（缺失 callId 的结果被别的调用领走、窗口外压缩请求被借用、
合法分数 seq 被读成 null、配对后锚点失效）属于投影层的错配，需要状态机级的改动；
第 8/9/11/14 条（会话切换残留、局部崩溃、诊断计数、导出漏明细）是文案与计数；
第 15 条是 `mdBlocks` 分隔符匹配在长表格上的二次行为。都记在这里，没有一条被悄悄忽略。

结论先说：**0.11.5 有三个用户看得见的 bug**（翻页后时间轴倒序、搜索淡化从没生效、minimap
首站不高亮），**一个性能倒退**（一条工具变慢就重建整窗），**一个导出结构缺陷**（6 处自由
文本未转义）。全部已修，每条都有能变红的断言或同会话对照数字。

#### 修掉的

| # | 问题 | 关键证据 | 守卫 |
|---|---|---|---|
| 1 | 翻页窗口从工具结果开头时，时间轴倒序 68→65→66→67 | 5 节点最小复现；真实会话 24 站后倒退 1h52m | `ORDER1`（变异：还原兜底 → 红） |
| 2 | 搜索淡化规则选了不存在的 `.dstv_listbox` | 搜索时卡片 `opacity:1`、刻度 `0.25` | 计算样式断言（不匹配 <1、匹配 =1） |
| 3 | minimap 首站 `data-active` 命中旧缓存 | 总览点第 1 刻：卡选中、`[data-active]` 为 `[]` | 高亮集合断言（变异 → 红） |
| 4 | 搜索框吞尾随空格 | 逐键 `alpha` → `alpha` → `alphabeta` | 输入值断言（变异 → 红） |
| 5 | 详情只渲染一层子调用 | depth-2 名字在面板里没有、导出里却有 | 第 24 组 |
| 6 | 导出 6 处自由文本未转义 | 压缩摘要伪造出 `### 伪造标题` | `EXPORT2`（变异 → 红） |
| 7 | 跨会话写视图状态 | —— | **无**（见下） |
| 8 | 锚点框不随会话清空 | —— | **无**（不持久、只影响观感） |
| 9 | 一条工具变慢重建整窗 | 600 站：2072–2214 ms → 27–123 ms | **无计时断言**（见下） |
| 10 | 签名真实碰撞：两个差 24h 的时间戳同签名 | 卡停 06:13:20、刻度已 23:16:07 | 第 25 组（变异 → 红） |
| 11 | 一个 `{toString:null}` 字段让整个面板变错误卡 | 站点 0、`Cannot convert object to primitive value` | `HOSTILE1`（变异 → 红） |
| 12 | 导出只转义 ``` 围栏，`~~~` 会吞掉后面所有站点 | Pandoc 把下个站点吞进代码块 | `HOSTILE2`（变异 → 红） |
| 13 | 表分隔符正则二次行为：20,000 横杠 32.8 s | 2K 96ms → 8K 2.1s → 20K 32.8s | `LINEAR1`（变异 → 红） |
| 14 | 缺 `callId` 的结果被另一轮调用领走 | CALL_A 显示 ONLY-RESULT-B，CALL_B 空 | `PAIR1`（变异 → 红） |
| 15 | 合法分数 `seq` 被抹成 `null`，整轮翻到最前 | 顺序变前缀/用户20/错误22/用户10/步骤1 | `SEQ1`（变异 → 红） |
| 16 | 窗口外压缩请求被窗口内标记借用 | 标记 20 显示标记 10 的输出，`unplacedRequests=0` | `COMPACT1`（变异 → 红） |
| 17 | 补齐调用头后，结果锚点报"未加载" | 输出在屏幕上，`tvp1:e19` 却失败 | `ANCHOR1`（变异 → 红） |
| 18 | 搜索计数按下标记录，翻页后与选中脱节 | `2/3` 却选中第 3 个命中 | 探针 23d（变异 → 红） |
| 19 | 改名后残留 `setMatchPtr(0)`，切会话时才炸 | effect 抛 ReferenceError 被边界吞掉 | `Z3`（变异 → 红） |
| 20 | 重挂载后第一次翻页把选中从站点变成下标 | `6 / 10 T6` → `6 / 13 T3` | 探针 23e（变异 → 红） |
| 21 | 宿主先给位置后给数据时，重挂载仍丢选中 | 首帧无站点 → `selectedIdRef` 写成 null，T6 → T3 | 探针 23g（变异 → 红） |
| 22 | 1 MB 消息整条塞进卡片 DOM（含 tooltip） | 单条渲染 1,575 ms、DOM 1,000,007 字符 | 探针 23i（变异 → 红） |
| 23 | 同一 tick 连按 `→` 被闭包合并成一次 | 按 20 次只前进 1 站 | 探针 23j（变异 → 红） |
| 24 | 锚点“向前翻页直到命中”无端到端覆盖 | 夹具 `loadOlder` 秒回且不加载，只能测两端点 | 探针 23k（变异 → 红） |
| 25 | 压缩重放被标成“调用不在窗口内” | 真实会话 13 组重复 result，全部误标 | `REPLAY1` + 探针 23l（变异 → 红） |
| 26 | 窗口外系统提示显示成“0 字” | 契约说该场景 `prompt.system` 为空，真文本在 `systemPrompts` | `SYSOUT1` + 探针 23m（变异 → 红） |
| 27 | 生成中的步骤排到本轮第一步之前 | partial 时间戳用轮次最早 seq + 0.5 | `PARTIALORDER1`（变异 → 红） |
| 28 | 导出表头少了「工具总耗时」 | 屏幕五项、导出四项 | `EXPORTKPI1` + 探针 23n（变异 → 红） |
| 29 | 探针涨到 37 秒，变异验证变成「无法解析」 | `eval` 30 秒上限，超时不是失败 | 拆出 `probe-detail3.js`；`healthySnap` 移进 IIFE |
| 30 | 凭证只覆盖 `src/`，弱化断言不被发现 | 删掉一百条断言仍绿 | 摘要覆盖 15 个文件（`probe-digest.mjs`） |
| 31 | 搜索计数/回放推进没有守卫 | 验证过但没写断言 | 探针 23o / 23p（均做过变异验证） |
| 32 | 详情面板打开 1 MB 消息 488 ms | 全文当 markdown 一次灌进 DOM | 折叠到 50k + 「显示全文」，探针 23q（变异 → 红） |
| 33 | 折叠按钮的 `aria-expanded` 永远为 false | 按钮点完即消失，状态无从翻转 | 改成真 toggle + `aria-controls`，探针 23q（变异 → 红） |
| 34 | 文档里写死探针数字，两天就过期 | 「48 组 / 314 条」写进 DESIGN 与脚本注释 | 删除 + `readme-numbers` 核对文件数（变异 → 红） |
| 35 | 探针组留脏，报错指向受害者 | 每段共享一个 store，无结束态检查 | 四段各自检查 `__h.seed()`（变异 → 两条同时红） |
| — | `eventLocations` 未消费 / 搜索是否慢（长期挂账） | 一直没有结论 | 实测结案，见 §13.69.8（都不是问题） |

### 13.82.9 夹具与官方契约的一处偏差：`callSchemas` 是 Map，不是对象

对着 DSH 的 `trajectory-contract.d.ts` 核对了一遍 `TrajectorySnapshot`：

```ts
readonly callSchemas: ReadonlyMap<string, ConversationPromptSnapshot['tools'][number]>;
readonly eventNodes: readonly ConversationNode[];
readonly requests: readonly RequestView[];
readonly runningCalls: readonly RunningToolCall[];
```

插件读它的方式是对的（`snap?.callSchemas instanceof Map ? … : new Map()`），但**夹具一直传
`callSchemas: {}`**——普通对象，被插件正确地当成"没有 schema"。后果不是崩溃，而是：
浏览器侧关于 schema 的那条路径**一年来没有任何数据**，测了也等于没测。

顺带确认：`cell.schema`（每格挂上工具定义）在数据层有断言（smoke），但**渲染、详情、导出都不读它**，
所以它对读者目前没有可见效果。保留是因为那个字段是给"工具定义变化"这类排查留的入口，
但不要以为它现在是活的。夹具改成真 Map，至少让这条路径有数据可跑。

### 13.83.0 一个"看起来在保护你"的守卫可能压根不可达

`onKeyDown` 里有一行 `if (tag === "input" || tag === "textarea" ...) return;`，注释写着"别抢输入框的键"。
实测：**删掉它，行为完全不变**。因为面板里的每个输入框（搜索框、锚点框）都有自己的
`onKeyDown`，而且对所有键都调 `stopPropagation`，事件根本到不了面板根。

这条守卫本身没错（下一个加进来的输入框会需要它），错的是**把它当成覆盖**：
我照着它写了一版探针断言，变异之后仍然全绿——那不叫验证，那叫复述现状。
现在的处理是：守卫保留，注释里明写"当前不可达、探针无法用删除来验证"；
README 的措辞从"面板不拦截"改成"面板不处理，交给浏览器"，因为真正拦住它的是输入框自己。

教训：**变异测试不仅验证被测代码，也验证你对"谁在起作用"的判断**。一条删不掉也能绿的断言，
往往说明你盯错了机制。

### 13.83.1 重挂载后第一次翻页：从"复现不出来"到钉住

审查报告里有一条「重挂载后第一次翻页把选中从站点变成下标」：`prevRevealedRef` 用恢复出来的
数字初始化，于是第一次 effect 认为"没变化"，`selectedIdRef` 从未写入。

第一版处理是**记下来、不改代码**，理由是探针里复现不出来：`window.__remount()` 之后
"什么都没选中"（存储里确实是 `{"revealed":6}` 且在重挂载前读得到）。当时的结论是
"夹具不支持带初始视图状态挂载"。

那个结论是**错的**，只是差一步：`__remount()` 不带参数时会退回夹具的**默认 sessionKey**，
面板于是去读另一个键。把同一个 sessionKey 传回去，选中就正常恢复了：

```js
const sessionKey = viewKeys()[0].slice("dstv:view:1:".length);
window.__remount({ sessionKey });
```

于是这条终于可以钉住：选中 `6 / 10 用户 T6` → 用同一个 sessionKey 重挂载 → 前面插 3 条 →
必须仍然是 T6（此时是 `9 / 13`）。修法是 `prevRevealedRef` 用**哨兵初值**（`void 0`）而不是
恢复出来的数字。变异：换回 `useRef(revealed)` → 红（"moved the selection from \"T6\" to
\"T3\" (index kept, station lost)"），与报告里的症状一致。

教训：**"复现不出来"要先怀疑自己的复现手法，再怀疑报告**。这里差的不是夹具能力，
而是我少传了一个参数，却差点把它写成"夹具不支持"。一个不敢写断言的问题，往往
只是还没找到正确的入口。

#### 性能那条的完整对照

同一会话、同一快照、只改一条**非最大值**工具的耗时（分母不变）：

```
旧签名 mix(maxToolMs); mix(toolMs)   2072  2062  2169  2214  ms
新签名 mix(max(1, maxToolMs||toolMs)) 123    51    65    27  ms
```

卡片实际只用"有效分母"，却哈希了"全部工具耗时之和"——任何一条工具变化都让整窗失效。
**为什么没加断言**：计时阈值在 CI 上不可靠；我试过用 DOM 节点身份判断（`first[i] === second[i]`），
结果新旧两版都是全 `true`——React 会复用同一个 DOM 节点，**这个测法根本不测量重建次数**。
查了一个自己写的假检查，和 §13.79 那次的教训是同一条。

#### 没修的（都复现了，都记录在案）

来自无障碍审查，按"会不会影响你"排序：

1. **跟随已开启时，流式新站仍可能停在视口外。** `aria-pressed=true`、站数 13→14、选中索引不变、
   `scrollLeft` 不动，右边缘超出 268 px。
2. **搜索翻页后命中序号与选中记录错位。** prepend 一条更早的命中后计数从 2/2 变 2/3，
   下一次 Enter 还停在原记录，只把计数改成 3/3。
3. **重挂载后首次 prepend 丢选中记录。** 手动选中的面板能按 ID 迁移，重挂载过的不能——
   `prevRevealedRef` 用恢复出来的数字初始化，首次 effect 因数字相同直接退出。
4. **`End` 在站卡上是"选末站"，在面板根上是"回总览"。** README 没写这个区别。
5. **面板根获得焦点时没有焦点环**（`:focus-visible=true` 但 `outline-style:none`）；
   `.dstv_panelToggle` 的无障碍名称是 `⤢`。
6. **inspect 联动传原始 callId 定位不到**（`viewRequest.focus: "c1"` 提示"锚点格式无法识别"）。
7. **消息列表在步骤详情页就重建了**（`useMemo` 依赖请求序号，选择变化即预重建）。

这七条都不是"不知道"，而是"这一轮没改"：前三条改的是状态机（跟随/翻页/重挂载三者互相牵连，
必须一起想清楚），后四条是文案与样式。记在这里比悄悄留着强。

#### 审查方法本身学到的

- **同一个 bug 会被不同审查员独立发现**（搜索淡化被 Codex 和我同时抓到）——这提高可信度，
  但不等于覆盖完整：两条 Codex 报告都提到"真实 DSH 里未实测"。
- **自己的检查也会骗自己**：DOM 身份法测不出重建（见上）；`probe.js` 里那条"可访问名称"
  对所有 `<input>` 永久豁免，永远不会失败（测试审查员发现，本轮未改）。
- **一条探针在 Codex 的浏览器里红过一次**（`expanding did not make the panel taller`），
  在我这里是绿的。环境差异，记下来但没当回归。

### 13.84 真实会话数据实测：没找到 bug，但量化了边界（2026-12-01）

前面所有测试都用合成夹具。这一节补上"真实数据"这一维：把 `~/.dsh/sessions/` 里一个真实
会话（`session.v4.jsonl.zstd`，压缩后 70 MB、解压 **152 806 行事件、46 MB 文本**）转成
`TrajectorySnapshot` 再喂给 `deriveTraceTree`。

#### 结论先说：没有发现新 bug

八项检查全部通过，结果如下（后面是"为什么这值得记"）。

| 检查 | 结果 |
|---|---|
| fold 崩溃 | 无，16 656 站点正常产出 |
| 规模曲线 | **线性**，增量稳定 55–88 µs/节点（见下） |
| content block 类型 | 真实 6 种（tool-call / text / reasoning / tool-add / tool-remove / image）全部有分支 |
| 13462 个 tool cell | 结果与参数 **100% 齐全** |
| 814 次真实 `llm/retry` | 生成 815 个 retry 站点 |
| 53 次真实 turn 错误 | 生成 54 个错误站点 |
| 45 个真实孤立工具结果 | 全部有内容（占 0.28%，compaction 边界导致） |
| 197 KB 单条 reasoning | 卡片限 20 KB，挂载 49 ms / 打开详情 318 ms |

#### 规模曲线是线性的，这条结论比数字本身重要

```
 10% | 节点   3011 | fold  115 ms | 38.3 us/节点
 25% | 节点   7529 | fold  513 ms | 68.1 us/节点
 50% | 节点  15059 | fold  923 ms | 61.3 us/节点
100% | 节点  30118 | fold 2156 ms | 71.6 us/节点
```

增量在 55–88 µs/节点之间**不随规模增长**，所以没有 O(n²)。CPU profile 的自身热点是
`turnNodes` 的 `pieceList.sort`（O(n log n)，预期内）与主循环 `for (const n of nodes)`；
`takeResult` / `snapshotContract` / `stepOf` 各占 2–5%。

真实会话 16 656 站点要 2.1 s。这不是缺陷：宿主按窗口加载，一次给视图的是几百站。

#### 一个过程中的教训：转换器错了四次，每次都像插件的 bug

把真实事件映射成契约形状是我手写的，我错了四次，**每一次第一眼都像插件的问题**：

1. `tool-result.callId` 我读 `data.toolCallId`，真实在 `data.message.toolCallId`
   → 13504 个"孤立工具结果"（46% 的站点），看起来像插件配对逻辑崩了
2. `tool-result` 的内容我读 `data.content`，真实在 `data.message.content`
   → 结果文本全空，看起来像插件丢了工具输出
3. `request/header` 我给它 `turn/step`，真实事件**不带这两个字段**（宿主从 assistant
   消息合成）→ 302 个 `unplacedRequests`，看起来像匹配键设计有问题
4. 我查 `steps[].subCalls` 判断工具配对，而顶层工具调用在 `steps[].cells`
   （`subCalls` 只放 PTC 嵌套分派）→ 13394 个 step 显示"0 个工具"，看起来像塌了

四条全部是转换器的错。**真实数据测试的危险就在这里**：形状猜错会产生完全合理的假
报警，而且规模大、数字吓人，很容易被当成严重缺陷报出去。

#### 值得记下的真实形状（契约文档里不直观的部分）

- `assistant/message` 的 tool-call block 用 `{type, id, name, arguments}`（字符串 JSON），
  契约里的 node 是 `{kind, callId, argsRaw}`——字段名全变
- `turn/end` 的失败在 `data.reason.kind`（`completed` / `error` / `interrupted` /
  `max-tokens`），消息在 `data.reason.error.message`，**顶层没有 `error` 字段**
- 真实会话的 40 种事件类型里，只有 11 种会成为轨迹 node；`hook/invoked`（27 185 次）、
  `job/registered`（11 694 次）这类不进轨迹，不是漏掉

### 13.85 四条"体验优化"逐条量化：只做了一条（2026-12-01）

真实会话实测（见 §13.84）后列出四条候选，逐条量完只剩一条值得动。

#### 做了：孤立工具结果说清"为什么"

卡片上的徽章只说了**是什么**（"调用不在窗口内"），没说**为什么**。真实会话里 45 个孤儿
全部落在 compaction 边界，不知道 compaction 的读者会去插件里找 bug。详情面板现在补一句
原因，并对"压缩重放"与"调用真的在窗口外"给出**不同**的解释（这是两件事）。断言 23y。

#### 没做，附量化理由

| 候选 | 量化 | 结论 |
|---|---|---|
| fold 首次打开卡顿 | 16 695 站点 996 ms，增量稳定 55–88 µs/节点（**线性**） | 无超线性；宿主按窗口加载，真实窗口几百站 |
| 导出 29 MB 粘不进编辑器 | 工具参数 7.4 MB + 工具结果 7.1 MB + 推理 5.9 MB + 正文 5.9 MB | 见下，做了又回退 |
| 大会话搜索 | 首次 645 ms（建 28 MB `hay`，`toLowerCase` 占约 380 ms），二次 50 ms | 只在超大会话出现；缩短 `hay` 会漏长文本深处的匹配，改变语义 |

#### 导出体积说明：做了，量完回退

给导出加一行"体积构成"（读起来像"为什么这么大"的直接答案）。第一版单独遍历一遍所有字段，
导出 1367 → 1981 ms。改成并入已有时遍历后仍是 447 → 767 ms（`String(x ?? "")` 在每个字段
上建 rope，且闭包定义在站点循环里被分配 13 394 次）。**为一个辅助说明付 320 ms 不值得**，
整体回退。

教训重复了 §13.84 那条：**"能优化"不等于"值得优化"**，而量化的成本必须算在同一个功能里，
不能只在性能项上算。

### 13.86 用覆盖率找测试盲区：补测 `cardText`（2026-12-01）

前面几轮都在"找代码里的错"，这一轮换了个问法：**哪些代码根本没被任何测试执行过？**
用 V8 coverage 跑 `smoke.test.cjs`，看 helpers 区域（`traceview-helpers.js` 是 vm 中执行的
文件名）里每个函数的命中数。

结果：**98 个函数里 94 个跑过（96%）**，没跑过的 4 个是 `cardText`、`cardTitle`、
`prettyJson`、`nid`。前三个值得测，最后一个是 fold 内部的空 id 生成器（由间接行为覆盖）。

#### `cardText` 是那 4 个里最该补的

它是**唯一**把 197 KB 的 reasoning 挡在 DOM 外面的东西——那是真实会话里最大的单条消息
（见 §13.84）。原来只有 AUDIT1 用源码正则验证了"命令卡片调用了 `cardText`"，也就是只证明
**调用存在**，完全没证明**截断真的发生**。如果哪天有人把 `CARD_TEXT_MAX` 改成
`Infinity`，368 条断言一条都不会红，而大会话会卡死在渲染上。

新增 CLAMP1：

- 20000 字符恰好不截；20001 截断且带省略号，前缀正确
- `null` / 数字归一（`cardText(1234) === "1234"`）
- `cardTitle` 的 300 上限（比卡片小得多，tooltip 太长不可读）
- `prettyJson` 缩进正确，且对循环引用与 BigInt **永不抛**

变异验证两条：去掉截断 → 红；去掉省略号 → 红。

#### 一次自我纠正

我第一版断言要求 `prettyJson` 对循环引用输出 `[Circular]`——**测出来是错的**。
`prettyJson` 故意没有循环保护（那是 `safeJsonPreview` 的职责），它只用来展示工具 schema
的 `parameters`。按真实契约改了断言。这和 §13.84 里"转换器错了四次"是同一类错误：
**先把自己的假设当成规约写出来，再让测试替它背书**。

#### 现在是一条可复现的命令

调查完就该把调查方法固化，否则下一个人还要重写一次。`npm run coverage`
（`scripts/coverage-check.mjs`）做这件事：设 `NODE_V8_COVERAGE` 跑一次 smoke，然后读
dump 里 `traceview-helpers.js` 的每个函数的命中数。当前输出：

```
coverage-check: 97/98 helper functions executed (99%)
  - nid
```

`nid` 是 fold 内部的空 id 生成器，由间接行为覆盖，不单独测。

**故意不进 `npm run check`**：那是要满足的数字，这是要问的问题。进了闸门就会有人为了让
它变绿而去写无意义的调用。

#### 还剩下的空白

视图层（`40-view.js`）**没有行覆盖率数据**：浏览器探针验的是 57 组具体行为，不是"每行
都跑过"。要补这个需要 CDP 级别的 coverage 采集，`agent-browser` 做不到。这是**测量出来
的不知道**——除它之外，helpers 层已无已知盲区。

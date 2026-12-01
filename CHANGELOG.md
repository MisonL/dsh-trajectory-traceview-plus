# Changelog

## 0.11.30 — 覆盖率调查固化为命令（2026-12-01）

- **把「找测试盲区」固化成可复现的命令：`npm run coverage`。**
  上一轮用 V8 coverage dump 发现 `cardText` 从未被任何断言执行过（DESIGN §13.86），当时
  靠的是手写临时脚本。现在 `scripts/coverage-check.mjs` 直接给出答案：

  ```
  coverage-check: 97/98 helper functions executed (99%)
  ```

  目前只剩 `nid`（fold 内部的空 id 生成器，由间接行为覆盖）。

  **故意不进 `npm run check`**：那是一个要满足的数字，这是一个要问的问题；进了闸门就会
  有人为了让数字变绿去写无意义的调用。

  它的边界也写进了 README：只有 vm 抽出的 helpers 段落能测行覆盖，视图层的未覆盖代码
  在这里**不会**出现——那部分仍靠浏览器探针的行为断言兜底。

## 0.11.29 — 覆盖率补测（2026-12-01）

- **用覆盖率找从未被测试执行过的函数，补上 `cardText` / `cardTitle` / `prettyJson`。**
  helpers 区域 98 个函数里 94 个被跑过（96%），没跑过的 4 个中 3 个是真正该测的。

  `cardText` 尤其值得测：它是**唯一**把 197 KB 的 reasoning 挡在 DOM 外面的东西（真实会话
  里最大的单条），而 AUDIT1 只验证了"调用存在"，没验证"它真的截断"。现在断言边界
  （20000 恰好不截、20001 截断且带省略号、前缀正确、`null`/数字归一）、`cardTitle` 的
  300 上限、以及 `prettyJson` 的真实契约（缩进正确，且对循环引用与 BigInt **永不抛**）。

  两条变异都让断言变红：去掉截断、去掉省略号。

- 顺带确认：`prettyJson` **故意**没有循环保护（那是 `safeJsonPreview` 的职责），它只用于
  展示工具 schema 参数。我第一版断言把它当成应该标注 `[Circular]`，测出来是错的——按
  真实契约改。

## 0.11.28 — 孤立工具结果说清原因（2026-12-01）

- **孤立工具结果现在会说明"为什么"。** 卡片徽章只说"调用不在窗口内"——说了**是什么**，
  没说**原因**。真实会话里 45 个孤儿全部落在 compaction 边界，不知道 compaction 的读者
  会去插件里找 bug。详情面板补一句原因，并对"压缩重放"与"调用真的在窗口外"给出**不同**
  的解释（这是两件事）。

- **另外三条候选量化后没做**（详见 DESIGN §13.85）：
  fold 首次打开（16 695 站点 996 ms，**线性**，无超线性可修）、大会话搜索（首次 645 ms
  来自 `toLowerCase`，缩短 `hay` 会漏长文本深处的匹配、改变语义）、导出 29 MB 的体积说明
  （做了，第一版使导出 1367→1981 ms，优化后仍是 447→767 ms，**为一个辅助说明付 320 ms
  不值得**，整体回退）。

  这条教训和 §13.84 是同一个：**"能优化"不等于"值得优化"**，而量化的成本要算在同一个
  功能里——不能只在性能项上算。

## 0.11.27 — 真实会话数据实测（2026-12-01）

- **补上"真实会话数据"这一维：把 `~/.dsh/sessions/` 里一个真实会话（解压后 152 806 行
  事件、46 MB 文本）转成 snapshot 喂给 fold。结果：没找到新 bug。**
  八项检查全部通过（详见 DESIGN §13.84）：16 656 站点正常产出、13 462 个 tool cell 的
  结果与参数 100% 齐全、814 次真实重试与 53 次真实 turn 错误都正确成站、45 个真实孤立
  工具结果有内容、197 KB 单条 reasoning 的卡片限在 20 KB。

  规模曲线是**线性**的（增量稳定 55–88 µs/节点，不随规模增长），CPU profile 的自身热点
  只有 `pieceList.sort` 与主循环，均为预期。

  这一节最该记住的不是"没 bug"，而是：**把真实事件映射成契约形状时我错了四次，每一次
  第一眼都像插件的 bug**（callId 路径、结果内容路径、request/header 不带 turn/step、
  顶层工具调用在 `cells` 而非 `subCalls`）。规模大、数字吓人，假警报极易被当成严重缺陷。

## 0.11.26 — 字符串 turn 与压缩输出标注（2026-12-01）

本轮跑了两路独立审查（纯函数等价性、React 生命周期），共 10 条候选。**逐条实测后 7 条不成立、2 条为真**。

- **流式中的工具调用，`turn` 是数字字符串时被挂到 turn 0。**
  `seqOf` 只接受数字与 BigInt（seq 可以是小数，turn 不行），所以 `turn: "7"` 落到
  `?? 0`，在属主是 turn 7 的情况下生成了 `sx0-1`；等 assistant 节点带着 turn 7 到达时，
  claim 键不同，**同一个调用又出现一次**。注释原本写的是"已用 seqOf 归一"——它根本没
  接受字符串。新增 `turnNo`（接受整数形式的数字字符串），三值都验证过：
  `7` / `"7"` → turn 7，`"abc"` / `null` → 兜底 0（不消失）。断言 TURNSTR1。

- **压缩没有记录输出正文时，摘要被当成「压缩输出」显示。**
  `blocksText(rawOutput) || blocksText(summary)` 把三种状态压成一个：真实空输出、
  有摘要、什么都没记。渲染标题是「压缩输出」，于是**同一段文字出现两次**，其中一次的
  标签声称是模型产出的。现在保留回退（那是手上最好的证据），但带上
  `outputFromSummary`，文件名与屏幕都会标注「本次压缩没有记录输出正文，以下是摘要」。
  断言 COMPOUT1。

- **验证后判定不成立的 7 条**（记录在此，免得以后重新调查）：
  - 「前置插入历史时选中项漂移」——`stationsSignature` 自愈 effect 正常，实测索引 4 → 6，
    指向的仍是同一张卡。
  - 「`prompt.system === ""` 时不该借用 systemPrompts」——契约原文是"empty when the
    surface has no system prompt **or** the node lies outside the window"，空串本身
    有歧义，借用是唯一合理做法。
  - 「`promptChange` 无 `previous` 时被当成初次」——契约明确 `previous` 是
    "absent for the initial header"。
  - 「compaction 时间窗拒绝导致信息丢失」——`replacementSeq` 是权威声明，精确匹配优先于
    时间推测，两种结局是设计意图。
  - 「`stationHay` 缓存跨 fold 失效」——station 每次 fold 都是新对象，`hay` 不存活。
  - 「播放头闪跳」「活跃会话反复回翻历史」——影响轻微，未构造出稳定复现，暂不计入。

## 0.11.25 — 死字段清理与快捷键核对（2026-12-01）

- **删掉一处永远不命中的死字段：`n.provenance?.model`。**
  `AssistantMessageNode` 在契约里只有 `requestConfig` 和 `providerMetadata` 两个来源，
  `provenance` 在任何契约版本里都不存在（代码注释已承认是"猜测"）。它挂在 `??` 链的
  最后一环，只可能返回 `undefined`，却让表达式看起来"处理了第三种情况"。两个真实来源
  已逐项验证仍工作（`requestConfig` → `cfg-model`，`providerMetadata` → `pm-model`，
  两者都没有 → `null`）。

- **逐项核对了 README §7 的全部快捷键。** 文档说 `End` 的三种含义"都有探针断言"，
  这次一并实测确认，并顺手覆盖了其余键：

  | 键 | 实测 |
  |---|---|
  | `←` / `→` | 0 → 1 → 0 ✓ |
  | `Home` / `End`（面板根） | 选中 2 → `End` 清空 → `Home` 回到 0 ✓ |
  | `End`（站点卡） | 选中不变，焦点移到第 15 个 ✓ |
  | `End`（输入框） | 面板不处理 ✓ |
  | `PageDown` / `PageUp` | 跳到轮次起点 3，再回 0 ✓ |
  | `/` 与 `f` | 都聚焦搜索框 ✓ |
  | `r` | 详情 → 原始请求 ✓ |
  | `↑` / `↓` / `Enter` / `Shift+Enter` | 命中 1 → 2 → 1 → 2 → 1 ✓ |
  | `Esc` | 清空搜索 ✓ |

  过程中我一度以为 `r` 失效，实际是我的判据错了：标签用 `data-on` / `aria-pressed`
  表示选中，不是 `aria-selected`。**先怀疑测试，再怀疑代码**——这条又一次成立。

## 0.11.24 — 缺失 prompt 时的系统提示，与探针拆分（2026-11-30）

- **请求没有 `prompt` 时，恢复出来的系统提示被丢掉。**
  `RequestView.prompt` 在契约里是**可选**的（`prompt?: ConversationPromptSnapshot`），
  而它缺失的场合恰好就是 `systemPrompts` 回退存在的理由：请求头落在已加载窗口之外。
  折叠层从快照里把提示恢复出来了，渲染层却用 `req.prompt !== null` 把关——把
  `undefined` 当成"有"，整段「系统提示」于是**完全不显示**，读者被告知模型没看到任何
  系统提示。

  实测同一份夹具：给了 `prompt`（`system: ""`）时显示正确，**不给** `prompt` 时整段消失。
  现在只要「有 prompt 或恢复到了文本」就渲染。断言 23x（变异 → 两条红）。

- **探针文件贴到 30 s 上限，超时表现为"结果不可解析"。**
  `probe-detail3.js` 实测 **29.8 s**（`agent-browser eval` 硬性 30 s 上限）。它不是稳定
  失败，而是**时好时坏**——我这轮就先红了一次才发现。这种失败最难查，因为它长得像探针
  本身坏了，而不是像断言失败。

  按 23q 拆成两个文件后：`probe-detail3.js` 16.0 s / `probe-detail5.js` 14.5 s，两份都有
  约 14 s 余量。

- **README 数字守卫的组数只会少算。**
  `observedGroups` 是一个**按名字**的全局 Set，而"观测组"是文件里的一个带标签的块——
  两个文件重用同一个名字（`replay` 在 `probe.js` 与 `probe-detail3.js`，`storage` 在
  `probe-detail.js` 出现四次）就被算成一次。它报 56，实际有 57 个块，而且**拆分文件不会
  让它变化**，所以它无法发现自己的漂移。改为按「文件 + 名字」计数后是 57。

  同一个脚本里的 `PROBE_FILES` 还是手写清单，已经漏掉了 `probe-detail4.js` 与
  `probe-detail5.js`，导致文档里的数字描述的是"并不存在的探针集合"。改为从
  `probeInputs()` 派生。

- 顺带量化并关闭两条"性能"议题：minimap 每次渲染重算签名在 **1200 站时 2.9 ms**
  （200 站 0.6 ms），不值得改。

## 0.11.23 — 破损的系统提示不再被借用（2026-11-30）

- **`systemPrompts` 里位置坏掉的提示，会被当成"每个请求的系统提示"。**
  `SystemPromptNode.seq` 在契约里是必填的 `number`，但折叠层只用
  `(Number(a.seq) || 0)` 排序——一个 `seq` 解析不出来的破损行被排到 **0**，
  于是它对窗口里**每一个**请求都成立，`systemFrom` 把这段错的文本当成
  "模型实际看到的系统提示"报上去。读取端直接显示 `savedPrompt.text`，所以
  用户看到的是**别人的（破损的）提示词**，且没有任何提示。

  这和 `takeResult` 已经做过的选择是同一件事：拿不到就不显示，而不是借别人的。
  现在 `seq` 不可定位的行在入口就被丢掉（正常行不受影响）。
  断言 SYSPROMPT1（变异 → `a good prompt was lost next to a damaged row`）。

  **订正一处我先前的说法**：我此前说"`requests` 附着路径完全没有测试覆盖"——
  那是错的。浏览器侧 `probe-detail3.js` 早就提供 `systemPrompts` 并断言窗口外
  系统提示的显示、标注与字数。真正没有覆盖的是 **node/smoke 侧**：没有任何夹具
  提供过 `systemPrompts`，`systemFrom` 的时序边界、优先级（请求自带的提示优先、
  空串回落）、`update` 标记、以及畸形输入全都没有断言。这部分补上了。

  过程中我还写了一个新探针文件来测浏览器侧，跑起来才发现它和既有断言完全重复，
  已删除——重复的探针只增加耗时（`agent-browser eval` 30 s 上限），不增加保障。

## 0.11.22 — 重试站点的中文（2026-11-30）

- **重试站点把契约里的枚举原样打在中文界面上。**
  `retryState` 的取值是 `'scheduled' | 'started' | 'cancelled'`，另外两个 chip 是硬编码
  英文 `retry #3/5` 和 `code: rate_limit`。中文面板里，整张卡片**只有站点名是中文**：

  | | 修前 | 修后 |
  |---|---|---|
  | 计数器 | `retry #3/5` | `第 3 次重试/5` |
  | 错误码 | `code: rate_limit` | `错误码：rate_limit` |
  | 状态 | `scheduled` | `已安排` |

  单步复盘包里这一行还跟整轨迹导出不一致（少了 `#`、provider 和 code 的位置也不同），
  一起统一了。断言 23v（变异 → 红）。

  顺带修了我自己引入的问题：第一版用 `t(\`retry.state.${state}\`)` 拼 key，撞上了
  i18n 死键检查（它只能匹配能对上表的模板 key），改成显式 switch —— 也顺便把
  "未来新增的枚举怎么显示"写清楚了：原样返回，不吞掉。

## 0.11.21 — 命令名里的斜杠不再重复（2026-11-30）

- **命令卡片和导出里的斜杠被加了两遍。**
  `CommandNode.name` 在 run 落在窗口外时是 `null`，此时只有 `commandId` 能代表它，
  而 `commandId` **本身可能已经带斜杠**（`"/deploy"`）。折叠层拼成 `/` + commandId，
  而两个渲染方又各自加了自己的 `/`：

  | 输入 | 修前显示 | 修后 |
  |---|---|---|
  | `commandId: "/mycmd"` | `///mycmd` | `/mycmd` |
  | `commandId: "mycmd"` | `//mycmd` | `/mycmd` |
  | 两个字段都没有 | `//?` | `/?` |

  折叠层现在返回**裸名字**（`canonicalCommandName`），斜杠只由渲染方加一次。
  断言 CMDNAME1（变异 → 红）。

## 0.11.20 — 长正文可以用键盘滚动了（2026-11-30）

- **长回答的详情正文，键盘读不下去。**
  `.dstv_dBody` 是 `overflow-y: auto`，一条长回答实测 1710 px 高、可视区 227 px，
  但方向键没有一个是滚它的：

  | 键 | 实际行为 |
  |---|---|
  | `ArrowDown` | 无反应 |
  | `PageDown` | **跳到另一轮** |
  | `Space` | **开始回放** |

  根级 keydown 只管 ←/→，`PageUp`/`PageDown`/`Space` 被当成轮次跳转与回放开关，
  正文则完全没有滚动的机会。键盘用户读不到任何长答案的第二屏。

  修复：焦点在一个**可滚动且还能往那个方向滚**的 `.dstv_dBody` 里时，把
  `ArrowUp`/`ArrowDown`/`PageUp`/`PageDown`/`Space` 交还给浏览器；滚到底之后这些键
  重新回落为原有的轮次导航/回放。断言 23u（变异 → 两条同时红）。

  第一版写错了：从目标一路向上找到 `.dstv_root`，而**根自己也是滚动容器**，
  于是把 `Space`/`PageDown` 从文档写明的快捷键手里抢走了（probe 里 3 条既有断言变红）。
  现在只认 `.dstv_dBody`。

## 0.11.19 — 跨轮 callId 结果对调（2026-11-30）

- **跨轮复用 `callId` 时，两轮的工具结果会对调——静默显示错误数据。**
  `ToolResultNode` 在契约里**没有 `turn` 字段**
  （`records.d.ts` 只有 seq/time/callId/parentCallId/name/args/call/callTime/content/
  isError/error/meta/subCalls），而 `takeResult` 的同轮保护写的是 `r.turn === turn`，
  对真实节点恒为 `undefined === turn`，**永不成立**。于是两条结果只剩「该 callId 的第一条
  未消费结果」这一条路。

  复现：turn 1 的调用在 seq 10，turn 2 的调用在 seq 20，turn 2 的结果在 seq 25，
  turn 1 的结果在 seq 30 →
  - turn 1 显示 `R-OF-TURN2`
  - turn 2 显示 `R-OF-TURN1`

  两个都错，且没有任何提示。

  **修复走了两步，第一步是错的**：先在结果索引后按 `seq` 反查轮次——不行，因为
  turn 1 的结果可以落在 seq 30，那本来就在 turn 2 的区间里。真正的判据是 `callTime`：
  宿主从**配对的 tool/call** 回填它（只有窗口截断时才为 null），而那个时刻等于发起调用的
  助手消息的 `time`。用 `callTime` 建 `time -> turn` 映射后，两轮各自拿到自己的结果；
  `callTime` 缺失时才回落到 `seq`。

  断言 CALLTURN1（变异 → `turn 1 got ""`）。

## 0.11.18 — 焦点守护（2026-11-30）

- **焦点掉到 `<body>` 后，面板里所有快捷键都静默失效。**
  详情正文按活动站点重新 key（`dBodySafe:<id>:<tab>`），而 tab 那一排在下一个站点没有
  请求时会整排卸载。两种情况下用户刚聚焦的元素都被移除了，浏览器把焦点丢给 `<body>`,
  而 keydown 再也到不了面板根——文档里写的每个快捷键都不再响应。

  实测：聚焦 `.dstv_tab`，按 ← 落到前一个 user 站 → 焦点变成 `body`，
  之后 ← 和 Home **完全无效**。

  修复：keydown 入口记录焦点是否在面板内，layout effect 在提交后检查焦点是否真的掉到
  `body`，是则恢复到当前选中的站卡片。断言 23t（变异 → 红：
  `focus fell to <body> after the tab row unmounted`）。

## 0.11.17 — 恢复的位置不再被 live 站覆盖（2026-11-30）

- **「切走再回来还在原位」在活跃会话里是假的，而且会把你原来的位置抹掉。**
  「首次落点」effect 每次挂载都跑（`initDone` 是每次新建的 ref），而面板会因
  切到对话标签再切回这种日常操作重新挂载。在**正在进行**的会话里它总能找到一个 live
  站，于是 `setRevealed(live + 1)` 覆盖掉刚恢复的位置；而这是一次状态变化，写回 effect
  紧接着把**新值**存进 sessionStorage。

  实测（删掉守卫做对照）：恢复的是第 2 站，remount 后选中跳到第 15 站，
  存储从 `{revealed:2}` 被改写成 `{revealed:15}`。用户原来读到的位置**丢了**。

  修复：有恢复值时不再自动落到 live 站。断言 23s（变异 → 两条同时红）。

## 0.11.16 — 审查的 medium 批次（2026-11-30）

按用户可见性挑出 8 条风险最低、确定性最高的：

1. **command 卡片**是唯一绕过 `cardText` 的分支，详情面板也不折叠——400k 字符的
   `/deploy …` 参数整段进 DOM，`.dstv_argsPrev` 只是视觉裁剪。
2. **详情头的徽章对 user 站点是空的**：`label` 只有 step/error 等才有，而 user 是
   最常见的站点类型——实测是一颗 16×4 px、只有 padding 的空药丸。
3. **整份导出把仍在运行的工具写成 `#### ✓ 🔧 name`**，同一站点的屏幕上是 live 点 +
   「运行中」。文件对未完成的工件给出了成功断言。
4. **子调用截断提示写「只显示前 4 个（共 4 个）」**：`total` 数的是根条目，而预算数的
   是节点（4 根 × 585 = 2340）。`truncated` 还用 `>=` 比较，恰好 2000 个兄弟时会说
   「first 2000 of 2000」。
5. **单步导出对 user 站点没有任何分支**：用户消息正文在 `station.text` 上，`extras`
   里没有它，所以最常见站点的「复制此步」产出空文档。
6. **单步导出标题**把内部枚举写进文件（中文界面出现「· user」）。
7. **`proseSafe` 不处理 HTML 注释**：未闭合的 `<!--` 让导出剩余内容在渲染时全部不可见。
8. **「N 条记录结构异常」打印的是问题代码数**（最多 4 种），3 条坏记录读成「1」。

另修两条无障碍/国际化：`aria-label` 对 retry/command/maxTokens 泄漏内部枚举；
分隔符硬编码全角逗号，英文界面每个站点名里都夹着「，」。

断言 **AUDIT1**（6 条）在 smoke，变异 a/d 均验证过 → 红。

## 0.11.15 — 24 路外部审查（2026-11-29）

### 24 路外部审查（12 个 DSH subagent + 12 个 Orca codex worker）

发现按「真的 / 假的」分开记，因为**审查者也误判**——第一条 high 就是错的。

**已修（每条都有变异验证）：**

- **单步复盘包的正文没走 `proseSafe`**（high）。`buildStepMarkdown` 把重建的消息正文裸写进
  Markdown，而同一个函数里助手正文走的是 `proseSafe`，整轨迹导出也走。一条未闭合的
  ``` 就把文件后半部分全吞进代码块。→ 断言 FENCE2（变异 → 红）。
- **缩进的 `~~~` 围栏没被转义**（high）。`proseSafe` 的波浪线规则只锚定列 0，而 GFM 允许
  1–3 个前导空格——而本文件自己的围栏解析器（`mdBlocks`）一直接受缩进。→ 同一条 FENCE2。
- **详情面板的工具结果完全没折叠**（high）。Markdown 那条路 0.11.10 修过（1 MB：488 ms →
  19 ms），但工具结果——面板里最大的一类正文——仍然一次性灌进 DOM，而且结果区默认
  `open: true`。实测选中该站点后面板 `textContent` = **1,000,047** 字符。新增 `FoldedPre`
  （与 `FoldedMarkdown` 同一套契约，`<pre>` 版本），复制仍拿全文：**1,000,047 → 50,063**。
  → 探针 23r（变异 → 红）。
- **请求页每次渲染把整个请求序列化 3 遍**（high）。`safeJsonPreview(payload, MAX_SAFE_INTEGER, 2)`
  在渲染期无条件执行，`sysJson`/`sysToolsJson` 还是它的子集，而三者只喂给复制按钮。
  `CopyBtn` 新增 `getText`，序列化挪到点击时。

**证伪（记录理由，免得下一个人再查一遍）：**

- **「压缩事件永远不会成为站点」**（reported as high）。审查者说真实宿主只把 compaction 放进
  `snap.requests`、从不产生 `kind:"compaction"` 节点。**不成立**：本机 dsh 0.2.2-rc.5 的
  `dsh-client-ui-trajectory/lib/client.js` 里有 `trajectoryNode(context, request.startSeq,
  {kind:`compaction`, request})`。它给出的两个"证据"（`shadowedItemCount`、`summaryEventSeq`
  出现 0 次）确实为 0，但那是别的实现细节，不构成"不产生节点"的证明。

**已知未修（记在这里，不假装解决了）：**

- **检索态下 hay 缓存被每次 fold 作废**：`station.hay` 挂在 station 对象上，而 fold 每次新建
  station 对象，所以「流式 + 有检索词」时每 120 ms 全窗口重算一遍。修法要引入跨 fold 的
  索引（`Map<stationId, {sig, hay}>` + 窗口裁剪），改动面比这一轮的其余条目大，留待单独做。

## 0.11.14 — 两条疑问结案（2026-11-29）

- **两条一直标着"未验证"的疑问，结案了（结论：都不是问题，有证据）。**
  - `eventLocations` 不消费：`ConversationLocation` 有 `unresolved` 分支，引擎会承认
    "这个事件不属于任何一轮"。插件按 `seq` 把它落进相邻轮次，实测站点顺序是
    `user → step → unknown → user → step`——出现在它发生的时间点，正是读者要的。
    相比之下单独堆一个"未归属"分组反而会把它从时间线里抽走。**不是遗漏。**
  - 搜索性能：浏览器实测 200 站点首次 408 ms / 后续 18–44 ms；1000 站点
    2322 ms / 34–178 ms；61 站点含一条 1.2 MB 消息 59 ms / 31–186 ms。
    慢的是**匹配集合突变时的重绘**，不是匹配算法（`stationHay` 早已把 hay 写回
    station 做缓存）。根治要上虚拟滚动，而典型规模已经流畅。**不改。**
  两条都写进了 `DESIGN §13.69.8`，免得下次有人重新调查一遍。

## 0.11.13 — 留脏即报（2026-11-29）

- **段内共享 store 的留脏，现在当场就能看见。** 四段探针各自在结尾检查 store 是否回到
  种子状态（18 个事件节点 / 3 个请求 / 无 partial），不一致就点名**是哪一段**留脏了。
  起因很具体：我写 23o/23p 时用局部快照收尾，坑掉了后面的英文界面组，而当时的报错
  （`no step station to open the English detail panel on`）**指向的是受害者，不是肇事者**。
  变异（把最后一处恢复改成留空 store）→ 两条错误同时出现：新的
  `this half left 0 event nodes behind` 和老的 `no step station …`，因果关系就摆在一起了。

  先说清楚**没做什么**：我没有把 51 个组都改成自建 fixture。实测四段跑完 store 都回到了
  种子状态，说明当前**没有**系统性污染——为一个不存在的问题重写 51 个组，风险和收益不成比例。
  加的是"留脏即报"，它让未来新增组时的问题立刻定位到段。

## 0.11.12 — 声明审计（2026-11-29）

- **「声明审计」第一轮：挖掉两处会自己腐化的数字，并给其中一处加了守卫。**
  0.11.7 以来新增的文档里，"摘要覆盖 15 个文件"和"48 组 / 314 条断言"都是**写死的当前值**。
  后者当时就过期了（已是 51 组 / 332 条）。数字只该有一个真相源：
  - `DESIGN §13.69.9` 与 `probe-receipt-check.mjs` 注释里的具体数字直接删掉，改成说明
    "数字由 `readme-numbers` 从探针文件数出来"
  - README 的"摘要覆盖 15 个文件"改成由 `readme-numbers` 拿 `probeInputs().length` 核对
    （变异：故意写 16 → 红）
- **顺带第三次踩到 TDZ，而 Z1/Z2 只守 `src/`。** 把 `digestFileCount` 定义在了使用点旁边，
  模块直接抛 `Cannot access 'digestFileCount' before initialization`。之前两次分别在
  `probe-detail2.js`（`tick`）和 `probe-detail3.js`（`tick`）。同类错误在 `scripts/`
  和 `test/` 里没有任何守卫。

## 0.11.11 — 折叠按钮的真 ARIA（2026-11-29）

- **折叠按钮的 ARIA 语义是假的，已改成真正的 toggle。** 上一版那个「显示全文」按钮点完
  就把自己换成全文，却硬编码了 `aria-expanded="false"`：那个状态永远变不成 true，
  而屏幕阅读器用户被告知存在一个可折叠区域，却既收不回也导航不到（没有 `aria-controls`）。
  现在按钮保留、`aria-expanded` 跟随状态翻转、`aria-controls` 指向真实区域，标签在
  「显示全文（N 字符）」与「收起」之间切换。探针 23q 增加三条：`aria-controls` 必须解析
  到元素、展开后 `aria-expanded` 变 true、再点必须收回且 DOM 回落；
  变异（`aria-expanded` 恒 false）→ 红。

## 0.11.10 — 详情面板折叠（2026-11-29）

- **详情面板打开一条 1 MB 消息要 0.5 秒——这次两全了。** 之前 README 把它写成明示取舍
  （"查看时不截断"），实测 488 ms、单条消息的 `textContent` 就有 1,000,042 字符。现在
  面板先渲染前 50,000 字符，并给一个「显示全文（950000 字符）」按钮：打开 **19 ms**，
  展开约 430 ms，而**被截断的只是 DOM，不是数据**——复制和导出始终是全文。
  探针 23q 守住三件事：打开 < 200 ms、按钮如实报出隐藏了多少、展开后全文可回读；
  变异（去掉折叠）→ 红。
- **同一处还挖出一个我自己的 bug**：给 `.dstv_foldBtn` 加样式时把真实换行插进了 CSS
  字符串字面量，模块直接语法错误。而浏览器里的表现是 `Cannot read properties of undefined
  (reading 'apply')`——加载器在模块加载失败后调用 `exports.apply`。**报错信息指向的地方
  和真正出错的地方差了约 6000 行**，最后是用 node 直接加载模块才看到 `SyntaxError`。

## 0.11.9 — 凭证覆盖断言本身（2026-11-29）

- **凭证第一版留了最该堵的洞。** 它只哈希 `src/*.js`，于是**把断言改弱完全不被发现**——
  删掉一百条断言，凭证照样绿。这个洞在写完当天就被踩到：0.11.8 里改探针文件，凭证毫无反应。
  摘要现在抽到 `scripts/probe-digest.mjs`，覆盖 15 个文件（`src/*.js`、夹具、五个
  `probe*.js`、两个驱动脚本），两边 import 同一个函数。
- **两处"验证过但没断言"的行为补上守卫**：搜索计数随流式 partial 增减（23o）、
  回放在中途到达新事件时继续前进（23p）。两者都做过变异验证
  （`matches` 去掉 `stations` 依赖 → 23o 红；回放不推进 → 23p 红）。
  写这两条时我自己先把上下文留脏了——用局部快照收尾，坑掉了后面的英文界面组
  （`no step station to open the English detail panel on`），已改为恢复共享快照。

## 0.11.8 — 探针凭证与解耦（2026-11-28）

**运行时（`src/`、`lib/`）与 0.11.7 逐字节相同**，这一版改的是"怎么证明它没问题"。

- **"探针通过了"不能再是关于一段已经不存在的代码。** 浏览器探针跑不进 CI（需要真 Chrome），
  这一周因此出了两次事故：一次是探针撞 30 秒上限、返回"无法解析"被读成工具故障而不是红断言，
  一次是 `src/` 在探针跑过之后继续改动而无人提示。现在 `browser-check.mjs` 在 PASS 时写
  `test/browser/probe-receipt.json`（源码摘要 + 组数 + 时间），`probe-receipt-check.mjs`
  重算摘要并对比，进了 `npm run check`（第 11 步）和 CI。**它证明探针在这个 src/ 上通过过，
  不证明它现在还会通过，也不证明有人看过结果**——是补一个缺失的信号，不是测试的替代品。
  局限写进 `DESIGN §13.69.9`。
- **探针各段不再靠"上一段留下的状态"启动。** `window.__detailBase` 那种交接不是声明过的契约，
  而是"上一个文件在 store 里留下的任何东西"；某个组改了 store 又忘了还原，后面几段的起点就被
  悄悄挪走。现在 `__h.reset()` / `__h.seed()` 每次重新构造种子快照。
  验证方式是**单独 eval `probe-detail3.js`（前面一段都不跑）仍返回 `failures: []`**——
  解耦前做不到这件事。

流程变化：改过 `src/` 就必须先跑探针，否则 `npm run check` 会红（只改文档/测试/脚本不受影响）。

## 0.11.7 — 0.11.6 之后的检查（2026-11-28）

- **导出的表头少了「工具总耗时」。** 屏幕上的 KPI 条有五项：轮次 / 步骤 / 工具 / 出错步骤 /
  工具总耗时。导出的首行只抄了四项——你看着「900 ms 工具总耗时」，把导出粘进 issue，
  恰好丢的就是这个数。现在首行与屏幕逐项对齐。断言 `EXPORTKPI1` 与探针 23n
  （23n 是把屏幕数字和导出数字真的比一遍，不是查字面）；变异（删掉那一项）→ 两处同时红。
- **探针第三次拆分。** `probe-detail2.js` 已经涨到 37 秒，超过 `agent-browser eval` 的 30 秒上限；
  变异验证时它直接报「无法解析」而不是红断言——那等于没有验证。现在 `probe-detail3.js`
  单独承载 0.11.6 之后新增的 7 组。拆分时还撞到一个真问题：两个探针文件都在**顶层**写
  `const healthySnap = …`，它落在页面全局作用域上，第二个文件一 eval 就
  `Identifier 'healthySnap' has already been declared`。两边都改成 IIFE 内声明。
- **模型正在生成的那一步，被排到了本轮第一步的前面。** 流式 partial 的时间戳是
  `轮次最早 seq + 0.5`，所以当本轮已经有步骤 1、2 时，进行中的步骤 3 排到了步骤 1 **之前**：
  实测顺序 `用户 → 步骤3(运行中) → 步骤1 → 步骤2`。正在跑的那张卡出现在已完成工作左边，
  时间顺序读起来是错的。现在取本轮**最大** seq + 0.5（`用户 → 步骤1 → 步骤2 → 步骤3`）。
  断言 `PARTIALORDER1`（含"第一步的 partial 仍要跟在用户消息后"这一反向用例）；
  变异（退回 `轮次最早 + 0.5`）→ 红。

## 0.11.6 — 全维度审查后的修复（2026-11-28）

四个只读审查（两个 Codex worker + 本项目自己的 subagent）在 0.11.5 上报了可复现的问题。
下面每一条都附了复现方式；每条修复都有能让它变红的断言，或（性能项）有同会话对照的数字。

### Fixed

- **翻页窗口从一条工具结果开头时，时间轴会倒序。** 该结果的 `seq` 小于窗口内**每个**轮次边界，
  `turnForSeq` 的兜底是"最后创建的轮次"，`ensureTurn` 又把这个轮次的 seq 拉到该结果上，
  于是最新轮次排到了最前：68 → 65 → 66 → 67，中间出现约 1 小时 52 分的假空档，导出也把它
  记在错误的轮次下。现在优先用节点自带的 `turn`，其次才是**最早**的轮次。断言 `ORDER1`。
- **搜索淡化规则一直没生效。** 规则写的是 `.dstv_listbox[data-searching=true]`，而带这个属性的
  元素类是 `.dstv_hflow`——选择器匹配不到任何元素。表现：minimap 刻度变淡了，站卡却全是满不透明。
  现在改用真实类名，并按**计算样式**断言（不匹配卡 `opacity < 1`、匹配卡 `= 1`）。
- **minimap 首站的 `data-active` 会读到缓存里的旧值。** `data-active` 和 roving `tabIndex` 是两个
  不同的表达式，在 `i === 0` 处取值相同（总览和"选中首站"都给出 tab=1），签名只哈希了后者，
  于是选中首站后刻度条不高亮。现在两个值分开哈希，并直接断言高亮集合。
- **搜索框会吞掉正在输入的尾随空格。** 输入框绑定的是 `trim()` 之后的匹配串，受控组件每次
  按键都把空格抹掉，`alpha beta` 逐字输入会变成 `alphabeta`。现在绑定原始输入，匹配仍用修剪值。
- **详情面板只渲染一层子调用。** 工具套工具的链条从第二层起在屏幕上消失，而单步复制和整段
  导出都有——屏幕显示的内容严格少于你复制出来的文件。现在递归渲染，新增第 24 组断言。
- **窗口从中间开始时，系统提示显示成"0 字"。** 官方契约写得很清楚：`prompt.system` 在
  "the `system/message` node lies outside the loaded history window" 时是**空字符串**，
  而真实文本在快照的 `systemPrompts` 里。插件两个字段都没用 `systemPrompts`，于是请求页写
  `0 字` + `…`——等于告诉读者"这次请求没有系统提示"，而模型明明带着一整套提示在跑。
  现在投影层按 `startSeq` 取「seq ≤ 该请求」的最后一条系统提示，填进 `systemFrom`；
  请求页显示真实文本并标注 `来自窗口外的系统事件 e2`，字符数按真实文本算；
  确实没有系统提示时才显示"（当前窗口内没有系统提示）"。
  断言 `SYSOUT1`（投影三种情况）与探针 23m（屏幕）；变异（断开 `systemPrompts` 接线）→ 三条同时红。
  这次差点漏掉接线：投影层改对了，视图层传给 `deriveTraceTree` 的对象里根本没带
  `systemPrompts`——是浏览器里那句"0 字"还在才发现的。
- **夹具把 `callSchemas` 传成了普通对象，官方契约是 `Map`。** 对着 DSH 的
  `trajectory-contract.d.ts` 核对时发现的：插件自己是对的（`instanceof Map` 判断），
  但夹具一直给 `{}`，被正确地当成"没有 schema"——于是浏览器侧关于 schema 的那条路径
  一年来**没有任何数据**，测了等于没测。夹具改成真 Map。
  顺带确认 `cell.schema` 目前**没有消费者**（渲染、详情、导出都不读），保留是给后续排查留入口，
  已在 DESIGN §13.82.9 写清楚，不要以为它是活的。
- **上下文压缩后的"重放"被说成了"调用不在窗口内"。** 真实会话里，DSH 会在压缩后
  **用同一个 `callId` 把工具结果再发一次**（实测一个 1.7 万事件的会话里有 **13 组**，
  seq 相隔 5500 秒）。这些结果没有调用可以再消费，于是落进 `orphan-tool`，卡片写着
  "调用不在窗口内"——可调用就在旁边，而且早就被回答过了。用户只会以为数据坏了。
  现在投影层记录 `replayOf`（被重放的那条结果的 seq），卡片、无障碍名称、详情面板标签
  和导出都改说"压缩重放"，并指出原结果在哪（`与 e3 相同（上下文压缩后重放）`）。
  真孤儿仍然说"调用不在窗口内"。断言 `REPLAY1`（投影 + 导出）与探针 23l（屏幕）；
  变异（`replayOf` 恒为空）→ 两处同时红。
- **锚点"向前翻页直到命中"这条路，端到端从没测过。** 夹具的 `loadOlder` 一直是
  `Promise.resolve()`——秒回、且**不加载任何数据**，所以探针只能测"窗口内命中"和
  "不在窗口就提示"两个端点，中间那个循环（README §2 的核心承诺）没有覆盖。
  现在夹具真的向后 prepend 三站一页、并把 `hasMore` 收尾，于是可以驱动真实的翻页跳转：
  粘贴 `tvp1:e97`（窗口是 100–109）→ 自动翻页 → 窗口变成 97–109 → 精确落在 seq 97。
  断言在探针 23k；变异（把翻页循环打断）→ 三条同时红。
  代价：夹具一旦真的会翻页，"选中即滚动触发预取"就会在别的组里悄悄改动数据，
  所以 23e / 23g 现在显式关掉 `hasMore`——它们手工构造窗口，不该被后台翻页干扰。
- **快速连按 `←` / `→` 会被合并成一次。** `stepNext`/`stepPrev` 从渲染闭包里读 `revealed`，
  所以在 React 重渲染之前到达的重复按键全都看到同一个旧值：同一 tick 里按 20 次只前进 1 站
  （实测最终停在第 1 站，而循环语义应是第 4 站）。键盘自动重复正好落在这个边界上。
  现在改用函数式更新 `setRevealed((r) => …)`，同 tick 与间隔按下的结果一致。
  断言在探针 23j；变异（退回闭包形式）→ 红（"advanced to station 2 instead of 4"）。
- **一条 1 MB 的消息把整张卡塞进 DOM，卡 1.5 秒。** `dstv_clamp4` 只裁视觉：文本节点和
  `title` 属性都保留了完整字符串。实测单条渲染 **1,575 ms**，DOM 里 **1,000,007 字符**
  （其中 tooltip 一个人扛了 1 MB）。现在卡片正文封顶 20,000 字符、tooltip 封顶 300，
  末尾补 `…` 表明被截断；**复制、详情面板、导出仍拿到完整内容**（实测复制出来 1,000,088 字符，
  含标题包装）。封顶值取 20,000 是因为探针第 20 组要求 20k 正文完整渲染并检测深处改一个字符。
  断言在探针 23i；变异（去掉截断）→ 红。
- **README 把 `End` 的搜索框行为写错了。** 原文说"在面板根**或搜索框**上按 `End` 是显示全部"。
  实测三种焦点各不相同：面板根是回总览（清空选中），站点卡是跳到末站（只移焦点、不改选中），
  输入框里面板根本不处理（交给浏览器移动光标）。中英两版都改成表格，三条都有断言。
  **顺手更正一处自我误导**：`onKeyDown` 里那条 `if (tag === "input" ...) return;` 守卫，
  删掉之后行为完全不变——面板里每个输入框都有自己的 `onKeyDown` 且对每个键 `stopPropagation`，
  事件到不了面板根。我照着它写的断言做了变异仍然全绿，那不叫验证。守卫保留（下一个输入框
  会需要），注释里明写"当前不可达"，README 措辞改成"面板不处理"（DESIGN §13.83.0）。
- **导出 Markdown 的 6 处自由文本未转义。** 压缩摘要、压缩输出、错误消息、重试消息、
  斜杠命令名与参数、命令输出原来直接拼进去：内容里的 `</details>`、``` 或行首 `#` 会改写
  导出的结构（实测伪造出一个 `### 伪造标题` 小节）。现在统一走 `proseSafe` / 新增的 `inlineSafe`，
  行首 `#` 也转义。断言 `EXPORT2`（变异验证：退回原样即红）。
- **跨会话的视图状态写入。** `sessionKey` 变化的那一次渲染里，`revealed`/`query` 仍然属于上一个
  会话，写下去就把 A 的位置记到了 B 名下。现在按键变化的那一轮跳过写入。
  **诚实说明**：探针第 8b 组只能抓到症状，抓不到这个守卫（去掉它仍然绿），保留是因为写错本身就是错的。
- **锚点输入框不随会话切换清空**（不持久、不影响正确性，只是读起来像还指向旧会话）。
- **宿主"先给位置、后给数据"时，重挂载仍会丢掉选中。** 上一版用哨兵初值修了"重挂载后第一次翻页"，
  但漏了一种更常见的情形：宿主恢复 `revealed` 时站点列表还没到。那一帧里 `selectedIdRef` 被写成
  `null`（"明确没有选中"），之后列表到达也再不会补记——翻页照样按下标走。实测 T6 → T3。
  现在把它分成两态：`undefined` = 还没记录、`null` = 确实在总览；列表为空时不写，等数据到达再补记。
  断言在探针 23g；变异（去掉"列表为空时不写"）→ 红。
  同时 `X1-o` 这条静态断言原本要求"记录只能依赖 `revealed`"，现在改为检查真正的不变式：
  **翻页不得覆盖已记录的 id**（依赖数组可以带上站数，行为由提前返回守住）。
- **重挂载后的第一次翻页，把选中从站点变成了下标。** `prevRevealedRef` 用恢复出来的数字
  初始化，于是第一次 effect 认为"没变化"，`selectedIdRef` 从未写入，按 id 钉住的修复无从下手：
  选中 `6 / 10 用户 T6`，重挂载后前面插 3 条，变成 `6 / 13 用户 T3`。改用哨兵初值。
  断言在探针 23e；变异 → 红（症状与报告一致）。
  （这条一度被我判成"探针复现不出来"，实际只是 `__remount()` 少传了 sessionKey。）
- **改个变量名，会留下一处只在"切换会话"时才炸的调用。** 把 `matchPtr` 改成 `matchId` 时，
  会话切换的复位块里还留着 `setMatchPtr(0)`。没有任何检查能发现：那个 effect 只在**面板挂载
  期间**会话变化时运行，探针从不这么做，而 effect 里抛出的 ReferenceError 会被 React 的边界
  吞掉——复位静默执行到一半就停了。已修，并新增静态守卫 **Z3**：组件里调用的每个 `setXxx`
  都必须在 `const setX =` 或 `[x, setX] = useState(...)` 里出现过（全局白名单只有
  setTimeout / setInterval / setImmediate）。变异：把 `setMatchId` 换回 `setMatchPtr` → 红。
- **搜索计数与选中记录会脱节。** 当前命中记录的是 `matches` 的**数组下标**，站点列表一变
  含义就变了：翻页后计数显示 `2/3`，而选中的是当时的第 2 个命中、现在已经是第 3 个。
  改为记录站点 id，计数从 id 反推下标；实测 `2/3`（选中第 3 个）→ `3/3`（与选中一致）。
  断言见探针 23d（变异 → 红）。
- **探针第三段拆分。** 第二轮探针半场也长到 30.4 s（`agent-browser eval` 上限 30 s），
  超时会报"结果无法解析"而不是红断言——比失败更糟。按同样的理由拆成 `probe-detail2.js`，
  `browser-check` 顺序跑三段，门禁与编号脚本都改为统计三个文件。
- **合法的分数 `seq` 会把整轮时间线翻到最前。** 宿主用 `22 - 0.9` 标记被打断的回复，
  好让它排在 22 的错误之前。`seqOf` 却把分数当成非法值返回 `null`，而且是**整份节点
  列表**一起重算；`null < 20` 在 JS 里为真，于是那一轮被拉到最前面。实测顺序从
  `用户10 / 步骤1 / 用户20 / 前缀 / 错误22` 变成 `前缀 / 用户20 / 错误22 / 用户10 / 步骤1`。
  现在分数保留为排序值，锚点仍然要求整数（因此分数 seq 不会拿到 `e` 锚点）。断言 `SEQ1`。
  同时把三处排序/比较都收口到 `orderKey`，`null` 再也不可能参与减法。
- **窗口外的压缩请求会被窗口内的标记借用。** 请求自己声明了 `replacementSeq: 10`，
  标记 20 只因为"完成时间在 1 分钟内"就把它取走了——面板显示的是另一个标记的输出，
  而 `unplacedRequests` 还是 0。现在声明了不同 `replacementSeq` 的请求不参与时间兜底，
  宁可报告"有请求未放置"。断言 `COMPACT1`。
- **补齐调用头后，之前复制的结果锚点失效。** 从孤立结果复制的 `tvp1:e19`，在加载更早一页
  之后 seq 19 变成了步骤 15 的一个单元格，锚点却报"该记录不在当前窗口"，而输出就在屏幕上。
  工具单元格现在记录 `resultSeq`，解析器找不到站点时回退到吸收该结果的步骤。断言 `ANCHOR1`。
- **缺失 `callId` 时，一条结果会被另一轮的工具领走。** 日志省略 `callId` 时，所有无 id 的结果
  落在同一个桶里，"第一条未消费的"就把轮次 2 的输出给了轮次 1 的调用——面板上 `CALL_A` 显示
  `ONLY-RESULT-B`，真正的调用者 `CALL_B` 什么都没有，**没有任何诊断**。现在优先取"同一轮、
  在调用之后"的结果，无 id 的调用拒绝跨轮借用（宁可显示没有结果）。断言 `PAIR1`（变异 → 红）。
- **长表格的"看起来像分隔符"一行会让详情面板冻住。** 分隔符判定是
  `/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/`，两个字符类在 `-` 上重叠，失败时对每个位置重新切分：
  2,000 个横杠 96 ms、4,000 个 575 ms、8,000 个 2.1 s、16,000 个 7.4 s、20,000 个 **32.8 s**。
  这是一次同步卡死，输入是模型能生成的正文。改成一次线性扫描，20,000 个横杠 0.5 ms。
  断言 `LINEAR1`（1 s 上限 = 修复后成本的 10 倍、旧实现的 1/33；变异 → 红）。
- **一个不可打印的字段能让整个面板变成错误卡。** `stepOf` 直接 `Number(v)`，而
  `{toString: null}` 没有任何原始值转换——`Number` 抛异常，整个轨迹视图被边界卡替换
  （实测：站点 0、`Cannot convert object to primitive value`）。现在 `stepOf` 有保护：
  一个坏数字只应损失一个标签。断言 `HOSTILE1`（6 个字段逐个注入，变异 → 红）。
- **Markdown 导出的波浪号围栏。** GFM 的围栏除了 ``` 还有 `~~~`，只转义了前者：正文里一个
  未闭合的 `~~~` 会把后面所有站点吞进代码块。现在两种围栏都转义。断言 `HOSTILE2`（变异 → 红）。
- **内容签名的真实哈希碰撞。** 卡片签名是 32 位 FNV-1a，`mix` 把数字折进 64 位状态——两个只差
  24 小时的普通时间戳（1700000000000 与 1704294967296）落在了同一个签名上。缓存的卡片停在
  `06:13:20`，而 minimap 刻度（签名里带 `fmtClock`）已经走到 `23:16:07`。时区变化是同一个形状。
  现在签名尾部再带上**渲染出来的**时间文本与 `turn`（`turn` 原来完全没被哈希）。断言第 25 组。

### Performance

- **一条工具的耗时变化会让整窗的卡全部重建。** 卡片签名哈希了"全部工具耗时之和"，而卡片实际
  只用**有效分母**（`max(1, maxToolMs || toolMs)`）。改成哈希有效分母后，同一会话、同一条快照、
  只改一条非最大值工具的耗时：**600 站 2072–2214 ms → 27–123 ms**（四次连续测量的完整数组）。
  这条没有加计时断言（阈值在 CI 上不可靠），数字与对照方法记在 `docs/DESIGN.md` §13.83。

### Added

- 门禁 `path-leak-check`：随包发布的文件里不得出现本机绝对路径（用户主目录、外挂卷、系统临时目录）。
  `npm run check` 与 CI 都是 10 步。`docs/DESIGN.md` 里 10 处本机路径已替换为 `<repo>` / `<workdir>` / `$NODE_HOME`。
- `readme-numbers` 现在也核对 `--shots` 行末尾的**合计**（"共 N 组" / "(N total)"）。这个数字之前
  完全没被检查：英文 README 写着 "(30 total)" 六个版本没人发现，中文写着"共 35 组"而实际是 36。

### Changed

- **错误 KPI 的标签改成"出错步骤"。** 它数的是"含错误的步骤"，不是错误个数：一个步骤里 24 个工具、
  4 个失败，显示 1。数字没错，标签让人误读。新增断言要求它与标记为"出错"的站卡数一致。
- README 的只读声明补上唯一的例外：给宿主里没有 `id`/`name` 的表单字段补 `id`（只写 `id`）。
- `package-lock.json` 从 0.10.0 刷新到 0.11.5（它不在发布白名单里，只是描述漂移）。
- 探针 37 组 / 243 条断言（0.11.5 是 35 / 230，本文件早先的 0.11.5 条目写成 "32 组 / 218 条"，
  基线取的是中途某个提交；正确基线是 0.11.4 的 28 组 / 189 条）。

## 0.11.5 — 2026-11-26

### Performance

- **900 站窗口里每敲一个字要 1.3–2.2 秒，搜索等于不可用。** 症状来自"重建元素"而不是"重渲染组件"：`stations.map(...)` 每次 fold 都造新的 `jsx(...)`，引用必然变，于是 900 张卡片和 900 个 minimap 刻度每次都重渲染。现在按内容签名缓存元素对象，React 在元素引用相同时直接跳过整棵子树。**600 站一次重算 1948–2540 ms → 15–120 ms；900 站一次按键从"测不出来（撞 30 s 上限）"→ 21–69 ms**（同机背靠背对比 `v0.11.4`）。
- 搜索淡化从"每个卡片一个 `data-seek-dim` 属性"改成容器上一个 `data-searching` + 样式表选择器。第一次按键原来要让 900 张卡片全部失效（2.4 s），现在卡片元素身份不变。
- 签名的计算从"每次渲染"改为"每棵树一次"（按 `stations` 数组引用缓存）：纳入 cell 正文后，真实 1.11 MB 窗口的重复渲染从 105 ms 回到 21 ms。

### Fixed

- **缺 `kind` 的块把字面量 `undefined` 送进了无障碍名称。** 真实会话渲染下 695 个站点里 315 个的 `aria-label` 读作「未知内容 · undefined」。根因是 `${t("block.unknown")} · ${String(b.kind)}` —— 对**未来的** kind 写法正确，对**缺失的** kind 就输出那五个字母。现在两种情况分开：未来 kind 命名它，缺失 kind 只说「未知内容」。
- **三处元素缓存的输入没进签名，会产生陈旧渲染**（两处由外部审查发现）：
  - 卡片渲染 cell 的 `text` / `thinking` / `name` / `args` / `errorName` / `durationMs`，签名只哈希了形状 —— 一个已结束步骤的文本更新后，卡片继续显示旧文本；
  - minimap 刻度的漫游 Tab 停靠点有「总览」分支（`revealed === null && i === 0`），签名只哈希了选中分支 —— 选中任何站点后刻度条上有**两个** Tab 停靠点；
  - 耗时条的宽度除以**全局**最慢工具耗时（`stats.maxToolMs`），签名哈希的是站点级字段 —— 别的站点变慢后，本卡的条保持旧比例。
- **`layout effect` 一度放错了位置。** `TraceMapView` 中间有 `if (N === 0)` 早退，在它下面声明 hook 会在空快照/加载态被跳过，React 抛 `Rendered fewer hooks than expected`，整块面板变成错误卡片。已移到早退之上，并加静态门禁 `Z2`。
- README §7 的 `Home` / `End` 一行与行为不符：`End` 的实际行为是「显示全部 / 回到总览」，不是「跳到最后一个站点」。已拆成两行写明。

### Added

- **探针 28 组 → 35 组 / 189 条 → 230 条断言**（相对上一版 `0.11.4`），且每条都做过变异验证（把实现改坏后必须报红）：
  - 第 19 组「加载更早历史」：造 10 轮 → 选中第 6 个 → 再塞进 10 轮更早的，断言读者仍停在同一轮次、编号全部重算。README §2 承诺过这个按钮，此前只测过它「是按钮」。
  - 第 20 组：20000 字符正文里改**正中间一个字符**，要求卡片更新（防"只哈希前缀"这种看起来很合理的优化）。
  - 第 21 组：缺 `kind` 的块不得出现字面量 `undefined`，**同时**未来的 kind 仍必须被命名（只测前者会奖励"一律显示未知内容"这个更差的实现）。
  - 第 22 组：只改 cell 文本，要求卡片和它的 `aria-label` 同时更新。
  - 第 23 组：minimap 只有一个 Tab 停靠点；只有**别的**站点变慢时，本卡的耗时条比例必须重算。
  - 英文 pass 增加「原地切换语言（不重挂载）」—— 真实宿主换的是 locale 绑定，`t` 换身份而实例还活着。
- **新门禁 `harness-stamp`**（CI 9 项 / 本地 9 步）：`build-client.mjs` 只写 `lib/client.js`，而 `harness.html` 内联的是上一次的 bundle。手工验证时打开旧页面会得到**关于上一个版本**的结论——这次差点因此把一个正确的修复回滚掉。现在 harness 记录 bundle 指纹，`build-client` 制造陈旧时会当场提示。
- 缓存按当前窗口淘汰：流式站点每次 fold 都换成 durable 站点（新 id），不淘汰的话两张元素 map 只增不减。

### Changed

- **`test/browser/probe.js` 拆成 `probe.js`（组 1–8）+ `probe-detail.js`（组 8b–23）。**
  `agent-browser eval` 有 30 秒硬上限，一整条探针跑到上限时的失败形态是「结果无法解析」
  而不是红断言——那是最难查的一种失败。现在每半个文件一次 `eval`。
- 第 18 组「流式快照首次被画出来」（`live`）在 `0.11.4` 之后补的，本版一并发布。
- `npm run check` 8 步 → 9 步（新增 `harness-stamp`）。
- `docs/DESIGN.md` 新增 §13.72–13.79：性能调查的完整过程（含一次**失败的** `React.memo` 尝试、比不改还慢 50%）、真实会话验证、外部审查发现的三处漏项、以及两处"测试全绿但抓不到"的空白。

## 0.11.4 — 2026-11-26

### Fixed

- **中文界面里的 Token 用量 chip 是硬编码英文。** 「原始请求」标签下那一排显示 `in 880  fresh 500  cache-read 320  cache-write 60  out 52  think 12`，而 README §2 的中文原话是「入站（含缓存读 / 写）与出站（含思考）明细」。已补 6 个 locale 键（入站 / 未缓存 / 缓存读 / 缓存写 / 出站 / 思考），英文侧保持原词。这是 §13.68 记的那类缺陷：I18N3 守卫只查「代码里有中文」，查不到「英文字面量进了中文界面」。

### Added

- **英文界面首次被渲染验证。** harness 新增 `__setLocale` / `__remount` 路径，`test/browser/probe-en.js` 做一遍英文渲染，断言 chrome 里不含 CJK 且确实翻译了。此前 28 组观测、189 条断言里没有一条碰过 `en`。
- 浏览器探针补齐 README §2 剩余的全部入口：KPI 与模型名、⏱ 等距/按时钟切换、详情面板 ⤢ 展开、minimap 跳转与高亮、🔗 锚点输入框（含地址栏同步与往返验证）、📋 复制本步复盘、📋 Markdown 整段导出、⚡ 提示词变更、「原始请求」四段（系统提示 / 工具目录 / 消息列表 / Token 用量）、子调用卡片、证据等级、空态与不兼容态。

### Changed

- `test/browser/probe-en.js` 拆成独立文件：`agent-browser eval` 有 30 秒硬上限，英文组放进主探针后整条跑到 30.03 秒，失败形态是「结果无法解析」而不是红断言。现在主探针 28 秒、英文 pass 5 秒。
- `readme-numbers.mjs` 现在遍历两个 probe 文件累加数字，并且只把 `failures.push("…")` 字面量算作断言（转发 `push(...arr)` 不算）。
- 探针总量：14 组 / 57 条 → 28 组 / 189 条（`--shots` 另加 1 组 / 3 条）。

## 0.11.3 — 2026-11-24

### Fixed

- **搜索框里的 `↑` / `↓` 导航原来根本不存在。** README §7 的快捷键表从存在起就写着这一行，而两条处理路径都跳过了它：面板级处理器遇到 `input` 目标直接 `return`，搜索框级处理器只认 `Enter` / `Escape`。于是浏览器查找最自然的两个键按下去毫无反应。现在补上（复用「下一个 / 上一个命中」按钮本来就调用的 `gotoMatch`，行为含环形回绕一致）。
- **README §10 的安全声明失准。** 原文写「不写入任何存储」，实际每个会话会往 `sessionStorage` 写一条 `dstv:view:1:<会话键>` = `{ revealed, query }`，用于宿主重新挂载面板时不把你打回「总览 + 空搜索框」。现已逐条写明：键名、内容、只在本标签页、为空时删除、存储被禁用时不抛错，并明确提示**搜索框里的文字会留在本标签页的 sessionStorage 里**。

### Added

- **README §7 的每个键现在都有断言**（浏览器探针 13 → 15 组 / 47 → 69 条）：空格播放+暂停、PageUp/PageDown 单调前进且可回退、`/` 与 `f` 都聚焦搜索框、`r` 双向切换且只在有请求的站点生效、`↑`/`↓` 计数器必须变化、`Enter` / `Shift+Enter` 方向相反、`Esc` 清空。
- **新门禁 `shortcut-check`**（CI 9 项 / 本地 8 步）：README §7 每一行列出的键都必须在 `probe.js` 里出现。单向——探针测表外的键不算错。带反向自检：一个都没匹配上直接红，防止映射表失效后门禁永远绿。
- **探针新增 `storage` 组**：至多一条视图状态键、字段只能是 `revealed` / `query`、`query` ≤200 字符、`localStorage` 仍为空。
- **smoke 新增 `SEC1` / `SEC2`**：`src/` 不得出现 `document.cookie =`、`localStorage` 写、`IndexedDB`、`sendBeacon`、`fetch(`、`XMLHttpRequest`、`WebSocket`；同时 `sessionStorage.setItem` 必须仍存在（否则说明功能被删而文档没改）。

### Changed

- `readme-numbers` 现在也核对**安装命令里写死的版本号**是否等于 `package.json`——改版本忘改 README 会直接红。
- `release-status` 的 npm 行拆成两个事实（元数据 + tarball 可下载），并新增第 5 行 `npm @latest`（advisory）：`@latest` 被 pnpm 的供应链延迟挡住时打印「published X h ago, clears in ~Y h」而不是含糊的「self-heals」。
- 新增 `scripts/guard-check.mjs`：用已知复杂度的输入验证 P1 性能守卫还能不能分辨线性/二次。

### Notes

0.11.0 / 0.11.1 / 0.11.2 的 `lib/` 逐字节相同；**0.11.3 是这三个版本之后第一次真正的运行时代码变更**（`↑`/`↓` 搜索导航）。

## 0.11.2 — 2026-11-24

`release-status` 增加第 4 个外部环节的检查：**tarball 是否真的可下载**。

### Why

0.11.1 发布后，packument 的 `versions`、`dist-tags.latest`、`time`、`dist.shasum` 全部正确，
但 `…-0.11.1.tgz` 返回 **HTTP 404** 约两分钟——`dsh plugin add pkg@0.11.1` 直接失败。

`npm view` 只读元数据、从不下载 tarball，所以对这个窗口完全失明；而这个窗口正是
真实安装器会命中的那个。带个 cache-buster 立刻 200，说明是 CDN 把 404 缓存住了。

### Added

- `release-status.mjs` 的 npm 行拆成两个事实：元数据存在 + tarball 可下载。失败时区分
  「没发布」与「发布了但字节还没到位」——后者是安全失败（装不上，而不是装错版本）。
- 故意**不加 cache-buster**：加了会绕开正是过期的那个缓存，从而隐藏真实安装器会踩的坑。

### Changed

- 发布清单第 12 步从「三处对齐」改为「四处对齐（tag / Release / npm 元数据 / tarball）」。

### Notes

0.11.0 / 0.11.1 / 0.11.2 三者**运行时代码完全相同**（`lib/` 逐字节一致）。这三次发版
修的都只是「用户能不能正确装上」这件事。

## 0.11.1 — 2026-11-24

修正 **0.11.0 已发布包内文档的错误**：那份 README 会让读者装错东西。

### Fixed

- **安装命令**：0.11.0 的 README 只给了 `github:` 一条路，且**不带 tag** —— 装的是默认分支 HEAD，不是任何发布版本。现在给出两条并都写死版本：npm（`…@0.11.1`）与 GitHub（`… #v0.11.1`），并说明为什么不能用 `@latest`。
- **观测组/断言数**：`--shots` 模式实际是 14 组 / 49 条断言（`browser-check.mjs` 自己会加一组 375px 溢出探测），README 一直写 13 / 47。默认模式下是对的，所以长期未被发现。
- `scripts/browser-check.mjs` 已按其真实行为计入 `readme-numbers` 的两项真相源。

### Added

- `readme-numbers` 新增两类核对：**安装命令里的版本号**必须等于 `package.json`（否则改版本忘改 README 会红），以及 **`browser-check` 在 probe.js 之外追加的观测组与断言数**。
- 匹配规则改为**显式优先级**：具体规则先占位它匹配的字符区间，通用规则跳过已占位部分。此前「另加 2 条断言」会被通用规则误读成总断言数，导致门禁自己报假警（第三次同类问题）。

### Notes

0.11.0 与 0.11.1 的**运行时代码完全相同**（`lib/` 逐字节一致），差异只在文档与 `scripts/`。已经装了 0.11.0 的人不需要为了功能升级，但 npm 页面上的安装指引是错的，所以重新发版。

## 0.11.0 — 2026-11-24

`engines.dsh` 从硬钉单一版本改为**已验证版本的区间**，插件不再因为宿主小版本升级就被整体跳过。

### Changed

- `engines.dsh`: `=0.2.2-rc.2` → `>=0.2.2-rc.2 <0.2.3-0`。覆盖 0.2.2 线上的 rc.2/rc.3/rc.4/rc.5 与正式版；**不跨 minor**，0.2.3 起仍需重新验证并跟版。
- 版本号段规则补一条：区间内放宽属 **minor**，因为它是兼容策略变更，不是纯修复。

### Why

0.10.0 在 dsh 0.2.2-rc.5 上**整个页签消失**——`=0.2.2-rc.2` 精确匹配拒绝 rc.5，宿主直接跳过该 bundle。这是硬钉的代价，而硬钉原本是为了诚实（只声明实测过的版本）。

现在两者兼顾：区间**只覆盖实测过的线**，并且实测证据是逐包比对的，不是"启动没报错"——

- 本插件绑定的四个宿主包在 rc.2 与 rc.5 之间**逐字节相同**：`dsh-client-locale`、`dsh-api-session-controller`、`dsh-client-ui-conversation`、`dsh-client-ui-trajectory`（以及 `dsh-client-modules/lib/client.js`、`dsh-client-store`）。
- 唯一有差异的 `dsh-client-ui-primitives` 是纯增量（新增三个 `IconUploadOutline*` 导出），本插件没有 `require` 它。
- rc.3 的升级项是错误码 `MALFORMED_RESPONSE` → `CONTENT_REFUSED`：本插件不硬编码任何错误码，读的是 `node.code` / `failure.code` 并原样展示（`src/30-helpers.js`）。
- rc.4 的升级项是 web search 默认提供方，与本插件无关。
- **真机实跑**（rc.5，web profile，真实会话 216 个站点）：视图渲染、minimap、详情面板、站点跳转、复制锚点、KPI、时钟时间全部正常，无渲染错误；`browser-check` 47 条断言全过；`npm run check` 7 步全过。

### Verified on

dsh 0.2.2-rc.5（本机全局安装）、Node v24.22.1、macOS。

### Notes

- 0.2.3 及以后仍会被跳过。这是有意的：新 minor 意味着新局面，需要重新验证。被跳过时宿主日志会说明原因；临时放行用 `dsh plugin allow-version`（精确版本豁免）。
- 已发布到 npm 的 0.10.0 仍带旧钉版声明，需要本版本才能在新宿主上加载。

## 0.10.0 — 2026-11-22

First npm release of **dsh-trajectory-traceview-plus**, derived from AFAP/dsh-trajectory-traceview v0.3.0 (MIT).

### Included

- Replayable horizontal timeline, minimap, turn navigation, loaded-window search, follow mode and history pagination.
- Stable event anchors and deep links; orphan tool-result stations; clock-axis display.
- Step/tool timing, token usage, prompt changes, raw-request inspection and Markdown export.
- Hardened request matching, streaming projection, malformed-input handling and unique UI identities.
- Accessible named panel region and responsive layouts checked at 390–1440px.
- Unified package/repository identity; corrected contributor build instructions.

### Compatibility and validation

- Requires **DSH 0.2.2-rc.2 exactly** and **Node.js >=24.9.0**; browser-only plugin.
- Build/provenance consistency, smoke regression tests and browser behavior checks were run before release.
- Review history: `docs/DESIGN.md` §§13.28–13.31; upstream attribution: `docs/PROVENANCE.md` and `LICENSE`.
- Manual screen-reader/touch testing and an exhaustive dark-theme contrast audit remain unverified. Automated clipboard checks verify the write path, not OS clipboard read-back.

### Recovery

- Disable/uninstall the Plus bundle if needed. It is a local read-only view and does not own session data.
- A faulty published version requires a new corrected version or npm deprecation; do not rely on npm unpublish as rollback.

Earlier development changes are recorded in `docs/DESIGN.md` and Git tags v0.9.1–v0.9.29.

### Notes on provenance

`docs/PROVENANCE.md` was regenerated after adding this file. The published bundle is byte-identical to the artifacts that passed the full gate run and browser behavior checks recorded in `docs/DESIGN.md` §13.31.

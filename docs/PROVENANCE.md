# 来源清单 · Provenance

> 本文件由 `node scripts/provenance.mjs` **自动生成**，请勿手工编辑。
> 它回答一个问题：**哪部分是上游的，哪部分是本仓二开的。**

基线：`v0.3.0`（`2d1d07d`，2026-08-26）来自 [AFAP/dsh-trajectory-traceview](https://github.com/AFAP/dsh-trajectory-traceview)，MIT。
上游在该提交后未再发布（仓库共 3 个提交）。

## 一、文件级

上游共 10 个文件，其中 2 个一字未改：

| 文件 | 状态 |
| --- | --- |
| `.gitignore` | 已修改 |
| `LICENSE` | 原样保留 |
| `README.en.md` | 已修改 |
| `README.md` | 已修改 |
| `cordis.patch.yml` | 已修改 |
| `lib/client.js` | 已修改 |
| `lib/index.js` | 原样保留 |
| `package.json` | 已修改 |
| `screenshot/overview.jpg` | 已改名 → `screenshot/overview.png` |
| `test/smoke.test.cjs` | 已修改 |

本仓新增的文件：

- `.github/workflows/check.yml`
- `CHANGELOG.md`
- `docs/DESIGN.md`
- `docs/PROVENANCE.md`
- `package-lock.json`
- `scripts/bench-fold.mjs`
- `scripts/browser-check.mjs`
- `scripts/browser-harness.mjs`
- `scripts/build-client.mjs`
- `scripts/coverage-check.mjs`
- `scripts/doc-heading-check.mjs`
- `scripts/doc-ref-check.mjs`
- `scripts/guard-check.mjs`
- `scripts/harness-stamp.mjs`
- `scripts/path-leak-check.mjs`
- `scripts/probe-digest.mjs`
- `scripts/probe-receipt-check.mjs`
- `scripts/provenance.mjs`
- `scripts/readme-numbers.mjs`
- `scripts/release-status.mjs`
- `scripts/shortcut-check.mjs`
- `scripts/version-check.mjs`
- `src/00-locale.js`
- `src/10-styles.js`
- `src/20-fields.js`
- `src/30-helpers.js`
- `src/40-view.js`
- `src/50-entry.js`
- `test/browser/fixture.js`
- `test/browser/probe-detail.js`
- `test/browser/probe-detail2.js`
- `test/browser/probe-detail3.js`
- `test/browser/probe-detail4.js`
- `test/browser/probe-detail5.js`
- `test/browser/probe-en.js`
- `test/browser/probe-receipt.json`
- `test/browser/probe.js`

## 二、`lib/client.js` 函数级

上游 24 个函数：**9 个原样保留、15 个被修改、0 个被删除**；本仓**新增 58 个**。

### 原样保留（9）

未做任何改动，可与上游逐字对照：

- `decodeRateOf`
- `firstLine`
- `fmtInt`
- `fmtMs`
- `normalizeUsage`
- `prettyArgs`
- `prettyJson`
- `subName`
- `toolGlyph`

### 已修改（15）

**这些是二开最容易与前人意图冲突的地方**——功能骨架来自上游，但行为已被改变。每处都应在 `docs/DESIGN.md` 里找得到"为什么改"的记录：

- `CopyBtn`
- `TraceMapView`
- `apply`
- `blocksText`
- `buildTraceMarkdown`
- `copyText`
- `deriveTraceTree`
- `fmtDur`
- `fmtTokens`
- `matchStations`
- `newStepState`
- `promptDiffOf`
- `reconstructMessages`
- `subDetailOf`
- `textOfContent`

### 本仓新增（58）

上游完全没有：

- `FoldedMarkdown`
- `FoldedPre`
- `MarkdownText`
- `anchorCoveredByWindow`
- `anchorLoadTarget`
- `anchorOf`
- `anchorResolvesToSelf`
- `anchorSeqFloor`
- `anchorTurnFloor`
- `annotateNamelessFormFields`
- `argsText`
- `asText`
- `buildStepMarkdown`
- `canonicalCommandName`
- `cardText`
- `cardTitle`
- `changedTools`
- `clockGapWidth`
- `createFlightGuard`
- `describeUnrepresentable`
- `displayCallId`
- `evidenceOf`
- `fencedBlock`
- `inlineSafe`
- `isEverythingUnknown`
- `isTableSeparator`
- `mapSubCalls`
- `markdownToPlain`
- `maxTurnOf`
- `mdBlocks`
- `mdInline`
- `nextHashFor`
- `numOr`
- `parseAnchor`
- `promptTextDiff`
- `proseSafe`
- `pushSubLines`
- `readViewState`
- `renderMdInline`
- `resolveAnchorInStations`
- `retryStateLabel`
- `safeHref`
- `safeJsonPreview`
- `safeList`
- `safeToolList`
- `searchScopeNote`
- `seqOf`
- `snapshotContract`
- `stationAriaLabel`
- `stationExcerpt`
- `stationHay`
- `stepOf`
- `toolSchemaKey`
- `turnNo`
- `unknownBlockLabel`
- `unknownNodeStats`
- `viewStateKey`
- `writeViewState`


## 三、怎么用它

- `git diff v0.3.0 -- <file>` —— 看某个文件相对上游改了什么
- 本文件 —— 看改动**规模**和**落点**（哪个函数、哪一类）
- `docs/DESIGN.md` —— 看每处改动**为什么**这么做
- `node scripts/provenance.mjs --check` —— 确认本文件没有过期

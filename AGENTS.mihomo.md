# AGENTS.mihomo.md

> 状态：已实现，测试通过。  
> 本文件描述 mihomo 配置生成与多来源测速方案；关键约束已同步到根目录 `AGENTS.md`，两者冲突时以根目录为准。

## 1. 目标

CFW 中存在三个节点来源，每个来源对应一个 profile：

| profile / source | provider 来源 |
|---|---|
| `custom` | `config.yaml` 的 `providers` 数组 |
| `flClashNode` | `generators/flclash.mjs` 调用 `genFlclashNode()` 生成的 5 个 provider |
| `jiedian` | `jd.yaml`，内容与 `config.yaml.providers` 数组形式相同 |

任意来源都可以选择：

1. 直接按现有 method 1 / method 2 生成 mihomo 配置。
2. 先对该来源的节点做下载、去重、测速，再用该来源的 `tested` 结果生成 method 1 / method 2 配置。

`source` 与 `useTested` 是两个独立维度：

```text
source + useTested + method(1/2)
```

## 2. 已确认约束

1. `sources` 使用配置块形式，同时保留 `parse.js` 通过参数直接指定来源的方式。
2. `custom`、`flClashNode`、`jiedian` 共用 `downloads/`；测速结果按来源分开。
3. method 1 的主配置默认共用 `config.yaml` 中 `providers[].main: true` 的主配置，允许 `sources.<id>.mainConfig` 覆盖。
4. `useTested` 只有 `true` / `false`，默认 `false`，由每个 source 显式开启。
5. `parse.js` 可以选择来源，也可以选择在生成前自动运行测速。
6. `flClashNode` 继续使用 `genFlclashNode()`，不使用 `getFlClashProxies()`；
   通过 `type: module` 的 `generators/flclash.mjs` 包装，不保留内置 `flclash` 类型。
7. CFW 配置并发更新时，tested 结果库必须支持请求合并、旧任务取消、状态更新和避免半成品。

## 3. 来源模型

统一来源接口：

```text
resolveProxySource(sourceId, overrides) -> {
  id,
  providers,
  downloadDir,
  outputDir,
  testedDir,
  mainConfig?,
  method,
  templateset,
  useTested,
  testBeforeGenerate
}
```

来源解析：

- `custom`：读取 `config.yaml.providers`。
- `flClashNode`：`type: module`，调用 `generators/flclash.mjs` 的 `generateProviders()`，
  再由它调用 `genFlclashNode()` 并把返回的 `fl0..fl4` 作为 provider 数组。
- `jiedian`：读取 `jd.yaml`，校验为 provider 数组，支持 `name`、`type`、`url`、`mode`。
- `type: module`：动态导入本地模块，调用 `export` 指定的无参函数，返回值按 provider 数组校验。

`parse.js` 调用优先级：

1. 调用参数显式传入的 `source` / `useTested` / `testBeforeGenerate`。
2. `config.yaml.sources[sourceId]` 中的配置。
3. 默认值。

## 4. 配置结构

```yaml
sources:
  custom:
    type: config
    useTested: false

  flClashNode:
    type: module
    module: ./generators/flclash.mjs
    export: generateProviders
    useTested: false

  jiedian:
    type: file
    providersFile: ./jd.yaml
    useTested: false
    testBeforeGenerate: false
    # method: 2
    # templateset: 1
    # mainConfig: ./downloads/ssrsub_clash.yaml

  generated:
    type: module
    module: ./generators/nodes.mjs
    export: generateProviders
```

字段说明：

- `type`：`config` | `file` | `module`。
- `useTested`：`false`（默认）| `true`。
- `testBeforeGenerate`：是否在生成配置前先确保该来源的测速结果存在。
- `method` / `templateset`：可按来源覆盖全局配置。
- `mainConfig`：method 1 主配置覆盖；未配置时使用共享主配置。
- `providersFile`：`type: file` 时必填，相对 `config.yaml` 所在目录解析。
- `module` / `export`：`type: module` 时必填；模块路径相对 `config.yaml` 解析，函数无参并返回 provider 数组。
  只接受本地文件路径，生成结果与 providers 文件使用同一套校验。
- 所有 CFW 配置的 nodp、tested、manifest、状态文件都放在 `outputs/{source}/` 下。

## 5. 目录布局

下载文件共用，避免相同 provider 重复下载：

```text
downloads/                         # 三个来源共用
outputs/custom/nodp/
outputs/custom/tested/
outputs/flClashNode/nodp/
outputs/flClashNode/tested/
outputs/jiedian/nodp/
outputs/jiedian/tested/
```

说明：

- `downloads/` 默认共用；provider 文件名冲突时沿用现有文件名规则，并由单进程 single-flight 与原子写入保护。
- `outputs/{source}/tested/` 必须按来源隔离。
- `outputs/{source}/nodp/` 也按来源隔离，避免不同 provider 集合或并发更新互相覆盖。
- 所有 CFW 配置输出路径都与 `{source}` 绑定，不再使用无来源的 `outputs/nodp`、`outputs/tested`。
- `genMihomo` 如保留本地调试/临时配置落盘，文件名和目录也必须包含来源，例如
  `outputs/{source}/generated/mihomo.yaml`；不再共用 `t_modified.yaml`、`t_modified_fl.yaml`。
- 每个来源拥有独立的 `.nodp-meta.json`、`.test-cache.json` 和 tested 清单。

## 6. parse.js 路由

`parse.js` 根据 CFW profile 的 `name` 选择来源：

```js
const source = name; // custom | flClashNode | jiedian
const newRaw = await genClashCfg({
  source,
  // 可选：覆盖 sources[source] 的配置
  useTested,
  testBeforeGenerate,
});
```

行为：

- `name === 'custom'`：source=`custom`。
- `name === 'flClashNode'`：source=`flClashNode`。
- `name === 'jiedian'`：source=`jiedian`。
- 其他 profile：保持现有 `parseData()` 合并逻辑，不改变。

`parse.js`、`genMihomo.js`、`get_newpac.js`、`githubProxy.js`、`getFastGit.js`、
`updateUri.js`、`mihomo-sources.js` 均按 ESM 运行；不要改回 `require()` / `module.exports`。

`genMihomo.js` 的 method 2 复用 GitHub 代理中间件：`getMostFastProxy()` 同进程 dynamic import
`lib/index.mjs`，调用 `loadConfig()` + `getRankedGithubProxies()`，与 download 阶段共享
`githubProxy.cache.json`、single-flight 和评分排序；失败或无可用候选时回退 `https://gh-proxy.org`。
不再 import `githubProxy.js` 的 `getFastestProxy()`（文件保留，`test/` 下仍有脚本引用）。

`genClashCfg` 新增选项：

- `source`
- `useTested`
- `testBeforeGenerate`
- `method`
- `templateset`
- `mainConfig`

## 7. 测速流程

每个来源独立执行 Stage 1/2/3：

```text
downloads/（共用）
    ↓
outputs/{source}/nodp/
    ↓
outputs/{source}/tested/
```

命令示例：

```bash
pnpm dev run  --source custom
pnpm dev run  --source flClashNode
pnpm dev run  --source jiedian

pnpm dev test --source jiedian
```

- 未指定 `--source` 时默认 `custom`。
- `download`、`dedupe`、`test`、`run` 都支持 `--source`。
- `testBeforeGenerate: true` 时，`genClashCfg` 先生成/复用该来源的 tested 结果。
- `useTested: true` 且 tested 缺失/为空时，报错并提示先运行 `pnpm dev test --source <id>`。
- `useTested: false` 时不读取 tested，直接按原始 provider 生成。

### 7.1 testBeforeGenerate 的作用

`testBeforeGenerate` 只解决“生成配置时 tested 结果是否已经准备好”，不是另一种节点来源。

- `testBeforeGenerate: false`（默认）：
  - 生成配置只读取现有 tested 清单，不主动跑测速。
  - `useTested: true` 但结果缺失时直接报错。
- `testBeforeGenerate: true`：
  - 在生成配置前检查该来源的 tested 清单。
  - 清单不存在、provider 指纹变化、测速配置变化或已超过 `updateInterval` 时，先执行 download → dedupe → test。
  - 通过动态导入 `lib/index.mjs` 后调用导出的 `run()`，必须与生成器处于同一进程，不能 spawn CLI；
    否则 coordinator 的 single-flight、epoch 和取消只会在子进程内生效。
  - 已有完全相同的测速任务在运行时，直接合并等待，不重复执行。
  - 新配置覆盖旧配置时，按 10.2 的规则取消旧任务。
  - 完成后再读取最新 tested 结果生成配置。
- `testBeforeGenerate: true` 只在 `useTested: true` 时生效；`useTested: false` 时忽略并记录一条提示。
- 开启后，CFW 配置刷新会等待测速完成，耗时可能较长；因此默认关闭。

## 8. Method 1

- 主配置来源优先级：
  1. `sources.<id>.mainConfig`
  2. `config.yaml` 中 `providers[].main: true`
  3. 错误提示
- 主配置优先复用 `downloads/` 缓存，缺失时再下载。
- `useTested: false`：使用来源 providers 下载、解析并追加节点。
- `useTested: true`：读取 `outputs/{source}/tested/*_tested.yaml`，每个文件生成一个代理组。
- `custom` 的主 provider 只作为主配置，不重复加入节点。
- `flClashNode`、`jiedian` 不需要自带 `main: true`，只提供节点。
- `group.by: provider` 时按 `config.providers` 顺序；`region/type` 时按 tested 文件名排序。
- 组策略使用现有 `groups-strategy.providers`。
- 节点默认加 `${key}|` 前缀，保持现有 method 1 命名风格。
- 继续追加 `fileName`、`fileYaml` 本地文件。
- 继续应用 `fix.base`、`fix.rule-providers`、`fix.rules`。
- `mode: unused` 的旧 tested 文件不参与生成。

## 9. Method 2

- `useTested: false`：
  - `custom` 使用 `config.providers` 生成 `type: http` provider。
  - `flClashNode` 通过 `generators/flclash.mjs` 调用 `genFlclashNode()` 生成 `type: http` provider。
  - `jiedian` 使用 `jd.yaml` 生成 `type: http` provider。
- `useTested: true`：
  - 每个 `*_tested.yaml` 生成 `type: file` provider。
  - 文件复制或链接到 mihomo 配置目录的 `providersDir/tested/` 下。
  - 不再请求原始订阅 URL。
- 模板下载、最快 GitHub 代理、`tun`、`ipv6`、`dns`、`rules` 合并逻辑不变。
- `fileName`、`fileYaml` 继续作为本地 file provider。
- 模板缺少 `providersAnchorFile` 时显式输出 `type: file`。
- YAML 中的路径统一使用 `/`。

## 10. 并发、合并与取消

CFW 可能同时触发多个配置更新，tested 结果库必须满足：

### 10.1 请求合并

- 同一来源、相同 provider 指纹、相同测速配置的并发请求共享同一个执行 Promise。
- single-flight key 至少包含：
  - `source`
  - provider 列表指纹
  - `test.url`、`test.timeout`、引擎、并发、`group.by`
  - mihomo 路径和测试配置
- 下载层继续按 URL single-flight；不同来源请求同一 URL 时只下载一次。

### 10.2 新请求覆盖旧请求

- 每个来源维护 `epoch`、`AbortController` 和状态：
  `idle | running | succeeded | failed | canceled`。
- 新请求进入时：
  - fingerprint 相同：合并到当前任务。
  - fingerprint 不同：递增 `epoch`，取消旧任务，启动新任务。
- 旧任务即使晚到也不能写入新 epoch 的 tested 产物。
- 不同来源之间互不取消，只共享 downloads。

### 10.3 取消与半成品

- 取消时终止 mihomo 子进程、清理临时配置。
- tested YAML、report、cache 使用“临时文件 + rename”原子写入。
- 目录级提交使用 manifest：
  - `outputs/{source}/tested/.manifest.json` 记录 `epoch`、文件列表、hash、生成时间。
  - 所有文件写完后最后提交 manifest。
  - `genMihomo` 只读取 manifest 中已提交的文件。
- 取消或失败时保留上一版完整 tested 快照，不删除旧 manifest。
- 状态写入 `outputs/{source}/.test-status.json`，便于 CFW 或调试脚本查看当前状态。

### 10.4 配置生成读取

- `genClashCfg` 读取 tested 时先读 manifest，再按清单读取文件。
- manifest 不存在或未提交完成时：
  - `useTested: true`：报错。
  - `useTested: false`：不读取 tested，直接使用原始 provider。
- 配置生成不持有测速写锁；只读取已提交快照。

### 10.5 取消旧任务与排队的区别

这里讨论的是同一个 `source` 在短时间内连续收到多次配置更新时的策略。

**取消旧任务（已采用）**

- 适用场景：CFW 连续刷新同一个 profile，例如用户连续保存配置，或 provider 列表短时间内变化多次。
- 行为：新请求的 provider 指纹与旧任务不同，立即标记旧 epoch 为 `canceled`，终止旧 mihomo 进程，启动新任务。
- 优点：只消耗最新配置需要的资源，避免旧结果晚到后覆盖新结果。
- 旧任务即使产生部分 tested 文件，也不会提交 manifest，不会影响已存在的上一版完整结果。

**排队等待（不采用）**

- 适用场景：每个中间版本都必须留下测速结果，或旧任务即将完成、取消成本高于等待。
- 行为：旧任务继续运行到结束，新任务排在其后。
- 缺点：CFW 连续更新时会积压多个过期任务，最新配置需要等待前面所有任务完成，资源占用和延迟都更高。

**最终规则**

- 同一 source、相同 fingerprint：合并，不取消。
- 同一 source、不同 fingerprint（provider 列表或测速配置变化）：取消旧任务，运行最新任务。
- 不同 source：互不取消，各自独立运行，只共享 `downloads/`。
- “排除”不作为一种独立策略；旧任务只按上述 fingerprint 规则决定合并、取消或并行。

## 11. 兼容性

- 未配置 `sources` 时，默认只有 `custom`，行为与现在一致。
- `parse.js` 非 `custom` / `flClashNode` / `jiedian` 的配置继续走 `parseData()`。
- `useTested: false` 时 method 1/2 与现有实现保持一致。
- `custom` 也使用 `outputs/custom/`，不再写无来源前缀的 `outputs/nodp`、`outputs/tested`。
- 不修改 tested YAML 的节点格式，不往节点写自定义字段。
- 不修改 `src/utils/converter.ts`。

## 12. 测试要求

- 来源解析：`custom`、`flClashNode`、`jiedian`；`jd.yaml` 合法/非法/空数组。
- 目录隔离：三来源并发写入时 tested、nodp、cache 不互相覆盖。
- method 1/2 × 三来源 × `useTested=false/true`。
- method 1 主配置优先级与缓存复用。
- method 2 file provider 生成、路径、复制/链接、模板锚点缺失兜底。
- 并发：相同请求合并、新 fingerprint 覆盖旧任务、取消后不提交、旧任务不覆盖新结果。
- 崩溃/中断：保留上一版 manifest 和 tested 文件。
- `parse.js` 路由：三个 profile 分别命中正确来源。
- 回归：现有 custom method 1/2 输出结构不变。

## 13. 实施顺序

1. 落地 `sources` 配置与来源解析层。
2. 增加 `jd.yaml` 读取与 provider 校验。
3. pipeline / CLI 增加 `--source` 和按来源输出目录。
4. 实现 tested 结果库的 single-flight、epoch、取消与 manifest。
5. `genMihomo` 接入 `source`、`useTested`、`testBeforeGenerate`。
6. `parse.js` 增加三个来源路由。
7. 补并发、取消、method 1/2 组合测试。
8. 更新 `AGENTS.md`、`README.md`、示例配置。已完成。

## 14. 已确认

1. `outputs/{source}/nodp` 与 `outputs/{source}/tested` 都按来源隔离。
2. 所有 CFW 配置输出路径都与 `{source}` 有关，不保留无来源的旧输出路径。
3. `useTested` 只有 `true` / `false`，不保留 `auto`。
4. 同一 source 的新 fingerprint 取消旧任务，不排队；相同 fingerprint 合并；不同 source 并行。
5. `testBeforeGenerate` 默认关闭；仅在 `useTested: true` 时生效。

## 15. 实现落点

- `src/sources/index.ts`：来源解析、`jd.yaml` 校验、按来源覆盖输出目录。
- `src/tester/manifest.ts`：manifest、hash、原子写入。
- `src/tester/coordinator.ts`：single-flight、epoch 取消、`.test-status.json`。
- `src/tester/index.ts`：按文件缓存、快照 staging、manifest 最后提交、扁平文件兼容同步。
- `genMihomo.js` + `mihomo-sources.js`：method 1/2 接入 `source` / `useTested` / `testBeforeGenerate`；
  `testBeforeGenerate` 同进程导入 `lib/index.mjs` 调用 `run()`，不再 spawn CLI。
- `parse.js`：`custom` / `flClashNode` / `jiedian` 路由。
- `config.yaml` / `jd.yaml`：示例来源配置。

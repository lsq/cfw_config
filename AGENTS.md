# AGENTS.md

本文件是项目的权威说明，供编码代理（和人）阅读。动手前先通读；与本文件冲突的改动，先改本文件并说明原因。

## 1. 项目目标

一个 TypeScript 库 + CLI：聚合多个来源的 Clash 节点，去重、分组，并做可用性与延迟测试。

三个阶段，每个阶段都落盘，可单独运行，也可从中间阶段恢复：

1. **download**：读取当前来源的 providers，下载到共享的 `./downloads/`。GitHub 地址通过「GitHub 代理池」加速。
2. **dedupe**：解析下载文件为 Clash 节点，全局去重，分组后写入 `./outputs/{source}/nodp/`。
3. **test**：对去重后的节点做可用性和延迟测试，写入 `./outputs/{source}/tested/`。

中间件「GitHub 代理池」：读取 `githubProxy.yaml`，从多个 API 获取 GitHub 代理前缀，合并去重，本地测延迟，按延迟升序返回。

## 2. 技术栈与约定

| 用途        | 选择                                                         |
| ----------- | ------------------------------------------------------------ |
| 运行时      | Node ≥ 18，开发环境用 20+ LTS                                |
| 包管理      | pnpm                                                         |
| 构建        | tsdown（ESM + CJS + d.ts）                                   |
| 开发运行    | tsx                                                          |
| HTTP        | 原生 `fetch` + `AbortSignal.timeout()`，不引入 undici        |
| 并发        | 自写 worker pool（`src/utils/pool.ts`），不引入 p-limit      |
| YAML        | `js-yaml`，**不要**安装 `yaml`                               |
| 配置校验    | `zod` v3（schema 依赖 v3 的 `.default({})` 语义，不要升 v4） |
| TS 数组解析 | `json5`                                                      |
| CLI         | `commander`                                                  |
| 测试        | `vitest`                                                     |

约定：

- 文件和子进程用 `node:fs`、`node:child_process`，不使用 Bun 专有 API。
- 所有网络请求必须带超时，并统一走 `fetchText`。
- 进程内重复请求去重：`fetchText` 用 `src/utils/single-flight.ts` 按「fetch 实现 + URL + timeout + headers」
  合并进行中的相同 GET；请求结束立即释放，不做长期缓存。
- 不执行从网络下载的代码（`nodes.ts` 只做文本截取 + `json5` 解析）。
- 日志统一走 `src/utils/logger.ts`，各阶段结束输出汇总（成功数、失败数、去重数）。
- 单个文件或节点失败不得中断整体流程，记录日志并在最后汇总。

常用脚本：`pnpm dev`、`pnpm build`、`pnpm test`、`pnpm typecheck`、
`pnpm check:nodp --source <id>`（检查真实 nodp 产物并输出 `nodp-check.report.json`）、
`pnpm stats:sources --source <id> [--provider <name>]`（按 provider 统计解析/去重/独有/通过率）、
`pnpm compare:l2 --source <id>`（group delay 与逐节点 delay 的 A/B 对比）。

构建说明：`pnpm build` 统一产出到 `lib/`（库入口、CLI、`src/utils/*.ts` 子入口，ESM + CJS + d.ts）。
ESM 使用 `.mjs`/`.d.mts`，CJS 使用 `.js`/`.d.ts`；构建会生成 `lib/package.json`（`"type": "commonjs"`），
因此旧的 `require('./lib/xxx')` 路径继续可用。`build`/`test` 通过 `scripts/run-with-rolldown-binding.mjs` 启动；在 Windows GNU
Node 环境下该脚本自动设置 `NAPI_RS_NATIVE_LIBRARY_PATH=@rolldown/binding-win32-<arch>-msvc`，
无需手工配置；如环境已有别处的 MSVC `.node`，可在运行前自行设置同名环境变量覆盖。
构建配置固定 `hash: false`（chunk 文件名不带内容 hash），并用 `dts.generator: 'tsc'` 生成声明，
连续两次构建的 `lib/` 文件名和文件内容保持一致，便于把 `lib/` 提交到仓库而不产生无意义 diff。

## 3. 目录结构

```
├─ package.json / pnpm-lock.yaml / tsconfig.json
├─ tsdown.config.ts / vitest.config.ts
├─ config.yaml / githubProxy.yaml / jd.yaml # 示例配置
├─ generators/flclash.mjs # flClashNode 来源的 module 包装
├─ scripts/generate-jd-from-nodes-data.mjs # nodes-data.json -> jd.yaml
├─ scripts/source-stats.mjs # 按 provider 统计节点数、独有节点和通过率
├─ scripts/compare-l2-group-vs-single.mjs # group delay / 逐节点 delay A/B 对比
├─ src/
│  ├─ types.ts       # ClashProxy 等共享类型
│  ├─ output.ts      # 写/读节点 YAML、清理旧产物
│  ├─ proxy-compat.ts # parser 与 converter 共用的 mihomo 兼容性清洗/校验
│  ├─ config/        schema.ts, load.ts
│  ├─ middleware/github-proxy/
│  │  ├─ adapters/   json.ts, ts-array.ts
│  │  ├─ types.ts    # ProxyCandidate / MergedCandidate / RankedProxy
│  │  ├─ normalize.ts   # 规范化 + mergeCandidates
│  │  ├─ cache.ts    # 源/测速结果缓存 + 跨进程锁
│  │  ├─ latency.ts
│  │  └─ index.ts    # getRankedGithubProxies()
│  ├─ downloader/    filename.ts（planDownloads）, index.ts   # URL 还原在 utils/github.ts
│  ├─ parser/        yaml.ts, share-links.ts, index.ts
│  ├─ dedupe/        key.ts, index.ts（纯函数）, stage.ts（Stage 2：读文件→去重→分组→写文件）
│  ├─ grouper/       index.ts（provider / region / type 三种策略）
│  ├─ sources/       index.ts（custom / flClashNode / jiedian 来源解析）
│  ├─ incremental/   L0-L2 增量测速；runner.ts, reader.ts, scheduler/, store/,
│  │                 output/（available 导出与 tested 适配）, test.ts
│  ├─ stats/         source.ts（provider 统计与 Markdown/JSON 报告）
│  ├─ tester/        types.ts, mihomo.ts, mihomo-binary.ts, tcp.ts, index.ts,
│  │                 cache.ts, node-cache.ts, manifest.ts, coordinator.ts
│  ├─ utils/
│  │  ├─ pool.ts, fetch.ts, single-flight.ts, logger.ts, github.ts   # 本项目自写
│  │  ├─ converter.ts                   # vendor 基础上允许本项目修复兼容性
│  │  ├─ jsyaml.ts, utils.ts            # 同上，原样
│  │  ├─ pyyaml.ts                      # 原文件
│  │  ├─ types/                         # 原样
│  │  │  ├─ types.d.ts                  # IProxyConfig、ConvertResult、ClashOutputMode 等
│  │  │  └─ yaml.d.ts                   # YAML 相关声明，内容待核对
│  │  └─ README.md                      # 标明哪些文件是复制来的、来源地址
│  ├─ pipeline.ts, cli.ts, index.ts
└─ tests/            # vitest + fixture
```

## 4. 配置

### config.yaml

```yaml
githubProxyConfig: ./githubProxy.yaml
downloadDir: ./downloads
outputDir: ./outputs
downloadUpdateInterval: 600000 # providers 下载文件复用时间（毫秒）；0 表示每次重新下载
updateInterval: 600000 # tested 快照复用时间（毫秒）；0 表示每次生成配置前都重新测

sources:
  custom:
    type: config # 使用下面 providers 数组
  flClashNode:
    type: module
    module: ./generators/flclash.mjs
    export: generateProviders
  jiedian:
    type: file
    providersFile: ./jd.yaml # 与 providers 数组同格式
    useTested: false
    testBeforeGenerate: false
  generated:
    type: module
    module: ./generators/nodes.mjs # 本地模块，相对 config.yaml 解析
    export: generateProviders # 导出的无参生成函数

providers:
  - name: fanpx
    type: yaml
    mode: normal # normal（默认） | skipTest | unused
    url:
      - https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta.yaml
      - https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta-2.yaml
  - name: xrayvip
    type: base64
    url:
      - https://www.xrayvip.com/free.txt

group:
  by: provider # provider（默认） | region | type
  # regionRules:            # 可选，覆盖或扩展内置正则
  #   HK: "香港|HK|Hong ?Kong"

test:
  engine: mihomo # mihomo | tcp
  mihomoPath: mihomo # 找不到则降级 tcp 并提示
  mihomoPaths: # 当前系统数组优先，其次 mihomoPath，最后 PATH
    windows:
      - ./downloads/mihomo.exe
    linux:
      - /usr/local/bin/mihomo
  url: https://www.gstatic.com/generate_204
  timeout: 5000
  concurrency: 50
  cacheFingerprint: true # 用 _nodp.yaml 内容 hash 判断缓存是否失效；false 时只看时间/配置
```

### githubProxy.yaml

```yaml
skipApiFailed: true # 可选，默认 true；false 时失败项也参与本地测速
updateInterval: 600000 # 可选，毫秒；JSON/ts 源结果与代理测速结果缓存时间，0 表示不缓存
cacheFile: ./githubProxy.cache.json # 可选，默认与配置文件同目录

latencyTest:
  target: https://raw.githubusercontent.com/<owner>/<repo>/main/README.md # 稳定的公开小文件；测速时自动追加 ?t=<时间戳>
  timeout: 5000
  concurrency: 20

proxies: # 可选，静态代理；与 providers 结果一起参与本地测速
  - https://gh-proxy.com
  - https://gh.dpik.top

fallback: https://gh-proxy.org # 可选，默认 null；候选为空或本轮无可用代理时返回

scheduler: # 可选，增量调度；全部有默认值
  sampleRatio: 0.1 # 未到期代理的漂移抽样比例
  fullRunEveryHours: 24 # 定期全量校准
  goneAfterDays: 7 # 超过该天数未出现的代理从缓存删除
  resultTtlHours: 12 # 排序输出时 lastOk 的保质期

guard: # 可选，误判保护
  canaryCount: 3 # 每轮强制重测的稳定代理数
  canaryFailThreshold: 0.5 # 超过则丢弃本轮所有失败记录
  retryTimeoutMs: 8000 # 稳定代理首次失败的二次确认超时；0 表示不重试

scoring:
  profile: latency

providers:
  - name: hiwiki
    type: json
    api: https://git.hiwiki.org/data/mirror-speeds.json
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok] # 默认 [ok, success]，大小写不敏感
    # latencyField: latency # API 自带延迟字段名，默认 latency
  - name: mxg
    type: json
    api: https://git.mxg.pub/api/github/list
    path: data
    urlField: url
    statusField: status
    okValues: [success]
  - name: ghproxy-next
    type: ts-array
    api: https://github.com/hubporg/ghproxy-next/blob/main/components/nodes.ts
    export: PROXY_NODES
    urlField: value # 裸域名，规范化时补 https://
```

`ghproxy-next` 没有状态字段，不受 `skipApiFailed` 影响，直接进入本地测速。

`proxies` 是可选的静态代理数组，元素为字符串（可写裸域名，规范化时补 `https://`）。
静态项排在 `providers` 的请求结果之前，一起统一去重、预过滤和本地测速；其来源固定记为
`config`，并按 `apiStatus: ok` 处理，因此不受 `skipApiFailed` 影响。与 provider 返回的
URL 重复时保留所有来源，且 `config` 来源排在前面；即使 provider 把同一 URL 标记为失败，
静态项仍然保留。

## 5. 关键设计

### 5.1 GitHub 代理中间件

- 适配器统一输出 `{ url, source, apiStatus?, apiLatency? }`。`statusField` 和 `okValues` 兼容 `ok` 与 `success` 两种状态值。
- `skipApiFailed` 优先级：函数参数 > CLI `--no-skip-api-failed` > githubProxy.yaml > 默认 `true`。
- 规范化：补 `https://`、去末尾 `/`、域名小写。以规范化后的 URL 去重，同一 URL 被多个源提供时保留所有 `source`。
- `proxies` 静态项优先加入，统一走规范化、合并去重和本地测速；非法或非 http(s) 地址按现有规则丢弃。
- 静态项来源固定为 `config`，按 `apiStatus: ok` 处理，因此始终参与本地测速；重复 URL 的来源顺序为 `config` 在前、provider 在后。
- 同一 URL 同时出现在 `proxies` 和 provider 失败项中时，静态项优先，URL 不会被 `skipApiFailed` 剔除。
- `ts-array`：找到 `export const PROXY_NODES ... =` 后用括号配对截出数组字面量，再用 `json5` 解析。元素形如 `{ label, value }`，取 `value`。
- 启动顺序：先并发请求两个 json 源，再取 `nodes.ts`。blob 链接转成 raw 链接，先直连，失败后用前两个源已得到的代理重试。
- JSON/ts 源按 `updateInterval`（毫秒）缓存成功解析结果；命中时不再请求 API，直接复用上次候选。
  同一个 `updateInterval` 也控制本地测速结果：候选集合、`target`、`expect`、`timeout` 未变且在间隔内时，
  直接复用上次排序结果，不再发测速请求。缓存默认写入配置文件同目录的 `githubProxy.cache.json`，
  可用 `cacheFile` 覆盖；`updateInterval: 0` 同时关闭两种缓存。
- 同一进程内并发调用 `getRankedGithubProxies()` 时，测速阶段用 single-flight 共享：a 正在测速时 b 加入并复用 a 的结果，
  不会重复发测速请求；该去重不依赖 `updateInterval`。
- 失败请求不写缓存；缓存过期后重新请求。静态 `proxies` 不缓存，但参与正常测速。
- 缓存写入使用 `${cacheFile}.lock` 跨进程锁：`open(..., 'wx')` 原子创建，超时等待后放弃；
  mtime 超过 10s 的锁视为崩溃残留自动清理。拿到锁后先重读磁盘并按 `at` 合并，再原子替换写入，
  因此多个进程并发 flush 不会互相覆盖条目。锁获取失败只记录 warning，不中断代理阶段。
- 本地测速只看本机实测；API 返回的 `latency` 只用于预过滤，不参与排序。超时和非 200 的剔除。
- 每轮本地测速生成一个时间片值，追加为 target 的 `t=<毫秒时间戳>` 查询参数；同一轮所有代理共用一个值，
  已有 `t` 覆盖，其他 query/hash 保留，避免代理或 CDN 命中旧缓存。
- 全部候选为空（`skipApiFailed` 过滤后）或本轮没有任何可用代理时，返回 `githubProxy.yaml` 的 `fallback`；
  `fallback` 省略或为 `null`（默认）时不兜底，返回空数组。fallback 项标记 `fallback: true`、`latency: 0`、
  `sources: ['fallback']`，**不写入 latency 缓存**，也不参与 `latencyKeyOf`。
- 代理使用方式是前缀拼接：`{proxy}/https://raw.githubusercontent.com/...`。

#### 5.1.1 增量测速与评分（缓存 v2）

代理池**不再每轮全量实测**。缓存文件从 `version: 1` 升到 `2`，新增 `proxies`（代理 URL 级持久状态）和 `meta`：

```jsonc
{
  "version": 2,
  "entries": { "<sourceKey>": { "at": 0, "items": [...] } },   // 不变
  "latency": { "<latencyKey>": { "at": 0, "proxies": [...] } }, // 不变
  "proxies": {
    "<normalizedUrl>": {
      "url": "...", "sources": [...],
      "firstSeen": 0, "lastSeen": 0, "lastTest": 0 | null, "lastOk": 0 | null,
      "testCnt": 0, "okCnt": 0, "failStreak": 0,
      "delayEwma": 0 | null, "nextTest": 0, "lastError": "..."
    }
  },
  "meta": { "lastFullAt": 0, "scoreVersion": 2 }
}
```

- 状态字段与 `incremental` 的 `NodeState` 对齐（`speedEwma` 除外，代理不测带宽）；
  `nextInterval` / `successRate` / `ewma` / `latencyConfidence` / `scoreNode` / `selectDueItems` 直接从
  `src/incremental` 复用，**不复制代码**。依赖方向是 `middleware/github-proxy` → `incremental`，无环。
- 每轮待测集合 = **到期（`nextTest <= now`）+ 未到期随机抽样 `sampleRatio` + 金丝雀**。
  成功代理 1~2h、WARM 4~6h、失败 1~2 次 6~12h、连续失败 >= 3 次指数退避 24h→48h→96h（上限 7 天），
  带 ±20% 抖动。
- **金丝雀**：从 `testCnt >= 2 && successRate >= 0.8 && failStreak === 0` 的代理里挑 `canaryCount` 个强制重测；
  失败率超过 `canaryFailThreshold` 判定本轮环境异常，**丢弃本轮所有失败记录**（只应用成功结果）。
- **失败二次确认**：`failStreak === 0 && successRate >= 0.8` 的代理首次失败时，用 `retryTimeoutMs` 再测一次。
- **TTL**：排序输出时 `lastOk` 超过 `resultTtlHours` 或 `failStreak >= 3` 的代理不输出。
- **GONE**：超过 `goneAfterDays` 未出现在候选里的代理从缓存删除；`flush` 时显式删除的条目不会被磁盘旧条目复活。
- **评分**（对齐 `scoreNode` 的 `latency` 档）：
  `score = (stability * 0.4 + delayScore(delayEwma) * latencyConfidence * 0.3) / 0.7`；
  排序为 **score 降序 → delayEwma 升序 → url 字典序**。失败不改 `delayEwma`，只降置信度。
- `updateInterval` 现在控制的是「**整轮排序结果**多久强制重算一次」：`latency` 缓存命中时直接返回上次排序
  （只刷新 `lastSeen`），未命中才走 `selectDueItems` 增量测速。`updateInterval: 0` 时无持久状态，退化为全量测速。
- **v1 → v2 迁移**：`entries` / `latency` 原样保留；`proxies` 从最后一次 `latency` 条目反推
  （`lastOk = lastTest = at`、`testCnt = okCnt = 1`、`delayEwma = latency`、`nextTest = 0` 即立即重测）。
- 新增配置（全部有默认值，旧 `githubProxy.yaml` 无需修改）：

  ```yaml
  scheduler: { sampleRatio: 0.1, fullRunEveryHours: 24, goneAfterDays: 7, resultTtlHours: 12 }
  guard: { canaryCount: 3, canaryFailThreshold: 0.5, retryTimeoutMs: 8000 }
  scoring: { profile: latency }
  ```

- `getRankedGithubProxies()` 新增 `force`（等价全量校准，忽略 `nextTest` 和 latency 缓存）和 `random`（测试注入）选项。

### 5.2 来源（sources）

- `sources.<id>.type`：`config`（`config.yaml.providers`）、`file`（`jd.yaml`）、
  `module`（本地模块导出的生成函数）。`flClashNode` 通过 `generators/flclash.mjs` 包装
  `genFlclashNode()`，不再有内置 `flclash` 类型。
- `type: module` 的 `module` 相对 `config.yaml` 所在目录解析，`export` 指定函数名。生成函数无参，
  返回与 `providers` 相同结构的非空数组，结果统一经过 `ProviderListSchema` 校验。
- `module` 只接受本地文件路径，拒绝 `http(s):`、`data:`、`file:` 等 URL；不要从配置执行远程代码。
- `jd.yaml` 由 `scripts/generate-jd-from-nodes-data.mjs` 根据 `downloads/nodes-data.json`
  的 `source_pages` 按 `repo_name` 分组生成；支持 `--html` 重新解析本地页面、`--fetch` 重新请求站点。
- `custom` 是默认来源；未配置 `sources` 或 CLI 未给 `--source` 时行为等同 `custom`。
- `useTested: true` 时 method 1/2 读取 `outputs/{source}/tested`；默认 `false`。
- `testBeforeGenerate: true` 只在 `useTested: true` 时生效：同进程动态导入 `lib/index.mjs` 并调用导出的 `run()`，
  先执行 download → dedupe → test，再生成配置。`run()` 的 test 阶段与 `pnpm dev test --source` 走同一套
  增量 L0-L2 实现，并写出 `outputs/{source}/tested` 快照；不要在 `genMihomo` 中 spawn 子进程，
  否则会丢失 single-flight 和取消语义。
- 所有 CFW 产物路径都带 `{source}`：`outputs/{source}/nodp`、`outputs/{source}/tested`、`outputs/{source}/generated`。
- `downloads/` 由所有来源共用；来源之间只隔离 nodp、tested、manifest 和生成配置。
- `parse.js` 的 `custom`、`flClashNode`、`jiedian` profile 分别路由到同名来源，其他 profile 继续走原有合并逻辑。
- 根目录 CFW 脚本依赖链（`parse.js`、`genMihomo.js`、`get_newpac.js`、`githubProxy.js`、`getFastGit.js`、
  `updateUri.js`、`mihomo-sources.js`）使用 ESM，不写 `require()` / `module.exports`。
- `genMihomo.js` 的 method 2 不再 import `githubProxy.js` 的 `getFastestProxy()`，改用
  `getMostFastProxy(configPath, options)`：同进程 dynamic import `lib/index.mjs`，调用
  `loadConfig()` + `getRankedGithubProxies()`，因此与 download 阶段共享 `githubProxy.cache.json`、
  single-flight 和评分排序。失败或无可用候选时回退 `defaultProxy`（`https://gh-proxy.org`）。
  `options.githubProxyResolver` 可注入（测试用），与 `options.testRunner` 同一套约定。
- `githubProxy.js` / `getFastGit.js` 保留文件本身（`test/` 下仍有独立脚本引用），
  但 CFW 生成链路不再依赖它们。

### 5.3 Stage 1 下载与文件名

- 输出到共享 `./downloads/`，文件名 `{name}_{URL 路径最后一段}`，去掉 query 和 hash。
- `downloadUpdateInterval`（毫秒，默认 `0`）按目标文件逐个判断：文件存在、非空且 mtime 年龄小于间隔时跳过下载，
  返回 `via: 'cache'`；过期或缺失才重新下载。
  **代理测速与文件缓存解耦**：先判定文件缓存，只有「至少有一个 GitHub 文件确实需要下载」时才调用
  `getRankedGithubProxies()`；全部命中缓存（或没有 GitHub 地址）时直接跳过代理测速。
  - `.../source/clash-meta.yaml` → `fanpx_clash-meta.yaml`
  - `https://www.xrayvip.com/free.txt` → `xrayvip_free.txt`
- `mode` 不影响 Stage 1：`normal`、`skipTest`、`unused` 的 provider 都会下载。
- 边界处理：
  - 同一 name 下远程文件名重复，追加序号：`fanpx_clash-meta.1.yaml`。
  - URL 没有文件名（以 `/` 结尾），用 `name_{序号}.txt`。
  - 文件名中的非法字符替换为 `_`。
- 已带已知代理前缀的 URL（如 `gh-proxy.com/`）先还原成原始地址，再套用测速最快的代理。文件名取自还原后的原始 URL，不受所套代理影响。
- 非 GitHub 域名直连。GitHub 地址按延迟顺序依次尝试代理，全部失败后直连兜底。
- 每个 GitHub 文件最多尝试前 8 个代理（`maxProxyAttempts`），随后直连，最后再试配置里写的原始地址；响应为空或是 HTML 页面视为失败。

### 5.4 Stage 2 解析、去重、分组

- 文件位置由 `planDownloads(config.providers)` 重新计算得到（纯函数，和 Stage 1 完全一致），**不按文件名前缀匹配**——前缀匹配在 provider 名带下划线时会串（`a` 与 `a_b`）。
- provider 的 `mode`：`normal`（默认）正常处理；`skipTest` 参与去重和分组，但 Stage 3 不测速；
  `unused` 在去重前排除，仍会下载但不占用去重 key、节点名或分组。`skipTest` 与 `normal` 重复时仍按配置顺序保留先出现者。
- `yaml` 类型：解析后依次兼容 `proxies`、`Proxy`、`payload`、嵌套 `proxy-providers.*.proxies/payload` 和根数组。YAML 解析失败时回退到分享链接适配层（5.4）。
- `base64` 类型：走分享链接适配层（5.4）；内容实际是 Clash YAML 时直接走 YAML 解析。
- 解析时统一把 `http-opts.path` 和 `http-opts.headers` 的值规范化为数组；部分订阅和 `converter` 会输出字符串，
  直接交给 mihomo 会报 `http-opts.path is not a slice` 并导致整批测速降级为 TCP。
- 解析时丢弃 mihomo 必填字段缺失的节点：`ss`/`ssr`/`trojan`/`hysteria2`/`anytls` 缺 `password`，
  `vmess`/`vless` 缺 `uuid`；`ss` 的 `cipher` 不能为空或 `auto`；`hysteria`/`hysteria2` 设置 `obfs`
  时必须同时提供 `obfs-password`。日志记录数量和前几个示例。`vmess` 缺少 `alterId` 时补 `0`。
- 去重 key：

  ```
  type | server(小写) | port | (password 或 uuid) | ws-path(有则加入)
  ```

  - vmess、vless 取 `uuid`；trojan、ss、hysteria2 取 `password`；tuic 取 `uuid` + `password`；缺失则留空。
  - ws path 取自 `ws-opts.path`。其他传输方式（xhttp、h2、grpc）也计入 key。

- 全局去重，保留首次出现的节点。顺序为 config 中 provider 的顺序，再按 url 顺序。同一节点同时出现在多个 provider，只保留在先出现的 provider 的文件里。
- 重名但 key 不同的节点加后缀 `-2`、`-3`，保证全局 name 唯一。
- 去重和重名处理都在分组之前完成。
- 分组后额外写 `outputs/{source}/nodp/.nodp-meta.json`，记录每个分组文件内「节点 name → provider」。节点 YAML 本身不增加自定义字段；
  `group.by: region/type` 时 Stage 3 依赖该元数据识别 `skipTest` 节点。
- 分组（`group.by`）：
  - `provider`（默认）：节点归属首次出现它的 provider，输出 `{name}_nodp.yaml`。
  - `region`：对节点名做正则匹配，内置 HK、TW、JP、SG、US、KR、UK，未匹配归入 `other`，可用 `regionRules` 扩展。输出 `HK_nodp.yaml` 等。
  - `type`：按 `type` 字段，输出 `vmess_nodp.yaml` 等。
- 节点内部带来源 provider 标记，写文件时必须剔除。
- 写出前清理 `outputs/{source}/nodp/` 下旧的 `*_nodp.yaml`，避免切换分组方式后残留过期文件。
- YAML 解析使用 `js-yaml` 的 `json: true`：订阅文件常有重复 key，默认会整个文件解析失败。

### 5.5 分享链接适配层 `parser/share-links.ts`

对接 `src/utils/converter.ts` 的 `linkToClash`(若其他函数可用，直接用其他函数)：

- 签名是 `linkToClash(links: string[], mode)`，入参是**字符串数组**。适配层按 `\r?\n` 拆行后传入。整段 base64 订阅由函数内部拼接、去空白、解码，所以按行传入即可。
- 调用 `linkToClash` 前先用 `tryDecodeBase64SubscriptionLinks` 预解码；成功时把解码后的链接数组传给它，避免把 base64 行误算成「不支持的链接」。
- 使用 `mode='proxies'`，返回 `{ success, data }`，`data` 是 YAML 文本。适配层用 `js-yaml` 解析后取 `proxies`。
- 支持协议：ss、ssr、vmess、vless、trojan、anytls、hysteria、hysteria2、tuic、wireguard、http、socks5。
- 遇到不认识的协议头，函数会对每行 `console.error`。适配层调用期间临时静音，改为统计「跳过 N 行不支持的链接」。
- `success: false` 时返回空数组并记录日志，不抛错。
- 兜底：base64 类型文件内容若其实是 Clash YAML（含 `proxies:`），直接走 yaml 解析。
- `src/utils/converter.ts` 基于 vendor 版本，但允许在本项目内修复兼容性问题；`http-opts.path` /
  `http-opts.headers` 已按 mihomo 要求输出数组，合法 host 不再触发 JSON 解析告警；缺少
  `cipher/password` 的 `ss://` 链接会抛错，由分享链接适配层计为跳过。
- `src/proxy-compat.ts` 是 parser 与 converter 共用的唯一兼容层：补 `vmess.alterId`、迁移浏览器
  `fingerprint` 到 `client-fingerprint`、解码 SS2022 key、校验必填字段与 `hysteria/hysteria2.obfs-password`、
  规范化 `http-opts`。`converter.generateClashNode` 在输出前调用同一套逻辑，非法节点直接跳过并 `console.error`，
  避免 converter 产物与 YAML 解析路径行为不一致。
- converter.ts 里这些类型没有 import 语句，很可能是全局（ambient）声明。因此 `tsconfig.json` 的 `include` 必须覆盖 `src/utils/types/**/*`，tsdown 生成 d.ts 时也要确认能解析到。
- `src/utils/` 里同时有自写文件（`pool.ts`、`fetch.ts`、`logger.ts`）和原有文件，并在 `src/utils/README.md` 列出清单，避免日后误改。

### 5.6 Stage 3 可用性与延迟测试

- `pnpm dev test --source <id>`、`run()` 的 test 阶段、`testBeforeGenerate: true` 共用同一入口
  `runIncrementalTest()`：读取 `outputs/{source}/nodp/*_nodp.yaml`，执行 L0 → L1 → L2，再写
  `outputs/{source}/tested` 兼容快照。旧 `testProxies` 仍保留为底层实现/兼容 API，但不再是 CLI 默认路径。
- L0 只做零成本静态过滤：字段缺失、端口非法、不支持的 type、IP 字面量的内网/保留地址；域名一律放行，
  不做本机 DNS。带 `dialer-proxy` 的链式节点不按私网 IP 剔除。
- L1 由 `incremental.l1.mode` 控制：`off` 直接进 L2；`advisory` 失败节点仍进 L2，只影响排序；
  `strict` 失败节点淘汰。UDP 协议跳过 L1。
- L2 默认 mihomo：优先 `GET /group/{name}/delay`；group 模式单批节点数不超过 `incremental.l2.concurrency`，
  避免一次向 mihomo 塞入过多节点。`groupDelayFallback: true`（默认）时，group 失败/缺失或整批超时的节点
  再用 `GET /proxies/{name}/delay` 逐节点确认；全部确认失败才记失败。找不到内核或 mihomo 启动失败时降级 TCP。
- L2 临时配置启用 `unified-delay`、`ipv6`，并使用 `incremental.l2.dns` 专用 DNS，不继承 `fix.dns`，
  也不依赖本机系统 DNS。URL/超时/并发/实例数/批大小均由 `incremental.l2` 控制。
- 内核选择顺序：当前平台的 `test.mihomoPaths.windows` / `test.mihomoPaths.linux` 数组按顺序尝试；
  都不可用时回退 `test.mihomoPath`；再不可用时在系统 PATH 中查找 `mihomo`。
- tested 适配层把增量状态写成与旧 CFW 调用链兼容的格式：每个 `{key}_nodp.yaml` 输出一个
  `{key}_tested.yaml`，节点集合与 `incremental/available/available.yaml` 保持一致
  （`lastOk` 在 `resultTtlHours` 内且 `failStreak < 3`），文件内按 `delayEwma` 升序排列。
- `mode: skipTest` 的节点不进入 L0/L1/L2，直接作为结果保留；纯 `skipTest` 文件保持原顺序，
  混合文件先输出测速成功节点，再按原顺序追加 bypass 节点。`mode: unused` 不参与去重、测速和输出。
- 每次真正写入 tested 时先写独立 `.snapshots/{epoch}-{time}` 目录，全部完成后最后原子提交
  `tested/.manifest.json`；取消或失败不提交 manifest，并清理本次 staging snapshot。
- manifest 记录文件相对路径、sha256、report sha256、来源、epoch、provider hash 和 test hash，
  与 `mihomo-sources.js` / `genMihomo.js` 的读取校验保持一致。扁平 `{key}_tested.yaml` 与
  `{key}_tested.report.json` 在 manifest 提交后同步；已删除的 `_nodp.yaml` 对应产物会清理。
- 延迟、引擎、失败原因、bypass 标记写入同名 report。bypass 使用 `ok: true`、`bypassed: true`、
  `bypassReason: 'provider skipTest'`；它与 TCP 无法测试 UDP 节点的 `skipped` 不是同一概念。
- report 的每个结果包含 `fp`、`provider`、`mode`、`available`、`score`、`latencyConfidence`
  及精简 `state`（`lastTest`、`lastOk`、`failStreak`、`delayEwma`、`nextTest`、`lastError`），
  可直接与 `incremental/available/available.json` 按 `fp` 对比。
- 每次写 tested 同时生成 `tested/incremental-comparison.json`：记录 available 数量、
  tested 命中数、`missingFromTested`、`extraInTested` 和每个 nodp 文件的汇总，作为两套结果的对账文件。
- CLI `--engine` 覆盖请求引擎；`--concurrency <n>` / `--timeout <ms>` 分别覆盖本次
  `incremental.l2.concurrency` / `incremental.l2.timeoutMs`，必须为正整数。
- `--force` 对增量调度等价于全量校准：忽略 `nextTest`，所有节点重新进入本轮漏斗；它只影响 Stage 3。
- 同一来源相同 fingerprint 的并发请求由 `src/tester/coordinator.ts` 合并；不同 fingerprint 取消旧任务，
  不排队。不同来源并行。增量缓存目录另用 `.lock` 做跨进程单写者保护；锁持有期间按 `staleMs/3`
  刷新 mtime（心跳），长测速不会被其他进程误判为残留后抢占。锁等待超时抛 `StoreLockTimeoutError`
  （`code: ELOCKTIMEOUT`）；`genMihomo` 的 `testBeforeGenerate` 遇到该错误且已有同 source 的 tested
  快照时记录 warning 并复用旧快照，只有完全没有可用快照时才失败。
- `outputs/{source}/.test-status.json` 记录 `running | succeeded | failed | canceled`、epoch 和错误信息。
- 节点复测节奏由增量调度器决定（`nextTest`、`sampleRatio`、`fullRunEveryHours`）；`updateInterval`
  用于 CFW 读取 tested 快照时的新鲜度判断，缓存未过期时 `genMihomo` 不再触发重新测速。
- TCP 引擎无法测试 UDP 协议（hysteria、hysteria2、tuic、wireguard）：这类节点标记 `skipped`，
  不进入 tested 文件，只在 report 里记录。

## 6. 产物布局

```
./downloads/
  fanpx_clash-meta.yaml
  fanpx_clash-meta-2.yaml
  xrayvip_free.txt
./outputs/custom/
  nodp/     fanpx_nodp.yaml, xrayvip_nodp.yaml, .nodp-meta.json
  tested/   fanpx_tested.yaml, fanpx_tested.report.json,
            .manifest.json, .snapshots/..., incremental-comparison.json
  incremental/ available/available.yaml, available.json, summary.json,
               nodes.json, state.json, drift.json, meta.json
  generated/mihomo.yaml
./outputs/flClashNode/      # 同上，按来源隔离
./outputs/jiedian/          # 同上，按来源隔离
```

## 7. 对外 API 与 CLI

```ts
import {
  run,
  getRankedGithubProxies,
  downloadProviders,
  dedupeProviders,
  testProxies,
  runIncremental,
  runIncrementalTest,
  loadConfig,
  resolveProviderSource,
} from 'your-lib';

await run({ config: './config.yaml' });
await run({ config: './config.yaml', source: 'jiedian' });
await run({ config: './config.yaml', stage: 'dedupe' }); // 只跑这一阶段：download | dedupe | test
await run({ config: './config.yaml', from: 'dedupe' }); // 从这一阶段跑到结束
await run({ config: './config.yaml', force: true }); // 只强制重测 Stage 3
await run({ config: './config.yaml', concurrency: 100, timeout: 8000 });
await testProxies(config, { force: true });
await runIncremental({ config: './config.yaml', source: 'jiedian' });
const resolved = await resolveProviderSource(
  await loadConfig('./config.yaml'),
  'jiedian'
);
await runIncrementalTest({
  config: resolved.config,
  source: 'jiedian',
  force: true,
}); // 写 tested 快照

const report = parseClashYamlReport(text);
// report.proxies 是清洗后的节点，report.invalid 是被丢弃节点及原因

const proxies = await getRankedGithubProxies('./githubProxy.yaml', {
  skipApiFailed: false,
});
// → [{ url: 'https://gh.dpik.top', latency: 120, source: 'ghproxy-next' }, ...]
```

```
your-lib run [--config ./config.yaml] [--source custom|flClashNode|jiedian] [--from <stage>] [--no-skip-api-failed] [--group-by region|type] [--engine mihomo|tcp] [--concurrency <n>] [--timeout <ms>] [--force]
your-lib download | dedupe | test [--source <id>]
your-lib test [--engine mihomo|tcp] [--concurrency <n>] [--timeout <ms>] [--force]
your-lib incremental [--source <id>] [--dir <path>] [--store-dir <path>] [--out <path>] [--limit <n>] [--full|--force] [--sample-ratio <n>] [--json]
your-lib proxy      # 只输出排序后的 GitHub 代理
```

## 8. 实施顺序

1. 初始化项目：pnpm、tsconfig、tsdown、vitest、目录骨架。
2. 配置层：zod schema 和加载。
3. 中间件：json 和 ts-array 适配器、规范化、本地测速，附 fixture 测试。
4. 写 `share-links` 适配层，核对 `generateClashNode` 的输出格式。
5. 下载器：URL 还原、文件命名、代理轮换。
6. 解析、去重、分组，附测试。
7. 测速：mihomo 和 TCP 降级。
8. pipeline、CLI、README。

## 9. 测试要求

- 适配器、规范化、文件命名、去重 key、重名后缀、分组都要有 vitest 单测，使用本地 fixture，不依赖外网。
- `http-opts` 规范化要覆盖：converter 生成的 vmess/vless http 节点、字符串 `path`/`headers` 转数组、
  空 `path` 回退 `/`、Stage 3 写内核配置前已规范化。
- converter 与 parser 的兼容行为要一致：converter 输出前同样校验必填字段、迁移浏览器指纹、
  跳过缺 `obfs-password` 的 hysteria/hysteria2、跳过 `cipher: auto` 的 ss。
- 必填字段过滤要覆盖：`ss`/`trojan` 缺 `password`、`ss` 的 `cipher: auto`、`vmess`/`vless` 缺 `uuid`、
  `hysteria`/`hysteria2` 有 `obfs` 但缺 `obfs-password`、匿名 `http`/`socks5` 保留、
  `vmess` 的 `alterId` 默认 `0`、Stage 3 读取旧 `nodp` 时同样过滤。
- JSON/ts 源缓存要覆盖：间隔内复用、到期重新请求、持久化重新加载、`updateInterval: 0` 关闭。
- 测速结果缓存要覆盖：间隔内复用、到期重新测速；同进程并发调用只执行一次测速。
- 下载文件缓存要覆盖：未过期跳过、过期重下、只跳过单个新鲜文件、`downloadUpdateInterval: 0` 总是下载。
- Stage 3 文件缓存要覆盖：按 key 独立命中、只测未命中文件、fingerprint 开关、过期/配置变化/产物缺失失效、
  `force` 强制重测、删除 nodp 后清理产物与缓存、损坏缓存恢复。
- Stage 3 节点级缓存要覆盖：文件新增节点时只测新增节点、单节点配置变化只重测该节点、
  文件超时/产物缺失/引擎变化时不复用节点缓存、`force` 同时绕过两级缓存、
  `test.url`/`timeout` 变化清空节点缓存、mihomo 路径变化不使缓存失效、节点 key 与去重 key 一致。
- Stage 3 增量对接要覆盖：`runIncrementalTest` 写出的 manifest 可被 `readTestedSnapshot` 读取、
  `skipTest` 节点不进入 L2 但在 tested 中按 bypass 保留、到期节点复用缓存仍会写 tested、
  `pnpm dev test --source` 与 `parse.js`/`genMihomo.js` 使用同一份结果。
- CLI 覆盖要覆盖：`--concurrency` / `--timeout` 生效、非正整数被拒绝、覆盖值写入日志和 report。
- provider mode 要覆盖：默认 `normal`、`unused` 仍下载但排除去重/分组/测速、`skipTest` 直接输出、
  混合文件输出顺序、全部 skipTest 时不启动内核、mode 变化使缓存失效。
- Stage 3 single-flight 要覆盖：相同请求并发只执行一次、共享结果、结束后释放。
- 缓存并发写入要覆盖：两个实例并发 flush 保留双方条目、旧锁自动恢复、锁超时不影响代理结果。
- 进程内重复下载要覆盖：并发相同请求只调用一次 fetch、结束后再次请求会重新发起、不同 URL/headers/fetch 实现不共享；
  下载阶段两个 provider 指向同一 URL 时只下载一次、各自落盘。
- GitHub 代理本地测速要覆盖 `t` 时间片参数：同一轮共用、已有 `t` 覆盖、其他 query/hash 保留。
- `proxies` 静态数组至少覆盖：省略时默认为空、与 provider 结果一起测速、与 provider 重复时 `config` 来源在前、非法地址被丢弃、`skipApiFailed` 不影响静态项（包括与失败 provider 重复的情况）。
- 去重测试至少覆盖：跨 provider 重复只保留先出现者；ws path 不同视为不同节点；同名不同 key 加后缀。
- 文件命名测试至少覆盖：重名序号、无文件名 URL、非法字符、带 query 的 URL。
- 涉及网络和 mihomo 的部分用可注入的 fetch / spawn 做 mock。
- mihomo 二进制选择要覆盖：Windows/Linux 数组优先、mihomoPath 回退、PATH 回退、去重。
- mihomo 执行要覆盖：启动失败、`proxy N:` 非法节点剔除重试、启动超时 SIGKILL 与临时目录清理、Stage 3 TCP 降级。
- L2 group delay 要覆盖：批次上限对齐 concurrency、部分失败逐节点补测、整批超时逐节点补测、关闭 fallback 后保留整批失败。
- 来源要覆盖：`custom` / `flClashNode` / `jiedian`、`jd.yaml` 合法/非法/空数组、输出目录隔离。
- 源统计要覆盖：源内去重、全局保留、独有节点、通过率、指定 provider 明细、下载不完整时独有数量为 null。
- tested manifest 要覆盖：读写、hash、原子提交、全部缓存命中不刷新 `generatedAt`、取消不覆盖上一版快照。
- 调度要覆盖：相同 fingerprint 合并、不同 fingerprint 取消旧任务、不同 source 并行、取消状态落盘。
- 生成器要覆盖：method 1/2 × 三来源 × `useTested`、共享/覆盖主配置、method 2 file provider。

## 10. 待核对事项

- `generateClashNode` 的输出格式（converter.ts 约第 1000 行之后），确认 `js-yaml` 解析方式。
- `types.d.ts` 是否为全局（ambient）声明，`yaml.d.ts` 里声明了什么（例如 `declare module` 某个 YAML 包，或 `js-yaml` 的补充类型）；据此确认 tsconfig 的 `include` 和是否需要额外安装 `@types/js-yaml`。
- `jsyaml.ts`、`utils.ts` 是否还依赖其他文件（如 `punycode` 包），有则补充依赖。
- `nodes.ts` 数组元素字段目前按 `{ label, value }` 处理，实现时对照真实文件再确认一次。

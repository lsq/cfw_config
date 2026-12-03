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

| 用途 | 选择 |
|---|---|
| 运行时 | Node ≥ 18，开发环境用 20+ LTS |
| 包管理 | pnpm |
| 构建 | tsdown（ESM + CJS + d.ts） |
| 开发运行 | tsx |
| HTTP | 原生 `fetch` + `AbortSignal.timeout()`，不引入 undici |
| 并发 | 自写 worker pool（`src/utils/pool.ts`），不引入 p-limit |
| YAML | `js-yaml`，**不要**安装 `yaml` |
| 配置校验 | `zod` v3（schema 依赖 v3 的 `.default({})` 语义，不要升 v4） |
| TS 数组解析 | `json5` |
| CLI | `commander` |
| 测试 | `vitest` |

约定：
- 文件和子进程用 `node:fs`、`node:child_process`，不使用 Bun 专有 API。
- 所有网络请求必须带超时，并统一走 `fetchText`。
- 进程内重复请求去重：`fetchText` 用 `src/utils/single-flight.ts` 按「fetch 实现 + URL + timeout + headers」
  合并进行中的相同 GET；请求结束立即释放，不做长期缓存。
- 不执行从网络下载的代码（`nodes.ts` 只做文本截取 + `json5` 解析）。
- 日志统一走 `src/utils/logger.ts`，各阶段结束输出汇总（成功数、失败数、去重数）。
- 单个文件或节点失败不得中断整体流程，记录日志并在最后汇总。

常用脚本：`pnpm dev`、`pnpm build`、`pnpm test`、`pnpm typecheck`。

构建说明：`pnpm build` 统一产出到 `lib/`（库入口、CLI、`src/utils/*.ts` 子入口，ESM + CJS + d.ts）。
ESM 使用 `.mjs`/`.d.mts`，CJS 使用 `.js`/`.d.ts`；构建会生成 `lib/package.json`（`"type": "commonjs"`），
因此旧的 `require('./lib/xxx')` 路径继续可用。`build`/`test` 通过 `scripts/run-with-rolldown-binding.mjs` 启动；在 Windows GNU
Node 环境下该脚本自动设置 `NAPI_RS_NATIVE_LIBRARY_PATH=@rolldown/binding-win32-<arch>-msvc`，
无需手工配置；如环境已有别处的 MSVC `.node`，可在运行前自行设置同名环境变量覆盖。

## 3. 目录结构

```
├─ package.json / pnpm-lock.yaml / tsconfig.json
├─ tsdown.config.ts / vitest.config.ts
├─ config.yaml / githubProxy.yaml / jd.yaml # 示例配置
├─ src/
│  ├─ types.ts       # ClashProxy 等共享类型
│  ├─ output.ts      # 写/读节点 YAML、清理旧产物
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
│  ├─ tester/        types.ts, mihomo.ts, mihomo-binary.ts, tcp.ts, index.ts,
│  │                 manifest.ts, coordinator.ts
│  ├─ utils/
│  │  ├─ pool.ts, fetch.ts, single-flight.ts, logger.ts, github.ts   # 本项目自写
│  │  ├─ converter.ts                   # 原样，不要修改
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
downloadUpdateInterval: 600000   # providers 下载文件复用时间（毫秒）；0 表示每次重新下载
updateInterval: 600000           # Stage 3 节点测速结果复用时间（毫秒）；0 表示每次都测

sources:
  custom:
    type: config               # 使用下面 providers 数组
  flClashNode:
    type: flclash              # 使用 genFlclashNode()
  jiedian:
    type: file
    providersFile: ./jd.yaml   # 与 providers 数组同格式
    useTested: false
    testBeforeGenerate: false

providers:
  - name: fanpx
    type: yaml
    mode: normal              # normal（默认） | skipTest | unused
    url:
      - https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta.yaml
      - https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta-2.yaml
  - name: xrayvip
    type: base64
    url:
      - https://www.xrayvip.com/free.txt

group:
  by: provider              # provider（默认） | region | type
  # regionRules:            # 可选，覆盖或扩展内置正则
  #   HK: "香港|HK|Hong ?Kong"

test:
  engine: mihomo            # mihomo | tcp
  mihomoPath: mihomo        # 找不到则降级 tcp 并提示
  mihomoPaths:              # 当前系统数组优先，其次 mihomoPath，最后 PATH
    windows:
      - ./downloads/mihomo.exe
    linux:
      - /usr/local/bin/mihomo
  url: https://www.gstatic.com/generate_204
  timeout: 5000
  concurrency: 50
  cacheFingerprint: true   # 用 _nodp.yaml 内容 hash 判断缓存是否失效；false 时只看时间/配置
```

### githubProxy.yaml

```yaml
skipApiFailed: true         # 可选，默认 true；false 时失败项也参与本地测速
updateInterval: 600000      # 可选，毫秒；JSON/ts 源结果与代理测速结果缓存时间，0 表示不缓存
cacheFile: ./githubProxy.cache.json  # 可选，默认与配置文件同目录

latencyTest:
  target: https://raw.githubusercontent.com/<owner>/<repo>/main/README.md   # 稳定的公开小文件；测速时自动追加 ?t=<时间戳>
  timeout: 5000
  concurrency: 20

proxies:                    # 可选，静态代理；与 providers 结果一起参与本地测速
  - https://gh-proxy.com
  - https://gh.dpik.top

providers:
  - name: hiwiki
    type: json
    api: https://git.hiwiki.org/data/mirror-speeds.json
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok]          # 默认 [ok, success]，大小写不敏感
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
    urlField: value         # 裸域名，规范化时补 https://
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
- 全部失败返回固定的`https://gh-proxy.org`
- 代理使用方式是前缀拼接：`{proxy}/https://raw.githubusercontent.com/...`。

### 5.2 来源（sources）

- `sources.<id>.type`：`config`（`config.yaml.providers`）、`flclash`（`genFlclashNode()`）、`file`（`jd.yaml`）。
- `custom` 是默认来源；未配置 `sources` 或 CLI 未给 `--source` 时行为等同 `custom`。
- `useTested: true` 时 method 1/2 读取 `outputs/{source}/tested`；默认 `false`。
- `testBeforeGenerate: true` 只在 `useTested: true` 时生效：同进程动态导入 `lib/index.mjs` 并调用导出的 `run()`，
  先执行 download → dedupe → test，再生成配置。不要在 `genMihomo` 中 spawn 子进程，否则会丢失 single-flight 和取消语义。
- 所有 CFW 产物路径都带 `{source}`：`outputs/{source}/nodp`、`outputs/{source}/tested`、`outputs/{source}/generated`。
- `downloads/` 由所有来源共用；来源之间只隔离 nodp、tested、manifest 和生成配置。
- `parse.js` 的 `custom`、`flClashNode`、`jiedian` profile 分别路由到同名来源，其他 profile 继续走原有合并逻辑。

### 5.3 Stage 1 下载与文件名

- 输出到共享 `./downloads/`，文件名 `{name}_{URL 路径最后一段}`，去掉 query 和 hash。
- `downloadUpdateInterval`（毫秒，默认 `0`）按目标文件逐个判断：文件存在、非空且 mtime 年龄小于间隔时跳过下载，
  返回 `via: 'cache'`；过期或缺失才重新下载。该设置只影响下载文件，仍会执行 GitHub 代理测速。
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
- `src/utils/converter.ts` 保持原样不改。
- converter.ts 里这些类型没有 import 语句，很可能是全局（ambient）声明。因此 `tsconfig.json` 的 `include` 必须覆盖 `src/utils/types/**/*`，tsdown 生成 d.ts 时也要确认能解析到。
- `src/utils/` 里同时有自写文件（`pool.ts`、`fetch.ts`、`logger.ts`）和原有文件，并在 `src/utils/README.md` 列出清单，避免日后误改。

### 5.6 Stage 3 可用性与延迟测试

- 默认 mihomo：生成临时配置启动内核，调用 `/proxies/{name}/delay`，并发测试，结束后关闭进程（含异常退出路径）。
- 临时配置启用 `ipv6: true`，IPv4 与 IPv6 节点（含仅能解析出 AAAA 的域名）一起参与测速。
- 内核由使用者自行安装，库不自动下载。找不到内核时降级为 TCP 探测（只能判断端口是否通），日志明确提示并标注 `engine: tcp`。
- 内核选择顺序：当前平台的 `test.mihomoPaths.windows` / `test.mihomoPaths.linux` 数组按顺序尝试；
  都不可用时回退 `test.mihomoPath`；再不可用时在系统 PATH 中查找 `mihomo`。含路径分隔符的候选按配置文件目录解析。
- 每个 `{key}_nodp.yaml` 输出一个 `{key}_tested.yaml`：剔除不可用节点，按延迟升序排列，YAML 内容保持干净，**不要往节点里写自定义字段**（避免 Clash 内核对未知字段报错）。
- 每次真正测速写入独立的 `.snapshots/{epoch}-{time}` 目录；所有文件完成后最后原子提交 `tested/.manifest.json`。
  manifest 记录文件相对路径、sha256、report sha256、来源、epoch、provider/测试配置 hash。
- 取消或失败不提交 manifest，并删除本次 staging snapshot；上一版 tested、manifest 和扁平文件保持可用。
- 同一来源相同 fingerprint 的并发请求合并；不同 fingerprint 取消旧任务，不排队。不同来源并行。
- `outputs/{source}/.test-status.json` 记录 `idle | running | succeeded | failed | canceled`、epoch 和错误信息。
- 扁平 `{key}_tested.yaml` / `{key}_tested.report.json` 在 manifest 提交后同步，供旧脚本继续读取。
- `mode: skipTest` 的节点不进入 mihomo/TCP 测速，直接作为结果保留。纯 `skipTest` 文件保持原顺序；
  混合文件先输出测速成功节点（按延迟升序），再按原顺序追加 bypass 节点。
- 延迟、引擎、失败原因写入同名 `{key}_tested.report.json`。
- report 对 bypass 节点使用 `ok: true`、`bypassed: true`、`bypassReason: 'provider skipTest'`，并输出
  `tested`、`bypassed` 数量；不要把它与 TCP 引擎无法测试 UDP 节点的 `skipped` 混用。
- 每轮测速开始时用结构化日志输出有效配置；同内容写入每个 report 的 `config` 字段，包括请求/实际引擎、URL、超时、并发、IPv6、缓存参数、是否强制和实际 mihomo 路径。不得记录 secret、节点密码等凭据。
- 缓存按 `{key}_nodp.yaml` 独立判断，元数据写在 `outputs/{source}/tested/.test-cache.json`：
  每个 key 保存 `at`、请求/实际引擎、`test.url`、`test.timeout`、测试配置 hash、可选 fingerprint、节点数与可用数。
- 命中条件：`updateInterval > 0`、未过期、请求引擎/URL/timeout 一致、tested 与 report 产物存在；
  provider mode 指纹一致；`test.cacheFingerprint: true` 时还要求 `_nodp.yaml` 内容 hash 一致。
- 只把未命中文件的节点合在一起测一次（去重后 name 全局唯一），临时配置里节点改名为 `p0、p1…`。
  已命中的文件保留原结果，不参与本次测速；因此同一次 summary 里可能同时存在 mihomo 和 tcp 缓存文件。
- 同一进程内，对相同输出目录、有效测速配置、`force`、`_nodp.yaml` 文件签名和注入依赖的并发调用，使用
  `src/utils/single-flight.ts` 共享同一个 Promise；任务结束或失败后释放。只做进程内复用，不提供跨进程锁。
- `testProxies(..., { force: true })` / CLI `--force` 忽略并重建全部测速缓存；只影响 Stage 3。
- 已删除的 `_nodp.yaml` 对应 tested 产物和缓存条目会自动清理。
- mihomo 因个别节点配置非法启动失败时，按报错里的 `proxy N:` 剔除该节点后重试（最多 50 次）；仍失败则整体降级为 TCP。
- TCP 引擎无法测试 UDP 协议（hysteria、hysteria2、tuic、wireguard）：这类节点标记 `skipped`，不进入 tested 文件，只在 report 里记录，日志给出数量。

## 6. 产物布局

```
./downloads/
  fanpx_clash-meta.yaml
  fanpx_clash-meta-2.yaml
  xrayvip_free.txt
./outputs/custom/
  nodp/     fanpx_nodp.yaml, xrayvip_nodp.yaml, .nodp-meta.json
  tested/   fanpx_tested.yaml, fanpx_tested.report.json, .test-cache.json,
            .manifest.json, .snapshots/...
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
} from 'your-lib';

await run({ config: './config.yaml' });
await run({ config: './config.yaml', source: 'jiedian' });
await run({ config: './config.yaml', stage: 'dedupe' });   // 只跑这一阶段：download | dedupe | test
await run({ config: './config.yaml', from: 'dedupe' });    // 从这一阶段跑到结束
await run({ config: './config.yaml', force: true });       // 只强制重测 Stage 3
await testProxies(config, { force: true });

const proxies = await getRankedGithubProxies('./githubProxy.yaml', {
  skipApiFailed: false,
});
// → [{ url: 'https://gh.dpik.top', latency: 120, source: 'ghproxy-next' }, ...]
```

```
your-lib run [--config ./config.yaml] [--source custom|flClashNode|jiedian] [--from <stage>] [--no-skip-api-failed] [--group-by region|type] [--engine mihomo|tcp] [--force]
your-lib download | dedupe | test [--source <id>]
your-lib test --force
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
- JSON/ts 源缓存要覆盖：间隔内复用、到期重新请求、持久化重新加载、`updateInterval: 0` 关闭。
- 测速结果缓存要覆盖：间隔内复用、到期重新测速；同进程并发调用只执行一次测速。
- 下载文件缓存要覆盖：未过期跳过、过期重下、只跳过单个新鲜文件、`downloadUpdateInterval: 0` 总是下载。
- Stage 3 文件缓存要覆盖：按 key 独立命中、只测未命中文件、fingerprint 开关、过期/配置变化/产物缺失失效、
  `force` 强制重测、删除 nodp 后清理产物与缓存、损坏缓存恢复。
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
- 来源要覆盖：`custom` / `flClashNode` / `jiedian`、`jd.yaml` 合法/非法/空数组、输出目录隔离。
- tested manifest 要覆盖：读写、hash、原子提交、全部缓存命中不刷新 `generatedAt`、取消不覆盖上一版快照。
- 调度要覆盖：相同 fingerprint 合并、不同 fingerprint 取消旧任务、不同 source 并行、取消状态落盘。
- 生成器要覆盖：method 1/2 × 三来源 × `useTested`、共享/覆盖主配置、method 2 file provider。

## 10. 待核对事项

- `generateClashNode` 的输出格式（converter.ts 约第 1000 行之后），确认 `js-yaml` 解析方式。
- `types.d.ts` 是否为全局（ambient）声明，`yaml.d.ts` 里声明了什么（例如 `declare module` 某个 YAML 包，或 `js-yaml` 的补充类型）；据此确认 tsconfig 的 `include` 和是否需要额外安装 `@types/js-yaml`。
- `jsyaml.ts`、`utils.ts` 是否还依赖其他文件（如 `punycode` 包），有则补充依赖。
- `nodes.ts` 数组元素字段目前按 `{ label, value }` 处理，实现时对照真实文件再确认一次。

# AGENTS.md

本文件是项目的权威说明，供编码代理（和人）阅读。动手前先通读；与本文件冲突的改动，先改本文件并说明原因。

## 1. 项目目标

一个 TypeScript 库 + CLI：聚合多个来源的 Clash 节点，去重、分组，并做可用性与延迟测试。

三个阶段，每个阶段都落盘，可单独运行，也可从中间阶段恢复：

1. **download**：读取 `config.yaml` 的 `providers[].url`，下载到 `./download/`。GitHub 地址通过「GitHub 代理池」加速。
2. **dedupe**：解析下载文件为 Clash 节点，全局去重，分组后写入 `./output/nodp/`。
3. **test**：对去重后的节点做可用性和延迟测试，写入 `./output/tested/`。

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
| 配置校验 | `zod` |
| TS 数组解析 | `json5` |
| CLI | `commander` |
| 测试 | `vitest` |

约定：
- 文件和子进程用 `node:fs`、`node:child_process`，不使用 Bun 专有 API。
- 所有网络请求必须带超时。
- 不执行从网络下载的代码（`nodes.ts` 只做文本截取 + `json5` 解析）。
- 日志统一走 `src/utils/logger.ts`，各阶段结束输出汇总（成功数、失败数、去重数）。
- 单个文件或节点失败不得中断整体流程，记录日志并在最后汇总。

常用脚本：`pnpm dev`、`pnpm build`、`pnpm test`、`pnpm typecheck`。

## 3. 目录结构

```
├─ package.json / pnpm-lock.yaml / tsconfig.json
├─ tsdown.config.ts / vitest.config.ts
├─ config.yaml / githubProxy.yaml          # 示例配置
├─ src/
│  ├─ config/        schema.ts, load.ts
│  ├─ middleware/github-proxy/
│  │  ├─ adapters/   json.ts, ts-array.ts
│  │  ├─ normalize.ts, latency.ts
│  │  └─ index.ts    # getRankedGithubProxies()
│  ├─ downloader/    url-rewrite.ts, filename.ts, index.ts
│  ├─ parser/        yaml.ts, share-links.ts, index.ts
│  ├─ dedupe/        key.ts, index.ts
│  ├─ grouper/       by-provider.ts, by-region.ts, by-type.ts
│  ├─ tester/        mihomo.ts, tcp.ts, index.ts
│  ├─ utils/
│  │  ├─ pool.ts, fetch.ts, logger.ts   # 本项目自写
│  │  ├─ converter.ts                   # 取自 lsq/cfw_config/utils，原样，不要修改
│  │  ├─ jsyaml.ts, utils.ts            # 同上，原样
│  │  ├─ pyyaml.ts                      # 空桩，替换原文件
│  │  ├─ types/                         # 取自 lsq/cfw_config/utils/types，原样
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
downloadDir: ./download
outputDir: ./output

providers:
  - name: fanpx
    type: yaml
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
  url: https://www.gstatic.com/generate_204
  timeout: 5000
  concurrency: 50
```

### githubProxy.yaml

```yaml
skipApiFailed: true         # 可选，默认 true；false 时失败项也参与本地测速

latencyTest:
  target: https://raw.githubusercontent.com/<owner>/<repo>/main/README.md   # 稳定的公开小文件
  timeout: 5000
  concurrency: 20

providers:
  - name: hiwiki
    type: json
    api: https://git.hiwiki.org/data/mirror-speeds.json
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok]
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

## 5. 关键设计

### 5.1 GitHub 代理中间件

- 适配器统一输出 `{ url, source, apiStatus?, apiLatency? }`。`statusField` 和 `okValues` 兼容 `ok` 与 `success` 两种状态值。
- `skipApiFailed` 优先级：函数参数 > CLI `--no-skip-api-failed` > githubProxy.yaml > 默认 `true`。
- 规范化：补 `https://`、去末尾 `/`、域名小写。以规范化后的 URL 去重，同一 URL 被多个源提供时保留所有 `source`。
- `ts-array`：找到 `export const PROXY_NODES ... =` 后用括号配对截出数组字面量，再用 `json5` 解析。元素形如 `{ label, value }`，取 `value`。
- 启动顺序：先并发请求两个 json 源，再取 `nodes.ts`。blob 链接转成 raw 链接，先直连，失败后用前两个源已得到的代理重试。
- 本地测速只看本机实测；API 返回的 `latency` 只用于预过滤，不参与排序。超时和非 200 的剔除。
- 全部失败返回固定的`https://gh-proxy.org`
- 代理使用方式是前缀拼接：`{proxy}/https://raw.githubusercontent.com/...`。

### 5.2 Stage 1 下载与文件名

- 输出到 `./download/`，文件名 `{name}_{URL 路径最后一段}`，去掉 query 和 hash。
  - `.../source/clash-meta.yaml` → `fanpx_clash-meta.yaml`
  - `https://www.xrayvip.com/free.txt` → `xrayvip_free.txt`
- 边界处理：
  - 同一 name 下远程文件名重复，追加序号：`fanpx_clash-meta.1.yaml`。
  - URL 没有文件名（以 `/` 结尾），用 `name_{序号}.txt`。
  - 文件名中的非法字符替换为 `_`。
- 已带已知代理前缀的 URL（如 `gh-proxy.com/`）先还原成原始地址，再套用测速最快的代理。文件名取自还原后的原始 URL，不受所套代理影响。
- 非 GitHub 域名直连。GitHub 地址按延迟顺序依次尝试代理，全部失败后直连兜底。

### 5.3 Stage 2 解析、去重、分组

- 读取 `download/` 中属于各 provider 的文件，按文件名前缀 `{name}_` 匹配，以 config 里的 provider 为准。
- `yaml` 类型：解析后取 `proxies`。`base64` 类型：走分享链接适配层（5.4）。
- 去重 key：

  ```
  type | server(小写) | port | (password 或 uuid) | ws-path(有则加入)
  ```

  - vmess、vless 取 `uuid`；trojan、ss、hysteria2 取 `password`；tuic 取 `uuid` + `password`；缺失则留空。
  - ws path 取自 `ws-opts.path`。其他传输方式（xhttp、h2、grpc）也计入 key。
- 全局去重，保留首次出现的节点。顺序为 config 中 provider 的顺序，再按 url 顺序。同一节点同时出现在多个 provider，只保留在先出现的 provider 的文件里。
- 重名但 key 不同的节点加后缀 `-2`、`-3`，保证全局 name 唯一。
- 去重和重名处理都在分组之前完成。
- 分组（`group.by`）：
  - `provider`（默认）：节点归属首次出现它的 provider，输出 `{name}_nodp.yaml`。
  - `region`：对节点名做正则匹配，内置 HK、TW、JP、SG、US、KR、UK，未匹配归入 `other`，可用 `regionRules` 扩展。输出 `HK_nodp.yaml` 等。
  - `type`：按 `type` 字段，输出 `vmess_nodp.yaml` 等。
- 节点内部带来源 provider 标记，写文件时必须剔除。

### 5.4 分享链接适配层 `parser/share-links.ts`

对接 `src/utils/converter.ts` 的 `linkToClash`(若其他函数可用，直接用其他函数)：

- 签名是 `linkToClash(links: string[], mode)`，入参是**字符串数组**。适配层按 `\r?\n` 拆行后传入。整段 base64 订阅由函数内部拼接、去空白、解码，所以按行传入即可。
- 使用 `mode='proxies'`，返回 `{ success, data }`，`data` 是 YAML 文本。适配层用 `js-yaml` 解析后取 `proxies`。
- 支持协议：ss、ssr、vmess、vless、trojan、anytls、hysteria、hysteria2、tuic、wireguard、http、socks5。
- 遇到不认识的协议头，函数会对每行 `console.error`。适配层调用期间临时静音，改为统计「跳过 N 行不支持的链接」。
- `success: false` 时返回空数组并记录日志，不抛错。
- 兜底：base64 类型文件内容若其实是 Clash YAML（含 `proxies:`），直接走 yaml 解析。
- `src/utils/converter.ts` 保持原样不改。
- converter.ts 里这些类型没有 import 语句，很可能是全局（ambient）声明。因此 `tsconfig.json` 的 `include` 必须覆盖 `src/utils/types/**/*`，tsdown 生成 d.ts 时也要确认能解析到。
- `src/utils/` 里同时有自写文件（`pool.ts`、`fetch.ts`、`logger.ts`）和原有文件，并在 `src/utils/README.md` 列出清单，避免日后误改。

### 5.5 Stage 3 可用性与延迟测试

- 默认 mihomo：生成临时配置启动内核，调用 `/proxies/{name}/delay`，并发测试，结束后关闭进程（含异常退出路径）。
- 内核由使用者自行安装，库不自动下载。找不到内核时降级为 TCP 探测（只能判断端口是否通），日志明确提示并标注 `engine: tcp`。
- 内核使用规则，windows系统使用配置中指定的，linux如果系统path中有则直接使用系统安装的
- 每个 `{key}_nodp.yaml` 输出一个 `{key}_tested.yaml`：剔除不可用节点，按延迟升序排列，YAML 内容保持干净，**不要往节点里写自定义字段**（避免 Clash 内核对未知字段报错）。
- 延迟、引擎、失败原因写入同名 `{key}_tested.report.json`。

## 6. 产物布局

```
./download/
  fanpx_clash-meta.yaml
  fanpx_clash-meta-2.yaml
  xrayvip_free.txt
./output/
  nodp/     fanpx_nodp.yaml, xrayvip_nodp.yaml
  tested/   fanpx_tested.yaml, fanpx_tested.report.json, ...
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
await run({ config: './config.yaml', stage: 'dedupe' });   // download | dedupe | test

const proxies = await getRankedGithubProxies('./githubProxy.yaml', {
  skipApiFailed: false,
});
// → [{ url: 'https://gh.dpik.top', latency: 120, source: 'ghproxy-next' }, ...]
```

```
your-lib run [--config ./config.yaml] [--no-skip-api-failed] [--group-by region|type]
your-lib download | dedupe | test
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
- 去重测试至少覆盖：跨 provider 重复只保留先出现者；ws path 不同视为不同节点；同名不同 key 加后缀。
- 文件命名测试至少覆盖：重名序号、无文件名 URL、非法字符、带 query 的 URL。
- 涉及网络和 mihomo 的部分用可注入的 fetch / spawn 做 mock。

## 10. 待核对事项

- `generateClashNode` 的输出格式（converter.ts 约第 1000 行之后），确认 `js-yaml` 解析方式。
- `types.d.ts` 是否为全局（ambient）声明，`yaml.d.ts` 里声明了什么（例如 `declare module` 某个 YAML 包，或 `js-yaml` 的补充类型）；据此确认 tsconfig 的 `include` 和是否需要额外安装 `@types/js-yaml`。
- `jsyaml.ts`、`utils.ts` 是否还依赖其他文件（如 `punycode` 包），有则补充依赖。
- `nodes.ts` 数组元素字段目前按 `{ label, value }` 处理，实现时对照真实文件再确认一次。

# [方案 v6（定稿）](https://claude.ai/chat/b36797a1-a164-4941-b96a-5872e188da88)

## 本次变更

| # | 变更 |
|---|---|
| 1 | region 分组内置地区确定为 HK、TW、JP、SG、US、KR、UK，其余归 `other` |
| 2 | YAML 统一用 `js-yaml`，不再安装 `yaml` |
| 3 | vendor 文件从 `lsq/cfw_config` 同一仓库取；`converter.ts` 允许本项目修复兼容性，`pyyaml.ts` 用空桩替换 |
| 4 | 许可证不处理，只在 vendor 目录的 README 里注明来源 |
| 5 | 工具链改为 pnpm，测试回到 vitest，开发期用 tsx 直接跑 TS |
| 6 | 我自己做的调整：测速延迟不再写进节点字段，改为输出同名 `.report.json`，避免 Clash 内核遇到未知字段报错 |

## 一、整体流程

```
config.yaml
   │
   ▼
[中间件] GitHub 代理池
   1. 读 githubProxy.yaml，按 type 分发到 json / ts-array 适配器
   2. 统一成 { url, source, apiStatus?, apiLatency? }，规范化后合并去重
   3. skipApiFailed=true（默认）时丢弃 API 标记失败的，其余本地测延迟，按延迟升序返回
   │
   ▼
Stage 1  download  providers[].url → ./download/{name}_{远程文件名}
Stage 2  dedupe    读取 download 文件 → 解析 → 全局去重（先出现者保留）
                   → 分组（默认 provider）→ ./output/nodp/{key}_nodp.yaml
Stage 3  test      可用性 + 延迟测试，剔除不可用 → ./output/tested/{key}_tested.yaml
                   同时输出 {key}_tested.report.json
```

每个阶段都落盘，可单独运行，也可从中间阶段恢复。

## 二、目录结构

```
├─ package.json / pnpm-lock.yaml / tsconfig.json
├─ tsdown.config.ts / vitest.config.ts
├─ config.yaml / githubProxy.yaml          # 示例配置
├─ src/
│  ├─ config/
│  │  ├─ schema.ts               # zod schema
│  │  └─ load.ts                 # js-yaml 读取 + 校验
│  ├─ middleware/github-proxy/
│  │  ├─ adapters/
│  │  │  ├─ json.ts              # path + urlField + statusField/okValues
│  │  │  └─ ts-array.ts          # 截取 export const X = [...]，json5 解析
│  │  ├─ normalize.ts            # 补 https://、去末尾 /、域名小写
│  │  ├─ latency.ts              # 本地测速 + 排序
│  │  └─ index.ts                # getRankedGithubProxies()
│  ├─ downloader/
│  │  ├─ url-rewrite.ts          # 剥离已知代理前缀，还原原始 GitHub 地址
│  │  ├─ filename.ts             # name_远程文件名，处理重名
│  │  └─ index.ts                # 代理轮换 + 直连兜底
│  ├─ vendor/converter/          # 取自 lsq/cfw_config/utils
│  │  ├─ converter.ts            # vendor 基础上修正 http-opts 数组格式
│  │  ├─ jsyaml.ts、utils.ts     # 原样
│  │  ├─ pyyaml.ts               # 空桩
│  │  ├─ types.d.ts              # IProxyConfig、ConvertResult 等（位置待取文件时确认）
│  │  └─ README.md               # 来源说明
│  ├─ parser/
│  │  ├─ yaml.ts                 # 取 proxies
│  │  ├─ share-links.ts          # 适配 linkToClash
│  │  └─ index.ts                # 按 provider.type 分发
│  ├─ dedupe/
│  │  ├─ key.ts
│  │  └─ index.ts                # 全局去重 + 重名后缀
│  ├─ grouper/
│  │  ├─ by-provider.ts          # 默认
│  │  ├─ by-region.ts            # 可选
│  │  └─ by-type.ts              # 可选
│  ├─ tester/
│  │  ├─ mihomo.ts               # 启动内核 + 调 delay 接口
│  │  ├─ tcp.ts                  # 降级方案
│  │  └─ index.ts
│  ├─ utils/
│  │  ├─ pool.ts                 # 自写并发池
│  │  ├─ fetch.ts                # 带超时、计时的 fetch
│  │  └─ logger.ts
│  ├─ pipeline.ts
│  ├─ cli.ts
│  └─ index.ts
└─ tests/                        # vitest，用 fixture 覆盖适配器、去重、文件名、分组
```

运行后产物（默认分组）：
```
./download/
  fanpx_clash-meta.yaml
  fanpx_clash-meta-2.yaml
  xrayvip_free.txt
./output/
  nodp/     fanpx_nodp.yaml, xrayvip_nodp.yaml
  tested/   fanpx_tested.yaml, fanpx_tested.report.json, ...
```
`group.by: region` 时文件名为 `HK_nodp.yaml`、`US_nodp.yaml`、`other_nodp.yaml`；`type` 时为 `vmess_nodp.yaml` 等。

## 三、配置设计

**config.yaml**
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

**githubProxy.yaml**
```yaml
skipApiFailed: true         # 可选，默认 true；false 时失败项也参与本地测速

latencyTest:
  target: https://raw.githubusercontent.com/<owner>/<repo>/main/README.md   # 稳定的公开小文件，可修改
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

## 四、关键设计

**1. GitHub 代理中间件**
- 适配器统一输出 `{ url, source, apiStatus?, apiLatency? }`。`statusField` 和 `okValues` 用来兼容 `ok` 和 `success` 两种状态值。
- `skipApiFailed` 优先级：函数参数 > CLI 参数 `--no-skip-api-failed` > githubProxy.yaml > 默认 `true`。
- 规范化后以 URL 去重。同一 URL 被多个源提供时保留所有 `source`。
- `ts-array` 不执行代码：找到 `export const PROXY_NODES ... =` 后用括号配对截出数组，再用 `json5` 解析。元素形如 `{ label, value }`，取 `value`。
- 启动顺序：先并发请求两个 json 源，再取 `nodes.ts`。blob 链接转成 raw 链接，先直连，失败后用前两个源已得到的代理重试。
- 本地测速只看本机实测，API 里的 `latency` 不参与排序。超时和非 200 的剔除。
- 代理使用方式是前缀拼接：`{proxy}/https://raw.githubusercontent.com/...`。

**2. Stage 1 下载与文件名**
- 文件名规则：`{name}_{URL 路径最后一段}`，去掉 query 和 hash。
  - `.../source/clash-meta.yaml` → `fanpx_clash-meta.yaml`
  - `https://www.xrayvip.com/free.txt` → `xrayvip_free.txt`
- 边界处理：
  - 同一 name 下远程文件名重复，追加序号：`fanpx_clash-meta.1.yaml`。
  - URL 没有文件名（以 `/` 结尾），用 `name_{序号}.txt`。
  - 文件名中的非法字符替换为 `_`。
- 已带已知代理前缀的 URL（如 `gh-proxy.com/`）先还原成原始地址，再套用测速最快的代理。文件名取自还原后的原始 URL，不受所套代理影响。
- 非 GitHub 域名直连。GitHub 地址按延迟顺序依次尝试代理，全部失败后直连兜底。
- 单个文件下载失败不中断整体，记录日志，最后汇总。

**3. Stage 2 解析、去重、分组**
- 读取 `download/` 中属于各 provider 的文件，按文件名前缀 `{name}_` 匹配，以 config 里的 provider 为准。
- `yaml` 类型：解析后取 `proxies`。`base64` 类型：走分享链接适配层。
- 去重 key：
  ```
  type | server(小写) | port | (password 或 uuid) | ws-path(有则加入)
  ```
  - vmess、vless 取 `uuid`，trojan、ss、hysteria2 取 `password`，tuic 取 `uuid` + `password`，缺失则留空。
  - ws path 取自 `ws-opts.path`。其他传输方式（xhttp、h2、grpc）按你的要求暂不计入。
- 全局去重，保留首次出现的节点。顺序为 config 中 provider 的顺序，再按 url 顺序。同一节点同时出现在 fanpx 和 xrayvip，只保留在 fanpx 的文件里。
- 重名但 key 不同的节点加后缀 `-2`、`-3`，保证全局 name 唯一。
- 去重和重名处理都在分组之前完成，所以无论按什么分组，全局只有一份、名字唯一。
- 分组：
  - `provider`（默认）：节点归属首次出现它的 provider，输出 `{name}_nodp.yaml`。
  - `region`：对节点名做正则匹配，内置 HK、TW、JP、SG、US、KR、UK，未匹配归入 `other`，可用 `regionRules` 扩展。
  - `type`：按 `type` 字段。
- 节点内部带来源 provider 标记，写文件时剔除。

**4. 分享链接适配层 `parser/share-links.ts`**

根据 converter.ts 源码确定的要点：
- 签名是 `linkToClash(links: string[], mode)`，入参是字符串数组。适配层按 `\r?\n` 拆行后传入。整段 base64 订阅由函数内部拼接、去空白、解码，所以按行传入没有问题。
- 用 `mode='proxies'`，返回的 `data` 是 YAML 文本，适配层用 `js-yaml` 解析后取 `proxies`。节点字符串的具体格式在 `generateClashNode` 里，那段我还没读到，取文件时核对。
- 支持协议：ss、ssr、vmess、vless、trojan、anytls、hysteria、hysteria2、tuic、wireguard、http、socks5。
- 遇到不认识的协议头，函数会对每行 `console.error`。适配层调用期间临时静音，统计成「跳过 N 行不支持的链接」。
- `success: false` 时返回空数组并记录日志，不抛错。
- 兜底：如果 base64 类型的文件内容其实是 Clash YAML（含 `proxies:`），直接走 yaml 解析。
- `converter.ts` 顶部 import 的 `./pyyaml` 用空桩替换，只用正向转换。

**5. Stage 3 可用性与延迟测试**
- 默认用 mihomo：生成临时配置启动内核，调用 `/proxies/{name}/delay`，并发测试，结束后关闭进程。
- 内核由使用者自行安装。找不到时降级为 TCP 探测，只能判断端口是否通，日志明确提示并标注 `engine: tcp`。
- 每个 `{key}_nodp.yaml` 输出一个 `{key}_tested.yaml`：剔除不可用节点，按延迟升序排列，YAML 内容保持干净。
- 延迟、引擎、失败原因等写入同名 `{key}_tested.report.json`。

**6. 通用约定**
- 文件和子进程使用 `node:fs`、`node:child_process`。
- 统一 logger，各阶段结束输出汇总（成功数、失败数、去重数）。
- 全部用原生 fetch，所有网络请求带超时。

## 五、技术栈

| 用途 | 选择 |
|---|---|
| 运行时 | Node ≥ 18（开发环境建议 20+ LTS） |
| 包管理 | pnpm |
| 构建 | tsdown（ESM + CJS + d.ts） |
| 开发运行 | tsx（直接跑 TS） |
| HTTP | 原生 fetch + `AbortSignal.timeout()` |
| 并发 | 自写 worker pool |
| YAML | `js-yaml` |
| 配置校验 | `zod` |
| TS 数组解析 | `json5` |
| CLI | `commander` |
| 测试 | `vitest` |

常用脚本：`pnpm dev`（tsx 运行 CLI）、`pnpm build`、`pnpm test`、`pnpm typecheck`。

## 六、对外 API

```ts
import {
  run,
  getRankedGithubProxies,
  downloadProviders,
  dedupeProviders,
  testProxies,
} from 'your-lib';

// 完整流水线
await run({ config: './config.yaml' });

// 单阶段
await run({ config: './config.yaml', stage: 'dedupe' });   // download | dedupe | test

// 单独使用中间件
const proxies = await getRankedGithubProxies('./githubProxy.yaml', {
  skipApiFailed: false,
});
// → [{ url: 'https://gh.dpik.top', latency: 120, source: 'ghproxy-next' }, ...]
```

CLI：
```
your-lib run [--config ./config.yaml] [--no-skip-api-failed] [--group-by region|type]
your-lib download | dedupe | test
your-lib proxy      # 只输出排序后的 GitHub 代理
```

## 七、实施步骤

1. 初始化项目：pnpm、tsconfig、tsdown、vitest、目录骨架。
2. 配置层：zod schema 和加载。
3. 中间件：json 和 ts-array 适配器、规范化、本地测速，附 fixture 测试。
4. 取 vendor 文件，写 `share-links` 适配层，验证 `generateClashNode` 的输出格式。
5. 下载器：URL 还原、文件命名、代理轮换。
6. 解析、去重、分组，附测试。
7. 测速：mihomo 和 TCP 降级。
8. pipeline、CLI、README。

## 八、请确认

1. 第 6 项变更：延迟写进 `.report.json`，不写进节点字段，可以吗？
2. 开发语言版本：Node 开发环境用 20+ LTS，可以吗？
3. 按第七节的顺序开始搭骨架，可以吗？有想调整的优先级请指出。

没有意见的话，我就开始写代码。

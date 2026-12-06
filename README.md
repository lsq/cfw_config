# clash-aggregator

聚合多个来源的 Clash 节点 → 去重 → 分组 → 可用性与延迟测试。详细设计见 [AGENTS.md](./AGENTS.md)。

## 安装

```bash
pnpm install
pnpm add -D typescript tsx tsdown vitest @types/node @types/js-yaml

# 取 converter 及其依赖（来自 lsq/cfw_config 的 utils/，放到 src/utils/）
pnpm vendor
# GitHub 直连不通时指定镜像前缀：
# BASE=https://gh-proxy.com/https://raw.githubusercontent.com/lsq/cfw_config/master/utils pnpm vendor
```

`src/utils/pyyaml.ts` 是项目自带的空桩，`pnpm vendor` 不会覆盖它。
zod 需要 v3（`^3.23`），schema 里依赖 v3 的 `.default({})` 语义。

## 使用

```bash
pnpm dev run                      # 完整流水线：download → dedupe → test
pnpm dev run --source jiedian     # 指定来源：custom | flClashNode | jiedian
pnpm dev run --from dedupe        # 从某阶段开始
pnpm dev download | dedupe | test # 只运行单个阶段
pnpm dev dedupe --group-by region # provider（默认）| region | type
pnpm dev test --engine tcp        # mihomo | tcp
pnpm dev test --concurrency 100   # 覆盖本次测速并发数
pnpm dev test --timeout 8000      # 覆盖本次单节点测速超时（毫秒）
pnpm dev test --force             # 忽略 Stage 3 测速缓存，强制重测
pnpm dev run --force              # 完整流水线，但 Stage 3 强制重测
pnpm dev proxy                    # 只输出按本机延迟排序的 GitHub 代理
pnpm dev run --no-skip-api-failed # 不跳过 API 标记失败的代理
pnpm stats:sources --source jiedian # 按 provider 统计节点数、独有节点和通过率
pnpm stats:sources --source jiedian --provider <name> # 查看该 provider 节点明细
pnpm compare:l2 --source jiedian  # group delay 与逐节点 delay A/B 对比
```

配置文件里的相对路径按**配置文件所在目录**解析。

## 多来源

`config.yaml.sources` 可配置多个来源；三个内置 profile 及模块生成来源示例：

```yaml
sources:
  custom:
    type: config # config.yaml 的 providers 数组
    useTested: false
  flClashNode:
    type: module
    module: ./generators/flclash.mjs # 调用 genFlclashNode()
    export: generateProviders
    useTested: false
  jiedian:
    type: file
    providersFile: ./jd.yaml # 与 providers 数组相同格式
    useTested: false
    testBeforeGenerate: false
  generated:
    type: module
    module: ./generators/nodes.mjs # 本地模块，相对 config.yaml 解析
    export: generateProviders # 返回 provider 数组的无参函数
```

- `type: module` 会动态 `import()` 本地模块，调用 `export` 指定的无参函数，并按 providers 规则校验返回值。
  只允许本地文件路径，不能填写远程 URL；生成函数应返回 `{ name, type, url, mode? }[]`。
- `useTested: true` 时 method 1/2 使用该来源的 tested 结果。
- `testBeforeGenerate: true` 只在 `useTested: true` 时生效，会先确保 download → dedupe → test 已执行。
  它在当前进程动态导入 `lib/index.mjs` 并调用 `run()`，因此与 CFW 配置生成共享测速 single-flight 和取消状态；
  使用前需先构建。
- `downloads/` 三个来源共用；`outputs/{source}/nodp`、`outputs/{source}/tested`、`outputs/{source}/generated` 按来源隔离。
- 未指定 `--source` 时使用 `custom`。
- `parse.js` 中的 `custom` / `flClashNode` / `jiedian` profile 会路由到同名来源。
- 根目录的 CFW 脚本及 `genMihomo` 依赖链使用 ESM，CLI/库源码仍由 tsdown 输出到 `lib/`。

根目录 `app.js` 用于按来源生成配置，并在非 CI 环境下重载 mihomo：

```bash
node app.js                       # 默认 custom
node app.js flClashNode           # 使用 config.yaml.sources.flClashNode
node app.js --source jiedian      # 等价写法
node app.js jiedian --no-reload   # 只生成，不重载
node app.js --help                # 查看用法和可用来源
```

从节点雷达数据重新生成 `jd.yaml`：

```bash
pnpm generate:jd                                      # 复用 downloads/nodes-data.json
pnpm generate:jd -- --html downloads/jiedianleida.html # 从保存的 HTML 重新提取
pnpm generate:jd -- --fetch                           # 请求 https://jiedianleida.com/ 后重新提取
```

脚本按 `source_pages` 的 `repo_name` 分组生成 providers；`.yaml/.yml` 地址识别为 `yaml`，
其他地址使用兼容性更强的 `base64`。默认输出覆盖根目录 `jd.yaml`。

`pnpm dev proxy` 的本地测速会给 `latencyTest.target` 追加 `?t=<毫秒时间戳>`（同一轮所有代理共用一个值），
避免代理或 CDN 缓存影响测速结果。

`config.yaml` 的 `downloadUpdateInterval`（毫秒）按文件控制 provider 下载复用：文件存在、非空且未过期时跳过下载，
设为 `0` 表示每次重新下载。代理测速与文件缓存解耦：只有至少一个 GitHub 文件确实需要下载时才会
调用 `getRankedGithubProxies()`；全部命中缓存时直接跳过代理测速。

`config.yaml` 的 `updateInterval`（毫秒）按 `_nodp.yaml` 文件控制 Stage 3 测速结果复用；每个文件独立判断，
命中时跳过该文件的测速。`test.cacheFingerprint: true`（默认）会用文件内容 hash 判断是否失效，
设为 `false` 后只比较缓存时间、引擎、`test.url` 和 `test.timeout`。

文件内容变化但缓存未过期时，会按与去重相同的节点 key（type/server/port/认证字段/ws path）复用未变且未过期的节点结果，
只测新增或变更的节点；文件按时间过期、tested/report 缺失或请求引擎变化时整文件重测。
`--force` 同时绕过文件级和节点级缓存。节点级缓存记录在同一个 `.test-cache.json` 的 `nodes` 字段，
`test.url`、`test.timeout` 变化会清空节点缓存；mihomo 路径、并发数和分组方式变化不会。

`config.yaml` 的 `providers[].mode` 控制单个 provider 的处理方式：

- `normal`（默认）：下载、参与去重和分组、参与测速。
- `skipTest`：下载、参与去重和分组，但 Stage 3 不测速，节点直接作为可用结果保留。
- `unused`：仍然下载，但不参与去重、分组和测速。

重复节点仍按 `providers` 配置顺序保留先出现者；`skipTest` 与 `normal` 重复时也遵循该规则。
混合分组文件会先输出测速成功节点（按延迟升序），再按原顺序追加 `skipTest` 节点。
Stage 2 会写入 `outputs/{source}/nodp/.nodp-meta.json` 记录节点来源，Stage 3 依赖它识别 `skipTest`；
切换分组方式或手工修改 nodp 文件后请重新运行 `dedupe`。

`pnpm stats:sources` 会从 `downloads/`、`outputs/{source}/nodp` 和
`outputs/{source}/tested` 汇总每个 provider 的解析数、源内去重、全局去重后归属、
独有节点、已测/通过数和通过率；加 `--provider <name>` 会列出节点名称、协议、延迟和稳定性。
详细口径见 `scripts/read.me`。

`githubProxy.yaml` 的 `updateInterval`（毫秒）同时控制 JSON/ts 源结果和代理测速结果；命中时直接复用，
缓存文件默认是配置文件同目录的 `githubProxy.cache.json`，可用 `cacheFile` 覆盖，设为 `0` 关闭。
同一进程内并发调用会共享正在进行的测速。

代理池采用**增量测速 + 评分排序**（缓存 `version: 2`）：每轮只测到期代理、未到期抽样和金丝雀，
其余沿用历史 EWMA。排序按 `score = (stability*0.4 + delay*0.3)/0.7` 降序，
失败不改 `delayEwma` 只降置信度，连续失败 >= 3 次指数退避（上限 7 天），超过 `goneAfterDays` 未出现的代理从缓存删除。
相关配置（全部有默认值）：

```yaml
scheduler: { sampleRatio: 0.1, fullRunEveryHours: 24, goneAfterDays: 7, resultTtlHours: 12 }
guard: { canaryCount: 3, canaryFailThreshold: 0.5, retryTimeoutMs: 8000 }
scoring: { profile: latency }
```

金丝雀失败率超过 `canaryFailThreshold` 时判定本轮环境异常，丢弃所有失败记录；
`getRankedGithubProxies(path, { force: true })` 等价于全量校准。

`githubProxy.yaml` 的 `fallback`（可选，默认 `null`）是兜底代理前缀：候选为空或本轮没有任何可用代理时返回它
（标记 `fallback: true`，不写入缓存）；省略时返回空数组，下载器会退化为直连。

产物：

```
downloads/                         # 所有来源共用
outputs/{source}/nodp/             # {key}_nodp.yaml、.nodp-meta.json
outputs/{source}/tested/           # {key}_tested.yaml、report、.test-cache.json
                                   # .manifest.json、.snapshots/
outputs/{source}/generated/        # mihomo.yaml
outputs/{source}/.test-status.json # running/succeeded/failed/canceled
```

tested 结果先写入本次独立的 `.snapshots/{epoch}-{time}/`，全部文件完成后最后原子提交 `.manifest.json`。
取消或失败不会提交新 manifest，也不会覆盖上一版完整快照；生成器只读取已提交 manifest。

测速引擎：默认 mihomo（需自行安装）。内核按以下顺序选择：

1. 当前平台的 `test.mihomoPaths.windows` 或 `test.mihomoPaths.linux` 数组，按配置顺序尝试；
2. 兼容旧配置的 `test.mihomoPath`；
3. 系统 PATH 中的 `mihomo`。

含路径分隔符的候选按**配置文件所在目录**解析，裸命令名则交给系统 PATH。示例：

```yaml
test:
  engine: mihomo
  mihomoPaths:
    windows:
      - ./downloads/mihomo.exe
    linux:
      - /usr/local/bin/mihomo
      - ./downloads/mihomo
  mihomoPath: mihomo
```

都找不到时降级为 TCP 探测，并在日志里提示；TCP 引擎无法测试
hysteria / hysteria2 / tuic / wireguard，这类节点不会出现在 `tested` 文件里，详见 report。
临时 mihomo 配置启用 IPv6，IPv4 与 IPv6 节点会在同一批测速中处理。
测试配置同时关闭 `find-process-mode` 并开启 `tcp-concurrent`，减少单连接开销和多 IP 域名建连的尾部延迟。
group delay 模式下单批节点数不会超过 `incremental.l2.concurrency`；`groupDelayFallback: true`（默认）
会在 group 整批超时或部分节点缺失结果时，用逐节点 `/proxies/{name}/delay` 再确认，避免把整批误判为失败。
每轮测速会输出一条结构化配置日志，并把相同内容写入各 `*_tested.report.json` 的
`config` 字段，便于之后核对引擎、URL、超时、并发、IPv6 和缓存参数。日志不包含节点凭据或 controller secret。
同一 Node 进程内，相同输出目录、测速配置和 `_nodp.yaml` 输入的并发 `test` 调用会复用同一次执行；
该复用不跨进程，也不替代测速缓存。
同一来源相同 fingerprint 的并发请求合并；不同 fingerprint 会取消旧任务而不排队；不同来源并行。
跨进程用增量目录下的 `.lock` 做单写者保护，持有期间会刷新 mtime 心跳，长测速不会被误判为残留。
CFW 的 `testBeforeGenerate` 若遇到锁等待超时且已有同来源 `tested` 快照，会记录 warning 并复用旧快照。

## 作为库使用

```ts
import { run, getRankedGithubProxies } from 'clash-aggregator';

await run({ config: './config.yaml' });
await run({ config: './config.yaml', source: 'jiedian' });
await run({ config: './config.yaml', stage: 'dedupe', groupBy: 'region' });
await run({ config: './config.yaml', stage: 'test', force: true });
const proxies = await getRankedGithubProxies('./githubProxy.yaml', {
  skipApiFailed: false,
});
```

## 开发

```bash
pnpm test        # vitest
pnpm typecheck
pnpm build       # tsdown → lib/（ESM + CJS + d.ts）
```

`pnpm build` 会把库入口、CLI 和 `src/utils/*.ts` 全部编译到 `lib/`；ESM 使用 `.mjs`/`.d.mts`，
CJS 使用 `.js`/`.d.ts`。`lib/package.json` 由构建自动生成，声明该目录为 commonjs，
旧的 `require('./lib/xxx')` 路径继续可用。
chunk 文件名不带 hash，声明文件固定由 `tsc` 生成；连续构建的 `lib/` 文件名和内容一致，
可以直接把 `lib/` 纳入 git 管理而不必每次更新 hash 文件名。

Windows 上使用 MSYS2/UCRT64 的 Node 时，`test` 和 `build` 脚本会自动设置
`NAPI_RS_NATIVE_LIBRARY_PATH`，指向 rolldown 的 MSVC 原生绑定；标准 Windows Node、
Linux 和 macOS 不受影响。若需要覆盖，可自行设置该环境变量。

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
pnpm dev test --force             # 忽略 Stage 3 测速缓存，强制重测
pnpm dev run --force              # 完整流水线，但 Stage 3 强制重测
pnpm dev proxy                    # 只输出按本机延迟排序的 GitHub 代理
pnpm dev run --no-skip-api-failed # 不跳过 API 标记失败的代理
```

配置文件里的相对路径按**配置文件所在目录**解析。

## 多来源

`config.yaml.sources` 配置三个 CFW profile 来源：

```yaml
sources:
  custom:
    type: config              # config.yaml 的 providers 数组
    useTested: false
  flClashNode:
    type: flclash             # genFlclashNode()
    useTested: false
  jiedian:
    type: file
    providersFile: ./jd.yaml  # 与 providers 数组相同格式
    useTested: false
    testBeforeGenerate: false
```

- `useTested: true` 时 method 1/2 使用该来源的 tested 结果。
- `testBeforeGenerate: true` 只在 `useTested: true` 时生效，会先确保 download → dedupe → test 已执行。
  它在当前进程动态导入 `lib/index.mjs` 并调用 `run()`，因此与 CFW 配置生成共享测速 single-flight 和取消状态；
  使用前需先构建。
- `downloads/` 三个来源共用；`outputs/{source}/nodp`、`outputs/{source}/tested`、`outputs/{source}/generated` 按来源隔离。
- 未指定 `--source` 时使用 `custom`。
- `parse.js` 中的 `custom` / `flClashNode` / `jiedian` profile 会路由到同名来源。

`pnpm dev proxy` 的本地测速会给 `latencyTest.target` 追加 `?t=<毫秒时间戳>`（同一轮所有代理共用一个值），
避免代理或 CDN 缓存影响测速结果。

`config.yaml` 的 `downloadUpdateInterval`（毫秒）按文件控制 provider 下载复用：文件存在、非空且未过期时跳过下载，
设为 `0` 表示每次重新下载；该设置不影响 GitHub 代理测速。

`config.yaml` 的 `updateInterval`（毫秒）按 `_nodp.yaml` 文件控制 Stage 3 测速结果复用；每个文件独立判断，
命中时跳过该文件的测速。`test.cacheFingerprint: true`（默认）会用文件内容 hash 判断是否失效，
设为 `false` 后只比较缓存时间、引擎、`test.url` 和 `test.timeout`。

`config.yaml` 的 `providers[].mode` 控制单个 provider 的处理方式：

- `normal`（默认）：下载、参与去重和分组、参与测速。
- `skipTest`：下载、参与去重和分组，但 Stage 3 不测速，节点直接作为可用结果保留。
- `unused`：仍然下载，但不参与去重、分组和测速。

重复节点仍按 `providers` 配置顺序保留先出现者；`skipTest` 与 `normal` 重复时也遵循该规则。
混合分组文件会先输出测速成功节点（按延迟升序），再按原顺序追加 `skipTest` 节点。
Stage 2 会写入 `outputs/{source}/nodp/.nodp-meta.json` 记录节点来源，Stage 3 依赖它识别 `skipTest`；
切换分组方式或手工修改 nodp 文件后请重新运行 `dedupe`。

`githubProxy.yaml` 的 `updateInterval`（毫秒）同时控制 JSON/ts 源结果和代理测速结果；命中时直接复用，
缓存文件默认是配置文件同目录的 `githubProxy.cache.json`，可用 `cacheFile` 覆盖，设为 `0` 关闭。
同一进程内并发调用会共享正在进行的测速。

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
每轮测速会输出一条结构化配置日志，并把相同内容写入各 `*_tested.report.json` 的
`config` 字段，便于之后核对引擎、URL、超时、并发、IPv6 和缓存参数。日志不包含节点凭据或 controller secret。
同一 Node 进程内，相同输出目录、测速配置和 `_nodp.yaml` 输入的并发 `test` 调用会复用同一次执行；
该复用不跨进程，也不替代测速缓存。
同一来源相同 fingerprint 的并发请求合并；不同 fingerprint 会取消旧任务而不排队；不同来源并行。

## 作为库使用

```ts
import { run, getRankedGithubProxies } from 'clash-aggregator';

await run({ config: './config.yaml' });
await run({ config: './config.yaml', source: 'jiedian' });
await run({ config: './config.yaml', stage: 'dedupe', groupBy: 'region' });
await run({ config: './config.yaml', stage: 'test', force: true });
const proxies = await getRankedGithubProxies('./githubProxy.yaml', { skipApiFailed: false });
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

Windows 上使用 MSYS2/UCRT64 的 Node 时，`test` 和 `build` 脚本会自动设置
`NAPI_RS_NATIVE_LIBRARY_PATH`，指向 rolldown 的 MSVC 原生绑定；标准 Windows Node、
Linux 和 macOS 不受影响。若需要覆盖，可自行设置该环境变量。

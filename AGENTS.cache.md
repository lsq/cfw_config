# AGENTS.cache.md

本文件说明项目中的**增量测速库**。它是 `AGENTS.md` 的补充，不是替代品：
两者冲突时以 `AGENTS.md` 为准；本文件只描述新增的 L0-L2 增量能力。

动手前先读 `AGENTS.md`。本文件中的命令、目录和产物路径都以当前仓库实际结构为准。

## 1. 项目目标

现有 `download → dedupe → test` 流水线已经能把多个 provider 的节点聚合、去重并做
mihomo 延迟测试。增量测速库解决的是下一层问题：**在已有 `*_nodp.yaml` 产物上，用历史
状态决定这一轮该测谁，避免每轮把全部节点重新测一遍。**

本库只实现漏斗的前三层：

1. **L0 纯静态过滤**：字段、端口、IP 字面量内网地址；域名一律放行，不做 DNS。
2. **L1 可选 TCP 预筛**：`off / advisory / strict` 三态，UDP 协议直接进入 L2。
3. **L2 mihomo 延迟**：优先 `/group/{name}/delay`，使用专用 DNS、`unified-delay` 和多实例分片。

**L3 真实带宽测速不在本库范围内，当前未实现。** 状态模型保留 `speedEwma` 字段，
但本轮不会写入；评分时没有速度数据按中位数处理，不因缺少 L3 惩罚节点。

输入默认是 `outputs/{source}/nodp/` 下已经生成好的 `*_nodp.yaml`；因此可以先用现有
Stage 2 产物做真实 L0-L2 验证，不要求重新下载 provider。

## 2. 技术栈

- 语言：TypeScript（strict），Node.js >= 20，ESM
- 包管理：pnpm
- YAML：`js-yaml`（项目约定，不引入 `yaml`）
- 校验：`zod` v3
- 测试：`vitest`
- 存储：内存 `Map` + JSON 原子快照，零原生依赖；通过 `NodeStore` 接口隔离
- 外部依赖：`mihomo` 二进制，由使用者安装或放在 `./downloads/mihomo.exe`

## 3. 常用命令

```bash
pnpm install

# 原有三阶段流水线
pnpm dev run --config ./config.yaml --source jiedian
pnpm dev download --source custom
pnpm dev dedupe --source custom
pnpm dev test --source custom --force   # 已接入增量 L0-L2，并写 tested 快照
pnpm dev proxy

# 增量库：读取已有 nodp 产物，执行 L0 → L1 → L2
pnpm dev incremental --source jiedian
pnpm dev incremental --source jiedian --limit 50 --force
pnpm dev incremental --dir ./outputs/nodp --store-dir ./outputs/incremental
pnpm report:jiedian --limit 100 --force
pnpm report:jiedian --report-only

# 校验与构建
pnpm test
pnpm typecheck
pnpm build
pnpm check:nodp --source <id>
```

`pnpm dev incremental` 的常用参数：

- `--dir <path>`：输入目录，默认 `outputs/{source}/nodp`。
- `--store-dir <path>`：缓存目录，默认 `outputs/{source}/incremental`。
- `--out <path>`：导出目录，默认 `<store-dir>/available`。
- `--limit <n>`：去重后只取前 n 个节点，便于小批量验证。
- `--full`：忽略 `nextTest`，本轮全量校准。
- `--force`：与 `--full` 等价，保留命令行兼容。
- `--sample-ratio <n>`：覆盖未到期节点的漂移抽样比例。

`pnpm dev test --source <id>` 现在与 `pnpm dev incremental --source <id>` 共用 L0-L2 核心，
但 test 入口还会把结果写成 `outputs/{source}/tested` 兼容快照，供 `parse.js` / `genMihomo.js`
在 `useTested: true` 时直接复用。`pnpm dev incremental` 默认只导出
`outputs/{source}/incremental/available`，不覆盖 tested。

`scripts/incremental-report.mjs` 在 `pnpm dev incremental` 之上生成 Markdown/JSON 报告，
默认只测 100 个 jiedian 节点，`--all` 才跑全量；`--report-only` 只渲染已有结果。

`IncrementalSummary.timingsMs` 固定记录五个阶段：`prepare`（加载配置、读取 nodp、解析去重、
store 加载/更新、到期筛选、金丝雀准备）、`l0`、`l1`、`l2`（含 HOT 二次确认）、
`persistExport`（漂移状态、store flush、导出），以及 `total`。报告会输出阶段耗时表和最慢阶段。

2026-12-04 全量 jiedian 对比（`outputs/jiedian/nodp`，25 个文件，19,591 个去重节点，
`--all --force`）：

| 阶段           | 旧实现（L0 DNS + L1 strict） | 新实现（L0 静态 + L1 advisory + group delay） |
| -------------- | ---------------------------: | --------------------------------------------: |
| prepare        |                       871 ms |                                        838 ms |
| L0             |                   180,223 ms |                                         57 ms |
| L1             |                    18,228 ms |                                     31,817 ms |
| L2             |  10,555 ms（仅 352 个进 L2） |                   73,613 ms（19,554 个进 L2） |
| persist/export |                       104 ms |                                        126 ms |
| total          |                   209,999 ms |                                    106,473 ms |

新实现 L0 输入 19,591，通过 19,554，拒绝 37；L1 advisory 通过 3,853、失败 14,928、
UDP 773；L2 group delay 本轮可用 38，导出 76（含 TTL 内历史可用）。500 节点 group delay
基准为 6.36 秒（30 可用 / 470 失败）。group delay 请求全部失败时 mihomo 会返回
`get delay: all proxies timeout`，必须直接记为全部失败，不能回退逐节点重测。

## 4. 目录结构

```
.
├─ AGENTS.md / AGENTS.cache.md
├─ config.yaml / githubProxy.yaml / jd.yaml
├─ scripts/incremental-report.mjs  # jiedian 真实测速 + Markdown/JSON 报告
├─ src/
│  ├─ incremental/                 # 本次新增的增量测速库
│  │  ├─ types.ts                  # NodeState、IncrementalSummary 等
│  │  ├─ fingerprint.ts            # 节点指纹
│  │  ├─ reader.ts                 # 读取 nodp 目录并解析节点
│  │  ├─ runner.ts                 # 增量轮次编排
│  │  ├─ store/
│  │  │  ├─ types.ts               # NodeStore 接口
│  │  │  ├─ json-store.ts          # JSON 快照实现
│  │  │  ├─ memory-store.ts        # 内存实现，测试用
│  │  │  ├─ io.ts                  # 原子 JSON 读写
│  │  │  ├─ migrate.ts             # 缓存版本迁移
│  │  │  └─ lock.ts                # .lock 单写者保护
│  │  ├─ scheduler/
│  │  │  ├─ interval.ts            # 状态判定与复测间隔
│  │  │  └─ select-due.ts          # 到期筛选 + 漂移抽样
│  │  ├─ stages/
│  │  │  ├─ l0.ts                  # 纯静态过滤（不做 DNS）
│  │  │  ├─ l1.ts                  # 可选 TCP 预筛
│  │  │  └─ l2.ts                  # mihomo 延迟
│  │  ├─ guard/
│  │  │  ├─ canary.ts              # 金丝雀
│  │  │  └─ drift.ts               # 漂移检测
│  │  ├─ scoring/score.ts          # EWMA / 综合评分
│  │  ├─ output/export.ts          # 导出近期可用节点
│  │  ├─ output/tested.ts          # 增量结果 → tested manifest/快照
│  │  ├─ test.ts                   # Stage 3 入口（testProxies 兼容返回）
│  │  └─ index.ts                  # 对外导出
│  ├─ tester/                      # 原有 Stage 3，被 L2 复用
│  ├─ parser/、proxy-compat.ts     # 原有解析与兼容清洗
│  └─ utils/pool.ts                # 统一并发池
├─ outputs/
│  ├─ {source}/nodp/               # 输入：已有去重产物
│  ├─ {source}/tested/             # CLI test 生成的兼容快照（manifest + snapshot）
│  └─ {source}/incremental/        # 增量缓存与导出
└─ tests/                          # vitest
```

## 5. 整体流程

```
readNodpDir(outputs/{source}/nodp/*_nodp.yaml)
  → fingerprint & dedupe
  → NodeStore.upsertMany
  → selectDue（到期节点 + 未到期抽样）
  → L0 纯静态过滤（域名一律放行）
  → L1 off / advisory / strict（UDP 直接跳过）
  → L2 mihomo 延迟（group delay + 专用 DNS + 分片多实例）
  → canary 判定本轮是否可信
  → drift 判定是否扩大下一轮抽样
  → 写回 NodeState 并 flush
  → 导出缓存中“近期验证可用”的全集
  → （test 入口）按 nodp 文件拆分为 tested 快照并最后提交 manifest
  → 清理超过 goneAfterDays 未再出现的节点
```

重要：导出的是**缓存里近期验证过可用**的全集，而不是本轮刚测的那部分。未到期节点沿用
上一轮结果。

`pnpm dev test --source` 写 tested 时沿用 available 导出集合（`lastOk` 在
`resultTtlHours` 内且 `failStreak < 3`），只是按 nodp 文件重新分组并按 `delayEwma`
排序；`mode: skipTest` 的节点不测速，按 `provider skipTest` 直接追加到结果。
`mode: unused` 不参与去重、测速和输出。

tested 的每个 report 结果包含 `fp / provider / mode / available / score /
latencyConfidence / state`，并额外生成 `tested/incremental-comparison.json`：
汇总 available 与 tested 的命中数、`missingFromTested`、`extraInTested` 和各文件计数。
需要核对时优先看这个文件，再按 `fp` 到 `available.json` / report 中查明细。

## 6. 节点指纹

同一节点每次必须得到同一个 key；`name` 等不影响可用性的字段必须排除。

```ts
const IGNORE = new Set(['name', 'udp', 'tfo', 'mptcp', 'ip-version']);
```

实现要求：

- `stableStringify` 递归排序对象 key，数组保持原顺序。
- `server` 统一小写，`port` 统一转数字。
- `uuid / password / sni / network / ws-opts / grpc-opts / reality-opts /
skip-cert-verify` 等字段必须参与指纹。
- 指纹使用 `sha1`，与 `AGENTS.md` 中的设计一致。

注意：增量指纹比 Stage 2 的 `dedupeKey` 更严格，二者用途不同。`dedupeKey` 用于聚合去重；
增量指纹用于缓存身份，协议细节变化必须让缓存失效。

## 7. 数据模型与存储

### 7.1 NodeState

```ts
export interface NodeState {
  fp: string;
  server: string;
  type: string;
  firstSeen: number;
  lastSeen: number;
  lastTest: number | null;
  lastOk: number | null;
  testCnt: number;
  okCnt: number;
  failStreak: number;
  delayEwma: number | null;
  speedEwma: number | null;
  nextTest: number;
  lastStage?: 'l0' | 'l1' | 'l2';
  lastError?: string;
}
```

所有时间戳为 **Unix 秒**。

### 7.2 NodeStore

```ts
export interface NodeStore {
  load(): Promise<void>;
  get(fp: string): NodeState | undefined;
  all(): IterableIterator<NodeState>;
  getRaw(fp: string): ClashProxy | undefined;
  upsertMany(items: Array<{ fp: string; raw: ClashProxy }>, now: number): void;
  update(fp: string, patch: Partial<NodeState>): void;
  deleteMany(fps: string[]): void;
  flush(): Promise<void>;
}
```

业务代码只依赖接口。默认实现是 `JsonNodeStore`；测试可用 `MemoryNodeStore`。

### 7.3 文件格式

缓存目录默认 `outputs/{source}/incremental/`：

```jsonc
// nodes.json —— 仅在新增/删除/raw 变化时重写
{ "version": 1, "nodes": { "<fp>": { /* 完整 Clash 节点 */ } } }

// state.json —— 每轮重写
{ "version": 1, "savedAt": 1730000000, "states": { "<fp>": { /* NodeState */ } } }
```

辅助文件：

- `state.json.bak`：上一版状态备份。
- `meta.json`：`lastFullAt` 等轮次元数据。
- `drift.json`：上一轮漂移判定结果。
- `.lock`：单写者锁，含 PID 与创建时间。

### 7.4 可靠性要求

- 原子写入：先写 `*.tmp`，再 `rename` 覆盖；覆盖前把旧文件复制为 `*.bak`。
- 主文件解析失败时回退 `.bak` 并告警；两者都失败才视为空缓存。
- `nodes.json` 与 `state.json` 各维护 dirty 标记，无变更不写盘。
- 只有主进程写缓存；mihomo 实例只返回结果。
- `SIGINT / SIGTERM` 时尝试 `flush()`。
- 文件带 `version`，结构变化在 `migrate.ts` 升级。
- 启动时可创建 `.lock`；锁超过 30 秒且有存活 PID 时拒绝启动，崩溃残留自动清理。

## 8. 状态与复测间隔

| 状态 | 判定                          | 复测间隔                            | delay 置信度 |
| ---- | ----------------------------- | ----------------------------------- | -----------: |
| NEW  | 从未测过                      | 立即                                |            0 |
| HOT  | 最近成功且成功率 >= 80%       | 1~2 小时                            |          1.0 |
| WARM | 成功率 30%~80%                | 4~6 小时                            |          1.0 |
| COLD | 连续失败 1 次                 | 6 小时左右                          |          0.5 |
| COLD | 连续失败 2 次                 | 6~12 小时                           |          0.2 |
| DEAD | 连续失败 >= 3 次              | 指数退避 24h → 48h → 96h，上限 7 天 |            0 |
| GONE | 超过 `goneAfterDays` 天未出现 | 删除                                |            0 |

```ts
export function nextInterval(
  failStreak: number,
  successRate: number,
  random: () => number = Math.random
): number {
  const H = 3600;
  let base: number;
  if (failStreak === 0) base = successRate >= 0.8 ? 1 * H : 4 * H;
  else if (failStreak < 3) base = 6 * H;
  else base = Math.min(24 * H * 2 ** (failStreak - 3), 7 * 86400);
  const jitter = 0.8 + random() * 0.4; // ±20%
  return Math.round(base * jitter);
}
```

必须保留抖动，避免大量节点在同一轮同时到期。

### 8.1 延迟置信度

`delayEwma` 与复测间隔是两个独立维度：

- `nextInterval` 只看 `failStreak` 和成功率，决定“多久后再测”。
- `delayEwma` 保存历史延迟，通过 `latencyConfidence` 决定“旧延迟在评分里还值多少”。
- 失败时**不修改** `delayEwma`，只降低置信度；成功一次后 `failStreak = 0`，置信度立即恢复。

```ts
export function latencyConfidence(
  state: Pick<NodeState, 'failStreak' | 'lastOk'>,
  context: { now?: number; resultTtlHours?: number } = {}
): number {
  const streakFactor =
    state.failStreak >= 3
      ? 0
      : state.failStreak === 2
        ? 0.2
        : state.failStreak === 1
          ? 0.5
          : 1;
  if (state.lastOk === null) return 0;
  if (context.now === undefined) return streakFactor;
  const ttl = (context.resultTtlHours ?? 12) * 3600;
  const freshness = Math.max(
    0,
    Math.min(1, 1 - (context.now - state.lastOk) / ttl)
  );
  return streakFactor * freshness;
}
```

评分时使用 `effectiveDelayScore = delayScore * latencyConfidence`。
置信度是派生值，不写入 `NodeState`，因此不需要缓存版本迁移。

## 9. 漏斗各层规范

### L0 静态过滤

- 剔除字段缺失、端口非法（0 或 > 65535）、不支持的 `type`。
- 剔除内网/保留地址：`10/8`、`172.16/12`、`192.168/16`、`127/8`、`169.254/16`、
  `0.0.0.0/8`、`100.64/10`、`198.18/15`、`::1`、`fc00::/7`、`fe80::/10` 等。
- **L0 不做任何 DNS 解析**：`server` 是域名时一律放行，交给 L2 的 mihomo 解析。
- 私网/保留地址只检查 IP 字面量；带 `dialer-proxy` 的链式节点跳过该检查，
  因为其 server 可能只能经前置节点访问。
- 复用 `src/proxy-compat.ts`：补 `vmess.alterId`、迁移浏览器指纹、校验必填字段、
  规范化 `http-opts`。非法节点在 L0 直接丢弃，不进入 mihomo。
- 不再做同 server 代表端口推断；不同端口可能是完全不同的服务。

### L1 TCP 预筛

- 可选，`mode` 三态：
  - `off`：L1 完全不执行，所有 L0 通过节点直接进 L2。
  - `advisory`：执行 L1，但失败节点仍进入 L2，只把 L1 通过/UDP 节点排在前面。
  - `strict`：L1 失败直接淘汰，仅用于明确追求速度的场景。
- 使用 `node:net` 的 `connect`，并发默认 800，超时默认 1500ms。
- 只对 TCP 协议生效；`hysteria / hysteria2 / tuic / wireguard` 等 UDP 协议必须跳过，
  直接进入 L2。
- 每个 TCP 节点独立探测，不再按 server 代表端口跳过其他端口。
- 带 `dialer-proxy` 的节点不应依赖 L1 的直连结果。
- 并发通过 `src/utils/pool.ts` 控制，禁止无限 `Promise.all`。
- 单节点失败不中断整轮。

### L2 mihomo 延迟

- 复用 `src/tester/mihomo.ts` 的 `testWithMihomo`：临时配置、节点改名 `p0/p1…`、
  `/group/{name}/delay`、非法节点按 `proxy N:` 剔除重试、进程清理都已实现。
- URL 固定默认 `http://www.gstatic.com/generate_204`，超时默认 5000ms。
- 优先调用 `/group/{name}/delay`；整组返回 500 `all proxies timeout` 视为全部失败，
  不再逐节点重测；接口不可用或其他错误才回退 `/proxies/{name}/delay`。
- 临时配置启用 `ipv6: true`，IPv4 与 IPv6 节点一起测。
- 临时配置写入 `unified-delay: true`、`log-level: silent`，并启用 `url-test` 测试组。
- DNS 只来自 `incremental.l2.dns`，不使用 `config.fix.dns` 或本机系统 DNS。
  默认配置应提供 IP 字面量的 `default-nameserver` 和专用的
  `proxy-server-nameserver`。
- 单批默认 800 个节点，避免一次塞几千个。
- `instances > 1` 时按 batch 分片，最多同时启动 `instances` 个 mihomo 进程；
  每个实例使用独立临时目录和 controller 端口。
- 启动失败时记录 warning，并对未测节点降级 TCP；UDP 节点标记 `skipped`，不写入可用结果。
- **L3 真实带宽测速未实现**：状态里 `speedEwma` 保持 `null`，评分按中位数处理。

## 10. 配置

增量配置是 `config.yaml` 顶层的可选 `incremental` 段。所有相对路径按 `config.yaml`
所在目录解析。缺省值写在 zod schema 中，不散落在业务代码里。

```yaml
incremental:
  # 输入/输出；省略时按 source 推导
  inputDir: ./outputs/{source}/nodp
  storeDir: ./outputs/{source}/incremental
  outputDir: ./outputs/{source}/incremental/available

  scheduler:
    sampleRatio: 0.08 # 未到期节点漂移抽样比例
    fullRunEveryHours: 24 # 定期全量校准
    goneAfterDays: 7
    resultTtlHours: 12 # 导出“可用”状态的保质期

  l0:
    enabled: true
    concurrency: 100

  l1:
    mode: advisory
    concurrency: 800
    timeoutMs: 1500

  l2:
    enabled: true
    url: http://www.gstatic.com/generate_204
    timeoutMs: 5000
    concurrency: 200
    instances: 2
    batchSize: 800
    groupDelay: true
    groupDelayTimeoutMs: 120000
    unifiedDelay: true
    logLevel: silent
    dns:
      enable: true
      ipv6: true
      use-hosts: true
      default-nameserver:
        - tls://223.5.5.5
        - tls://119.29.29.29
      nameserver:
        - https://doh.pub/dns-query
        - https://dns.alidns.com/dns-query
      proxy-server-nameserver:
        - https://doh.pub/dns-query
        - https://dns.alidns.com/dns-query

  guard:
    canaryCount: 15
    canaryFailThreshold: 0.5
    driftFailureThreshold: 0.2
    retryTimeoutMs: 5000

  scoring:
    profile: latency # latency | balanced | speed
```

现有配置中的 `test.mihomoPaths` / `test.mihomoPath` 仍用于选择内核；顺序不变：
当前平台数组 → `mihomoPath` → PATH。

## 11. 防误判机制

1. **漂移检测**：每轮从未到期节点随机抽 `sampleRatio` 复测。抽样失败率超过
   `driftFailureThreshold` 时，把 `drift.json` 标记为 `escalated`，下一轮抽样比例放大 3 倍，
   最多到 100%。
2. **金丝雀保护**：每轮从长期稳定节点中挑 `canaryCount` 个混入 L2。金丝雀失败率超过
   `canaryFailThreshold` 时，判定本轮环境异常，**丢弃本轮所有网络失败记录**，只应用成功结果。
3. **失败二次确认**：HOT 节点首次 L2 失败时，用 `retryTimeoutMs` 再测一次；确认失败才计一次失败。
4. **定期全量校准**：距离 `meta.json.lastFullAt` 超过 `fullRunEveryHours` 时自动全量；
   `--full` / `--force` 立即全量。
5. **结果 TTL**：导出时，超过 `resultTtlHours` 未成功复测的节点不输出。

## 12. 评分

延迟使用 EWMA，`alpha = 0.3`：

```ts
export const ewma = (prev: number | null, cur: number, alpha = 0.3) =>
  prev == null ? cur : alpha * cur + (1 - alpha) * prev;
```

评分档：

```
effectiveDelay = delayScore * latencyConfidence

latency  = (stability * 0.4 + effectiveDelay * 0.3) / 0.7
balanced = stability * 0.4 + speedScore * 0.3 + effectiveDelay * 0.3
speed    = stability * 0.2 + speedScore * 0.5 + effectiveDelay * 0.3
```

- `stability = okCnt / testCnt`。
- `delayScore`、`speedScore` 归一化到 `[0, 1]`。
- `latencyConfidence` 按第 8.1 节由 `failStreak` 和 `lastOk` 年龄派生；
  `failStreak >= 3` 时旧延迟不再参与评分。
- L2 默认 `latency`：没有速度数据时把 stability/delay 的权重重新归一化，避免 30% 权重被空数据稀释。
- `balanced`：保留原公式；没有 L3 数据时 `speedScore = 0.5`。
- `speed`：预留给 L3；速度数据存在时使用速度权重，缺失时回退 `latency`。
- 不在 L2 阶段写 `speedEwma`。评分只影响导出排序，不影响测速缓存。
- `scoreVersion = 2`；评分公式变化时递增，避免新旧导出结果被误比较。
- `available.json` / `summary.json` 记录 `scoreProfile`、`scoreVersion` 和每个节点的
  `speedSource: missing | measured`、`latencyConfidence`；`available.yaml` 的节点内容保持干净，
  不写自定义字段。
- 导出默认按 `score` 降序；分数只用于排序，不替代真实延迟。

## 13. 代码约定

- TypeScript `strict: true`，禁止 `any`（确需使用须加注释）。
- ESM；源码导入沿用现有无扩展名风格，构建产物由 tsdown 输出 `.mjs` / `.js`。
- 纯函数优先：指纹、间隔、评分、状态判定必须可单测。
- I/O 通过接口注入；测试不依赖外网或真实 mihomo。
- 所有网络探测必须有显式超时，并用 `AbortSignal` 清理。
- 日志走 `src/utils/logger.ts`，每轮输出各层输入/输出、耗时、金丝雀和漂移摘要。
- 子进程在 `SIGINT / SIGTERM / uncaughtException` 时清理，临时目录退出时删除。
- 不打印 `uuid / password / 订阅链接`。

## 14. 测试要求

必须覆盖：

- `fingerprint`：改名不变；改 `uuid/password/sni/network/ws-opts` 会变；key 顺序不影响结果。
- `nextInterval`：HOT/WARM/COLD/DEAD 边界、退避上限、抖动范围。
- `selectDue`：到期筛选、抽样比例、不重复、`full/force` 全量。
- `JsonNodeStore`：upsert、批量更新、GONE 清理、flush/load 往返、原子写入、损坏回退 `.bak`、
  版本迁移。
- `MemoryNodeStore`：与 `JsonNodeStore` 共用接口契约。
- L0：字段缺失、端口非法、内网 IP、域名不解析、`dialer-proxy` 私网 server 放行、
  `http-opts` 规范化、必填字段过滤。
- L1：TCP 成功/失败、UDP 跳过、同 server 不同端口各自探测、超时、
  `off / advisory / strict` 三态。
- L2：group delay 结果映射、全部超时不回退、接口失败回退逐节点、多批分片、
  专用 DNS/unified-delay/log-level、非法节点剔除、mihomo 启动失败降级 TCP。
- 金丝雀：失败率超阈值时丢弃网络失败记录。
- 漂移：抽样失败率超阈值时下一轮扩大抽样。
- 评分：`latency` / `balanced` / `speed` 三档，`latencyConfidence` 的 failStreak/freshness 边界，
  成功恢复、DEAD 屏蔽旧延迟，导出元数据。
- 导出：TTL、排序、只导出近期可用节点，记录 `scoreProfile` / `scoreVersion` / `speedSource`。
- CLI/runner：`--limit`、`--full`、`--force`、`--dir`、`--store-dir`。

真实环境验证：

1. 先用 `outputs/nodp` 的小目录跑 L0-L2。
2. 确认 `downloads/mihomo.exe` 存在后，用 `--limit 100` 跑真实 L2。
3. 再对 `outputs/jiedian/nodp` 做 500 节点基准，确认 group delay 生效后再全量。
4. **首次从旧 L0/L1 缓存切换时必须执行一次 `--all --force`**；旧的 DNS/L1 失败状态
   不会自动重新进入 L2。

## 15. 常见坑

- 名字变了被当成新节点：指纹必须排除 `name`。
- 同 IP 不同端口可能是不同服务，不能用代表端口推断其余端口。
- 缓存无限膨胀：必须执行 GONE 清理。
- 本机网络抖动导致批量降级：靠金丝雀拦截。
- UDP 协议被 TCP 预筛误杀：L1 必须按 `type` 跳过。
- 并发过高导致误判超时：观察“可用节点数”下降拐点。
- 文件描述符耗尽：启动时检查 `ulimit -n`。
- 换网络环境：用 `--full` 触发全量并重置 `nextTest`。
- mihomo 因单个非法节点启动失败：L2 必须按 `proxy N:` 剔除后重试，而不是整批降级。
- group delay 全部失败返回 500：应记为全部失败，不要误判为接口不可用再逐节点重测。

## 16. 操作边界

**可以做**：

- 新增/修改 `src/incremental/`、相关 CLI 和 `tests/`。
- 调整 `incremental` 默认值（需说明依据）。
- 补充文档和测试。

**需要先询问**：

- 修改 `NodeState` / 缓存文件结构（必须升 `version` 并写迁移）。
- 修改指纹算法（会使全部历史缓存失效）。
- 引入新的运行时依赖或数据库。
- 修改默认超时、并发等影响全局性能的参数。

**禁止**：

- 提交真实节点文件、缓存文件或含凭据的配置。
- 在日志中打印节点密码、`uuid`、订阅链接。
- 绕过金丝雀或二次确认。
- 对第三方测速地址发起无节制的高频请求。
- 在单元测试中依赖外网或真实 mihomo。

## 17. 验收指标

| 指标                   | 目标                                     |
| ---------------------- | ---------------------------------------- |
| 稳态增量轮次           | 明显短于全量 mihomo 测速                 |
| 每轮实际进入 L2 的数量 | 约为去重后总量的 1/3 ~ 1/5               |
| 去重收益               | 输出 dedupe 前后数量                     |
| 缓存准确性             | 抽样复测与缓存状态不一致率 < 5%          |
| 误判保护               | 金丝雀异常时失败记录不落盘               |
| L3                     | 未实现；`speedEwma` 保持为空，评分不惩罚 |

每轮必须输出统计摘要：输入文件数、原始节点数、去重后数量、到期/抽样数量、
L0/L1/L2 各层输入输出、成功/失败/跳过、金丝雀状态、漂移状态、耗时。

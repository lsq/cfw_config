# src/utils

本项目自写：

- `pool.ts` 并发池
- `fetch.ts` 带超时、计时的 fetch
- `logger.ts` 日志
- `github.ts` GitHub 地址识别与还原

复制自 https://github.com/lsq/cfw_config 的 `utils/`（运行 `pnpm vendor` 获取）。
`converter.ts` 已在本项目内修补，其余 vendor 文件仍保持原样：

- `converter.ts`：`http-opts.path` / `http-opts.headers` 输出为数组；合法 host 不再触发 JSON 解析告警；
  缺少 `cipher/password` 的 `ss://` 链接会被拒绝；输出前复用 `src/proxy-compat.ts` 做必填字段校验、
  浏览器指纹迁移和 SS2022 key 解码，非法节点直接跳过
- `jsyaml.ts`
- `utils.ts`
- `types/types.d.ts`
- `types/yaml.d.ts`

`pyyaml.ts` 是本项目自带的空桩，用来替换原仓库的同名文件。

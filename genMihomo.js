import { promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import axios from 'axios';
import yaml from 'js-yaml';
import lodash from 'lodash';
import {
  exportData,
  mihomoConfig,
  restartMihomo,
  createSymlink,
} from './get_newpac.js';
import { linkToClash } from './lib/converter.mjs';
import { getFlclashNode } from './lib/fetchFlclashnode.mjs';
import {
  resolveMihomoSource,
  readTestedSnapshot,
  isSnapshotFresh,
  providersHash,
  testConfigHash,
} from './mihomo-sources.js';

const { merge } = lodash;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const newline = /\r?\n/;
const trimText = /机场推荐：/;
const mihomoCfg = mihomoConfig();
const { env } = process;

const isCI = !!env.GITHUB_ACTIONS;
const defaultProxy = 'https://gh-proxy.org';
const flRepo = 'flclashnode/flclashnode.github.io';
const flRef = 'main';
const flclashUrl = `https://github.com/${flRepo}`;
const githubLink = `${flclashUrl}/tree/${flRef}/uploads`;
// const mihomoCfg = 'mihomo_config.yaml'
const downloading = new Map();

async function getFlclashProxies() {
  const result = await getFlclashNode({ githubLink });
  const proxyUrls = result
    ?.filter(
      (node) =>
        // console.log(path.extname(Object.values(node)[0]) === '.json'),
        !(path.extname(Object.values(node)[0]) === '.json')
    )
    ?.map((it) => {
      const key = Object.keys(it)[0];
      // if (!key) continue;
      const yamlOrNot = path.extname(it[key]) === '.yaml';
      return {
        name: `flNode${key}`,
        type: yamlOrNot ? 'yaml' : 'base64',
        url: [
          `${defaultProxy}/https://raw.githubusercontent.com/${flRepo}/${flRef}/${it[key]}`,
        ],
      };
    });

  return proxyUrls;
}
// ======================
// 工具函数
// ======================

function replaceProxyProviders(content, newBlock) {
  // fs.copyFileSync(configPath, configPath + '.bak');
  // const content = fs.readFileSync(configPath, 'utf8');
  const regex = /^proxy-providers:\s*\n(?:\s{2,}.*\n?)*/gm;

  if (!regex.test(content)) {
    // console.log(`content: ${content}`)
    throw new Error('proxy-providers block not found in config');
  }

  return replaceWithExp(regex, content, newBlock);
}

function extractKey(obj, key) {
  return obj?.[key] !== undefined ? { [key]: obj[key] } : undefined;
}

/**
 * @param {'merge'|'append'|'prepend'|'replace'} arrayStrategy
 *   - merge:   按索引深度合并（默认 lodash.merge 行为）
 *   - append:  将新数组元素追加到原数组末尾
 *   - prepend: 将新数组元素插入到原数组开头
 *   - replace: 直接用新数组替换旧数组
 */
function mergeReplaceWithExp(key, content, obj, arrayStrategy = 'merge') {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`^${escapedKey}:\\s*\\n(?:\\s{2,}.*\\n?)*`, 'gm');

  if (!regex.test(content)) {
    throw new Error(`${key} block not found in content`);
  }

  const block = extractYamlBlock(content, regex);
  if (!block) return content;

  const partial = yaml.load(block);
  const replace = extractKey(obj, key);

  // ✅ 核心改动：使用自定义合并代替 lodash.merge
  const merged = customMerge(partial, replace, arrayStrategy);

  let newBlock = yaml.dump(merged, {
    quotingType: '"',
    noRefs: true,
    indent: 2,
    sortKeys: false,
  });

  // 为含特殊字符的 key 加引号
  newBlock = newBlock.replace(
    /^(\s*)([^\s"][^\s"+.:]*[+.:]:*[^\s":]+(?::+[^\s":]+)*)\s*:/gm,
    '$1"$2":'
  );

  return replaceWithExp(regex, content, newBlock);
}

// ---------- 辅助函数 ----------

function extractYamlBlock(text, regex) {
  regex.lastIndex = 0;
  const match = regex.exec(text);
  return match ? match[0] : null;
}

function replaceWithExp(reg, content, newBlock) {
  return content.replace(reg, `${newBlock.trim()}\n`);
}

/**
 * 自定义深度合并，支持数组策略
 */
function customMerge(target, source, arrayStrategy) {
  if (source === undefined || source === null) return target;
  if (target === undefined || target === null) return source;

  // ✅ 数组处理：根据策略决定行为
  if (Array.isArray(target) && Array.isArray(source)) {
    switch (arrayStrategy) {
      case 'append':
        return [...target, ...source];
      case 'prepend':
        return [...source, ...target];
      case 'replace':
        return [...source];
      case 'merge':
      default:
        // 按索引深度合并（与 lodash.merge 一致）
        return source.reduce(
          (acc, val, idx) => {
            acc[idx] = customMerge(acc[idx], val, arrayStrategy);
            return acc;
          },
          [...target]
        );
    }
  }

  // 对象处理：递归深度合并
  if (isPlainObject(target) && isPlainObject(source)) {
    const result = { ...target };
    for (const key of Object.keys(source)) {
      result[key] = customMerge(result[key], source[key], arrayStrategy);
    }
    return result;
  }

  // 基本类型 / 类型不匹配：source 覆盖 target
  return source;
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

/**
 * 将对象格式化为 YAML 子块（作为某个顶级 key 的值）
 * @param {string} key - 顶级键名，如 'main'
 * @param {any} obj - 要序列化的 JavaScript 对象
 * @param {number} [baseIndent] - 子内容的缩进空格数（默认 2）
 * @returns {string} 格式化后的 YAML 字符串
 */
function objectToYamlSubBlock(key, obj, baseIndent = 2) {
  if (typeof key !== 'string' || !key) {
    throw new Error('key must be a non-empty string');
  }

  // 序列化对象为 YAML（不带顶层 key）
  let innerYaml = yaml.dump(obj, {
    quotingType: '"',
    indent: 2, // 每层嵌套缩进 2 空格（YAML 内部层级）
    noRefs: true, // 禁用引用（避免 &id / *id）
    lineWidth: -1, // 不自动折行
    skipInvalid: true, // 跳过无效值（如函数、undefined）
  });

  // 去除末尾可能的多余空行
  innerYaml = innerYaml.trimEnd();
  innerYaml = innerYaml.replace(
    /^(\s*)([^\s"][^\s"+.:]*[+.:]:*[^\s":]+(?::+[^\s":]+)*)\s*:/gm,
    '$1"$2":'
  );

  // 每行前面加上 baseIndent 个空格（用于作为子项）
  const indentedLines = innerYaml
    .split('\n')
    .map((line) => (line.trim() ? ' '.repeat(baseIndent) + line : ''));

  // 拼接成最终结果
  return `${key}:\n${indentedLines.join('\n')}`;
}

// 在生成 YAML 字符串阶段处理
function renderProxyProvider(name, config, template) {
  const lines = [`  ${name}:`];
  if (config.type === 'http' && template.providersAnchorUrl) {
    // 你可加个标志
    lines.push(`    <<: *${template.providersAnchorUrl}`);
  } else if (config.type === 'file' && template.providersAnchorFile) {
    lines.push(`    <<: *${template.providersAnchorFile}`);
  }
  if (
    config.type &&
    !(config.type === 'http' && template.providersAnchorUrl) &&
    !(config.type === 'file' && template.providersAnchorFile)
  ) {
    lines.push(`    type: ${config.type}`);
  }
  if (template.interval) {
    lines.push(`    interval: ${template.interval}`);
  }
  // if (config.type) lines.push(`    type: ${config.type}`);
  if (config.url) lines.push(`    url: ${config.url}`);
  if (config.path) {
    lines.push(
      `    path: ${
        template.providersDir ? `${template.providersDir}/` : './'
      }${config.path}`
    );
  }
  if (template.override) {
    const prefix = template.override?.['additional-prefix'] || '|';
    const overrideWithPrefix = {
      ...template.override,
      'additional-prefix': `${name}${prefix}`,
    };
    lines.push(
      `${objectToYamlSubBlock('    override', overrideWithPrefix, 6)}`
    );
  }
  return lines.join('\n');
}

async function reloadConfig() {
  const restartOrNot = await restartMihomo();
  if (restartOrNot) {
    console.log('重载mihomo配置成功！');
  }
}
/**
 * Base64 解码
 */
function base64Decode(str) {
  return Buffer.from(str.trim(), 'base64').toString('utf8');
}

function rmKeywords(str, reg) {
  return str.replace(reg, '');
}

// 如果多处同时调用此函数下载同一文件，可能出现竞态条件。如需防止重复下载，可加一个简单的内存锁
// 工具函数：下载文件
async function _downloadFileImpl(url, filename, useCache = false) {
  if (useCache) {
    try {
      // 检查文件是否存在且未过期（1天内）
      const stat = await fs.stat(filename);
      const ageMs = Date.now() - stat.mtimeMs;
      const oneDayMs = 24 * 60 * 60 * 1000;

      if (ageMs < oneDayMs) {
        // 文件存在且未超过一天，直接读取返回
        const cachedContent = await fs.readFile(filename, { encoding: 'utf8' });
        console.log(
          `✅ 使用缓存 [${filename}] (年龄: ${(ageMs / 3600000).toFixed(1)}h)`
        );
        return cachedContent;
      }
      // 文件存在但已过期，继续往下执行下载
      console.log(`⏰ 缓存已过期 [${filename}]，重新下载...`);
    } catch (err) {
      // 文件不存在或其他 stat 错误，继续往下执行下载
      if (err.code !== 'ENOENT') {
        console.warn(`⚠️ 检查文件状态失败 [${filename}]:`, err.message);
      }
    }
  }
  try {
    const res = await axios.get(url, { responseType: 'text' });
    const rawContent = res.data;
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, rawContent, { encoding: 'utf8' });
    return rawContent;
  } catch (err) {
    console.error(`❌ 下载失败 [${filename}] ${url}:`, err.message);
    return null;
  }
}

async function downloadFile(url, filename, useCache = false) {
  // 防止同一文件并发下载
  if (downloading.has(filename)) {
    return downloading.get(filename);
  }

  const promise = _downloadFileImpl(url, filename, useCache); // 将上面完整逻辑提取为此函数
  downloading.set(filename, promise);

  try {
    return await promise;
  } finally {
    downloading.delete(filename);
  }
}
/**
 * 通用本地文件处理器（支持不同解析策略）
 * @param {string[]} files - 文件路径列表
 * @param {function(string, string): any[]} parseFn - 解析函数 (content, filename) => proxy[]
 * @returns {Promise<any[]>} 合并后的 proxies 数组
 */
async function processLocalFiles(files, parseFn) {
  if (!files || files.length === 0) return [];

  const tasks = files.map(async (file) => {
    const content = await fs.readFile(file, 'utf8');
    const prefix = path.parse(file).name;
    const proxies = parseFn(content, file) || [];
    return {
      name: prefix,
      proxies: proxies.map((p) => ({
        ...p,
        name: `${prefix}|${rmKeywords(p.name, trimText)}`,
      })),
    };
  });

  const results = await Promise.all(tasks);
  // return results.flat();
  return results;
}

/**
 * 将订阅链接内容转换为 Clash proxies（需根据实际格式实现）
 * @param {string} content - 原始订阅内容
 * @returns {Array} proxy 对象数组
 */
function linkToConfig(content) {
  // TODO: 根据你的实际订阅格式实现（如 Surge/V2Ray/SS 等转 Clash）
  // 示例：假设内容是 Base64 编码的 YAML
  try {
    const lines = content
      .split(newline)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const clashStr = linkToClash(lines);
    // console.log('[linksToConfig] clashStr:', clashStr)
    const config = yaml.load(clashStr.data);
    return Array.isArray(config?.proxies) ? config.proxies : [];
    // console.log('[linksToConfig] dataObj:', dataObj)
    // console.log(`[linksToConfig] proxies(${proxies.length}):`, proxies)
  } catch (e) {
    console.warn('linkToClash 解析失败，跳过:', e.message);
    return [];
  }
}

/**
 * 将多行clash链接转化为标准yaml对象
 * @param {string} content - 原始订阅内容
 * @returns {Array} proxy 对象数组
 */

function base64ToClash(content) {
  // 处理为数组：分割换行符 -> 去除首尾空格 -> 过滤空行
  try {
    const decoded = base64Decode(content);

    // 返回对象以便后续处理（包含文件名和内容）
    // console.log(`${fileNameWithOutExt} lines: ${lines}, ${getType(lines)}`);
    const res = linkToConfig(decoded);
    return res;
  } catch (e) {
    console.warn('linkToClash 解析失败，跳过:', e.message);
    return [];
  }
}

/**
 * 检查 proxies 中是否存在重复的 server+port，并打印重复项
 * @param {Array} proxies - 代理列表 [{ name, server, port, ... }]
 */
function checkDuplicateProxies(proxies) {
  const map = new Map(); // key: "server:port", value: { names: [], exampleProxy }

  for (const proxy of proxies) {
    // 跳过没有 server/port 的条目（如 selector、url-test 等 group）
    if (!proxy.server || !proxy.port) continue;

    const key = `${proxy.server}:${proxy.port}`;
    if (!map.has(key)) {
      map.set(key, {
        names: [proxy.name],
        example: proxy,
      });
    } else {
      map.get(key).names.push(proxy.name);
    }
  }

  // 打印重复项
  let duplicateCount = 0;
  for (const [key, { names }] of map.entries()) {
    if (names.length > 1) {
      duplicateCount++;
      console.warn(`⚠️ 重复代理 (${key}):`);
      names.forEach((name) => console.warn(`   - ${name}`));
    }
  }

  if (duplicateCount > 0) {
    console.warn(
      `\n🔍 共发现 ${duplicateCount} 组重复代理（基于 server:port）\n`
    );
  } else {
    console.log('✅ 未发现重复代理（server:port 唯一）');
  }
}

/**
 * 将 URL 或域名列表转换为 mihomo nameserver-policy 配置对象
 * @param {string|string[]} inputs - 单个URL/域名，或URL/域名数组
 * @param {string|string[]} dnsServers - 单个DNS服务器地址，或多个DNS服务器地址数组
 * @returns {object} mihomo nameserver-policy 格式的对象
 */
function toNameserverPolicy(
  inputs,
  dnsServers = 'https://dns.alidns.com/dns-query#ecs=223.5.5.5/24&ecs-override=true'
) {
  const list = Array.isArray(inputs) ? inputs : [inputs];
  // 核心修改：统一将 dnsServers 转为数组，确保每个域名的值都是合法的 DNS 服务器数组
  const servers = Array.isArray(dnsServers) ? dnsServers : [dnsServers];

  const domains = list.map((input) => {
    try {
      const hostname = new URL(input).hostname;
      return `+.${hostname}`;
    } catch {
      const cleaned = input.replace(/^(https?:\/\/)/, '').split('/')[0];
      return cleaned.startsWith('+.') ? cleaned : `+.${cleaned}`;
    }
  });

  const uniqueDomains = [...new Set(domains)];

  const policy = {};
  uniqueDomains.forEach((domain) => {
    // 直接赋值完整的服务器数组，而非包装单元素数组
    policy[domain] = servers;
  });

  return policy;
}

/**
 * 生成可直接粘贴到 config.yaml 的文本（同步适配数组参数）
 */
function toYamlPolicy(inputs, dnsServers) {
  const policy = toNameserverPolicy(inputs, dnsServers);
  return Object.entries(policy)
    .map(
      ([domain, servers]) =>
        `    "${domain}":\n${servers.map((s) => `      - ${s}`).join('\n')}`
    )
    .join('\n');
}

// ======================
// Method 1: 修复策略
// ======================

async function processProvidersForMethod1(providers, options = {}) {
  const tasks = [];
  const downloadDir = options.downloadDir || path.join(__dirname, 'downloads');

  for (const provider of providers) {
    if (options.onlyMain && !provider.main) continue;
    for (const [index, url] of provider.url.entries()) {
      if (!provider.main && options.skipNodeProviders) continue;
      tasks.push(
        (async () => {
          const remoteFilename = path.basename(url.split(/[?#]/)[0]);
          const localFilename = `${provider.name}_${remoteFilename}`;
          const rawContent = await downloadFile(
            url,
            path.join(downloadDir, localFilename)
          );
          if (!rawContent) {
            console.warn(`⚠️ Provider [${provider.name}] 下载失败: ${url}`);
            return {
              isMain: false,
              proxies: [],
              mainConfig: null,
              name: `${provider.name}|${index}`,
            };
          }

          if (provider.main) {
            // 主配置：返回完整配置
            try {
              const mainConfig = yaml.load(rawContent);
              return { isMain: true, proxies: [], mainConfig };
            } catch (e) {
              console.error(`❌ 主配置 YAML 解析失败 [${url}]:`, e.message);
              return { isMain: false, proxies: [], mainConfig: null };
            }
          } else {
            // 普通 provider：提取 proxies
            let proxies = [];
            try {
              if (provider.type === 'yaml') {
                const cfg = yaml.load(rawContent);
                proxies = cfg?.proxies || cfg || [];
              } else if (provider.type === 'base64') {
                const cfg = base64ToClash(rawContent);
                proxies = cfg?.proxies || cfg || [];
              }
            } catch (e) {
              console.warn(
                `⚠️ Provider [${provider.name} - ${localFilename}] 解析失败:`,
                e.message
              );
            }
            if (!Array.isArray(proxies)) {
              console.log(`❌ proxies is not a array!!!`);
              console.log(`url: ${url} filename: ${localFilename}`);
              console.log(`proxies: ${JSON.stringify(proxies)}`);
            }
            proxies = proxies.map((p) => ({
              ...p,
              name: `${provider.name}${
                index > 0 ? index : ''
              }|${rmKeywords(p.name, trimText)}`,
            }));
            return {
              isMain: false,
              proxies,
              mainConfig: null,
              name: `${provider.name}|${index}`,
            };
          }
        })()
      );
    }
  }

  const results = await Promise.all(tasks);

  let mainConfig = null;
  // const allProxies = [];
  const allProxyGroup = [];

  for (const r of results) {
    if (r.isMain) {
      mainConfig = r.mainConfig;
    } else {
      // allProxies.push(...r.proxies);
      allProxyGroup.push({ name: r.name, proxies: r.proxies });
    }
  }

  return { mainConfig, allProxyGroup };
}

function sanitizeFileName(value) {
  return String(value).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
}

function testedGroupsFromSnapshot(snapshot, config, source) {
  const providers = source?.providers || config.providers || [];
  const providerInfo = new Map(
    providers.map((provider, index) => [
      sanitizeFileName(provider.name),
      { index, mode: provider.mode || 'normal', name: provider.name },
    ])
  );
  const groupBy = config.group?.by || 'provider';
  let files = [...snapshot.files];
  if (groupBy === 'provider') {
    files = files.filter((file) => {
      const info = providerInfo.get(file.key);
      return Boolean(info && info.mode !== 'unused');
    });
    files.sort((a, b) => {
      const ai = providerInfo.get(a.key)?.index ?? Number.MAX_SAFE_INTEGER;
      const bi = providerInfo.get(b.key)?.index ?? Number.MAX_SAFE_INTEGER;
      return ai - bi || a.key.localeCompare(b.key);
    });
  } else {
    files.sort((a, b) => a.key.localeCompare(b.key));
  }

  return files.map((file) => ({
    name: file.key,
    proxies: file.proxies.map((proxy) => ({
      ...proxy,
      name: `${file.key}|${proxy.name}`,
    })),
  }));
}

function uniqueProviderGroups(groups, mainConfig) {
  const used = new Set(
    (mainConfig['proxy-groups'] || []).map((group) => group.name)
  );
  return groups.map((group) => {
    const base = group.name;
    let name = base;
    for (let n = 2; used.has(name); n += 1) name = `${base}-${n}`;
    used.add(name);
    return { ...group, name };
  });
}

async function methodOne(config, context = {}) {
  const useTested = Boolean(context.useTested);
  const mainProviders = context.mainConfig
    ? []
    : context.sharedMainProviders?.length > 0
      ? context.sharedMainProviders
      : config.providers.filter((provider) => provider.main);
  const nodeProviders = config.providers.filter((provider) => !provider.main);
  const providersToRead = [
    ...mainProviders,
    ...(useTested ? [] : nodeProviders),
  ];
  const [providerResult, fileNameProxies, fileYamlProxies] = await Promise.all([
    processProvidersForMethod1(providersToRead, {
      skipNodeProviders: useTested,
      downloadDir: context.downloadDir,
    }),
    processLocalFiles(config.fileName || [], (content) =>
      linkToConfig(content)
    ),
    processLocalFiles(config.fileYaml || [], (content) => {
      try {
        const cfg = yaml.load(content);
        return cfg?.proxies || cfg || [];
      } catch (e) {
        console.warn('YAML 文件解析失败:', e.message);
        return [];
      }
    }),
  ]);

  const { mainConfig: downloadedMainConfig, allProxyGroup } = providerResult;
  let mainConfig = downloadedMainConfig;
  if (context.mainConfig) {
    try {
      mainConfig = yaml.load(await fs.readFile(context.mainConfig, 'utf8'));
    } catch (e) {
      throw new Error(
        `读取 method 1 主配置失败 ${context.mainConfig}: ${e.message}`
      );
    }
  }
  if (!mainConfig) {
    throw new Error(
      '未找到 method 1 主配置：请配置 providers[].main: true 或 sources.<id>.mainConfig'
    );
  }
  const providerGroups = uniqueProviderGroups(
    useTested && context.testedSnapshot
      ? testedGroupsFromSnapshot(
          context.testedSnapshot,
          config,
          context.source
        )
      : allProxyGroup,
    mainConfig
  );

  // 合并所有 proxies
  mainConfig.proxies = [
    ...(mainConfig.proxies || []),
    ...providerGroups.map((itm) => itm.proxies).flat(),
    ...fileNameProxies.map((itm) => itm.proxies).flat(),
    ...fileYamlProxies.map((itm) => itm.proxies).flat(),
  ];
  checkDuplicateProxies(mainConfig.proxies);
  const providersStrategy = config?.['groups-strategy']?.providers || {
    type: 'load-balance',
    interval: 300,
    lazy: true,
    strategy: 'consistent-hashing',
  };

  mainConfig['proxy-groups'] = [
    ...(mainConfig['proxy-groups'] || []),
    ...providerGroups.map((itm) => ({
      name: itm.name,
      ...providersStrategy,
      proxies: itm.proxies.map((i) => i.name),
    })),
    ...fileNameProxies.map((itm) => ({
      name: itm.name,
      type: 'select',
      proxies: itm.proxies.map((i) => i.name),
    })),
    ...fileYamlProxies.map((itm) => ({
      name: itm.name,
      type: 'select',
      proxies: itm.proxies.map((i) => i.name),
    })),
  ];

  const firstGroup = mainConfig['proxy-groups'][0];
  if (firstGroup) {
    firstGroup.proxies = [
      ...(firstGroup.proxies || []),
      ...providerGroups.map((itm) => itm.name),
      ...fileNameProxies.map((itm) => itm.name),
      ...fileYamlProxies.map((itm) => itm.name),
    ];
  }

  // 应用 fix.base
  if (config.fix?.base) {
    Object.assign(mainConfig, config.fix.base);
  }

  if (config.fix?.['rule-providers']) {
    mainConfig['rule-providers'] = Object.assign(
      {},
      mainConfig['rule-providers'] || {},
      config.fix['rule-providers']
    );
  }
  // 应用 rules
  if (config.fix?.rules) {
    mainConfig.rules = [...(mainConfig.rules || []), ...config.fix.rules];
  }

  // 输出最终配置
  // await exportData(mihomoCfg, mainConfig);
  console.log('✅ 方案一完成：config.yaml 已生成');
  let yamlConfig = yaml.dump(mainConfig, {
    quotingType: '"',
    indent: 2,
    noRefs: true,
    sortKeys: false, // 保持原有顺序
  });
  // 2. 使用正则，精准抓取包含特殊字符（如 +, :, .）且没有被引号包裹的 Key
  // 匹配规则：行首的空格 + (包含 + 或 : 或 . 的字符串) + 冒号 + 空格/换行
  yamlConfig = yamlConfig.replace(
    /^(\s*)([^\s"][^\s"+.:]*[+.:]:*[^\s":]+(?::+[^\s":]+)*)\s*:/gm,
    '$1"$2":'
  );
  return yamlConfig;
}

// ======================
// Method 2: 模板策略
// ======================

async function processProvidersForMethod2(providers) {
  const proxyProviders = {};

  const tasks = [];

  for (const provider of providers) {
    for (const [index, url] of provider.url.entries()) {
      const remoteFilename = path.basename(url);
      const localFilename = `${provider.name}_${remoteFilename}`;

      tasks.push(
        (async () => {
          // await downloadFile(url, `./downloads/${localFilename}`)
          return {
            name: `${provider.name}${index > 0 ? index : ''}`,
            url,
            path: localFilename,
          };
        })()
      );
    }
  }

  const results = await Promise.all(tasks);
  for (const r of results) {
    if (r) {
      proxyProviders[r.name] = {
        path: `${r.path}`,
        type: 'http',
        url: `${r.url}`,
      };
    }
  }

  return proxyProviders;
}

async function syncTestedFiles(snapshot, targetDir) {
  const parent = path.dirname(targetDir);
  const suffix = `${process.pid}-${Date.now()}`;
  const staging = path.join(parent, `.tested-${suffix}.tmp`);
  const backup = path.join(parent, `.tested-${suffix}.bak`);
  await fs.mkdir(staging, { recursive: true });
  try {
    for (const file of snapshot.files) {
      await fs.copyFile(
        file.yamlPath,
        path.join(staging, path.basename(file.yaml))
      );
    }
    let hadOld = false;
    try {
      await fs.rename(targetDir, backup);
      hadOld = true;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    try {
      await fs.rename(staging, targetDir);
    } catch (e) {
      if (hadOld) await fs.rename(backup, targetDir).catch(() => undefined);
      throw e;
    }
    if (hadOld) await fs.rm(backup, { recursive: true, force: true });
  } catch (e) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
}

function testedFileProviders(snapshot) {
  return Object.fromEntries(
    snapshot.files.map((file) => [
      file.key,
      {
        type: 'file',
        path: `tested/${path.basename(file.yaml)}`,
      },
    ])
  );
}

async function methodTwo(config, mihomoCfg, context = {}) {
  const useTested = Boolean(context.useTested);

  // 1. 获取模板
  let template;
  if (typeof config.templateset === 'number') {
    template = config.templates[config.templateset - 1];
  } else {
    template = config.templates.find((t) => t.name === config.templateset);
  }
  if (!template) throw new Error('模板未找到');

  // 2. 切换github 最快代理：优先用中间件的本机实测排序，失败回退 defaultProxy
  const mostFastProxy =
    (await getMostFastProxy(context.configPath, context.options)) ?? defaultProxy;
  // 下载模板为主配置
  const remoteFilename = path.basename(template.url);
  const localFilename = `${template.name}_${remoteFilename}`;
  const res = await downloadFile(
    isCI
      ? template.url
          ?.replace('gh-proxy.com/raw.githubusercontent.com/', 'github.com/')
          .replace('main', 'raw/refs/heads/main')
      : template.url?.replace(defaultProxy, mostFastProxy),
    path.join(__dirname, `downloads/${localFilename}`),
    true
  );
  if (!res) throw new Error(`主配置未下载成功!`);

  // 3. 构建 proxy-providers
  let proxyProviders;
  if (useTested) {
    if (!context.testedSnapshot) throw new Error('缺少 tested 结果');
    const providersDir = template.providersDir || 'proxy_providers';
    const mihomoCfgHome = path.dirname(path.resolve(mihomoCfg));
    const targetDir = path.join(mihomoCfgHome, providersDir, 'tested');
    await syncTestedFiles(context.testedSnapshot, targetDir);
    proxyProviders = testedFileProviders(context.testedSnapshot);
  } else {
    proxyProviders = await processProvidersForMethod2(config.providers);
  }

  let yamlStr = 'proxy-providers:\n';
  for (const [name, cfg] of Object.entries(proxyProviders)) {
    yamlStr += `${renderProxyProvider(name, cfg, template)}\n`;
  }

  // const mainConfig = yaml.load(res)
  // console.log(mainConfig['proxy-providers'])

  // mainConfig['proxy-providers'] = mainConfig['proxy-providers'] || {};

  // 合并远程 providers
  // Object.assign(mainConfig['proxy-providers'], proxyProvidersFromRemote);

  // 4. 处理本地文件（fileName + fileYaml）→ 作为 file provider
  if (!isCI) {
    const allLocalFiles = [
      ...(config.fileName || []),
      ...(config.fileYaml || []),
    ];
    const mihomoCfgHome = path.dirname(path.resolve(mihomoCfg));
    await createSymlink(
      path.join(__dirname, 'downloads'),
      path.join(mihomoCfgHome, template.providersDir)
    );
    // await fs.mkdir(template.providersDir, { recursive: true });

    for (const file of allLocalFiles) {
      const destPath = `${path.basename(file)}`;
      // 复制文件到 proxy_providers/
      // const content = await fs.readFile(file);
      // await fs.writeFile(destPath, content);
      await createSymlink(
        path.join(__dirname, file),
        path.join(__dirname, 'downloads', destPath)
      );

      const providerName =
        path.parse(file).name === 'default' ? 'back' : path.parse(file).name;
      yamlStr += `${renderProxyProvider(
        providerName,
        { type: 'file', path: destPath },
        template
      )}\n`;
    }
  }

  let mainConfig;

  mainConfig = replaceProxyProviders(res, yamlStr);

  if (process.platform == 'linux') {
    template.ipv6 = true;
    template.dns.ipv6 = true;
    template.tun.enable = true;
  }

  if (template.tun) {
    console.log('准备修改tun配置');
    mainConfig = mergeReplaceWithExp('tun', mainConfig, template);
  }

  console.log('准备修改ipv6配置');
  if (template.ipv6) {
    mainConfig = mainConfig.replace('ipv6: false', 'ipv6: true');
  }

  if (template.dns) {
    console.log('准备修改dns配置');
    // 2. 生成新的 policy
    const newPolicy = toNameserverPolicy(
      // ['https://fastgit.cc', 'https://gitproxy.mrhjx.cn'],
      mostFastProxy,
      [
        'https://dns.alidns.com/dns-query#ecs=223.5.5.5/24&ecs-override=true',
        'https://doh.pub/dns-query#ecs=223.5.5.5/24&ecs-override=true',
      ]
    );

    // 3. ✅ 核心：一行合并
    template.dns['nameserver-policy'] = merge(
      {},
      template.dns?.['nameserver-policy'] || {},
      newPolicy
    );
    mainConfig = mergeReplaceWithExp('dns', mainConfig, template);
  }

  if (template.rules) {
    const hostname = new URL(mostFastProxy).hostname;
    const proxyRule = `DOMAIN-SUFFIX,${hostname},DIRECT`;
    if (!template.rules.includes(proxyRule)) template.rules.push(proxyRule);
    mainConfig = mergeReplaceWithExp('rules', mainConfig, template, 'prepend');
  }

  // 匹配从 "# proxies:" 开始的连续注释行，去掉每行开头的 "# "
  const uncommented = mainConfig.replace(
    /(^|\n)# (proxies:(?:\r?\n# .*)*)/g,
    (match, prefix, block) => prefix + block.replace(/\n# /g, '\n')
  );

  mainConfig = uncommented.replaceAll(defaultProxy, mostFastProxy);

  // 5. 保存最终配置
  // await fs.writeFile(mihomoCfg, mainConfig);
  console.log('✅ 方案二完成：config.yaml 已生成');
  return mainConfig;
}

// ======================
// 主入口
// ======================

let pipelineImport;

async function loadPipeline() {
  const entry = path.join(__dirname, 'lib', 'index.mjs');
  try {
    await fs.access(entry);
  } catch {
    throw new Error(
      `需要先构建库入口: ${entry} 不存在，请运行 pnpm build`
    );
  }
  if (!pipelineImport) {
    pipelineImport = import(pathToFileURL(entry).href).catch((error) => {
      pipelineImport = undefined;
      throw error;
    });
  }
  return pipelineImport;
}

/**
 * 通过 GitHub 代理中间件取得本机实测最快的代理前缀。
 * 与 `pnpm dev proxy` / download 阶段同进程复用 `githubProxy.cache.json`、
 * single-flight 和评分排序，不再走 githubProxy.js 的固定源顺序试。
 * 失败或没有候选时返回 null，由调用方回退 defaultProxy。
 * `options.githubProxyResolver` 可注入（测试用），与 testRunner 同一套约定。
 */
async function getMostFastProxy(configPath, options = {}) {
  if (typeof options.githubProxyResolver === 'function') {
    try {
      return (await options.githubProxyResolver(configPath)) ?? null;
    } catch (e) {
      console.warn(
        `[mihomo] githubProxyResolver 失败，回退 ${defaultProxy}: ${e.message}`
      );
      return null;
    }
  }
  if (typeof configPath !== 'string' || !configPath) return null;
  try {
    const pipeline = await loadPipeline();
    if (typeof pipeline.loadConfig !== 'function' ||
        typeof pipeline.getRankedGithubProxies !== 'function') {
      console.warn('[mihomo] lib/index.mjs 未导出 GitHub 代理中间件，回退默认代理');
      return null;
    }
    const config = await pipeline.loadConfig(configPath);
    const ranked = await pipeline.getRankedGithubProxies(config.githubProxyConfig);
    const best = ranked[0];
    if (!best) {
      console.warn(`[mihomo] GitHub 代理中间件没有可用候选，回退 ${defaultProxy}`);
      return null;
    }
    console.log(
      `[mihomo] GitHub 代理中间件：${best.url}（${best.latency}ms，来源 ${best.sources.join(', ')}）`
    );
    return best.url;
  } catch (e) {
    console.warn(
      `[mihomo] GitHub 代理中间件失败，回退 ${defaultProxy}: ${e.message}`
    );
    return null;
  }
}

async function runTestForSource(resolved, configPath, options) {
  if (typeof options.testRunner === 'function') {
    await options.testRunner(resolved);
    return;
  }
  const runOptions = {
    config: configPath,
    source: resolved.id,
    ...(options.force ? { force: true } : {}),
    ...(options.engine ? { engine: options.engine } : {}),
    ...(options.groupBy ? { groupBy: options.groupBy } : {}),
    ...(options.skipApiFailed !== undefined
      ? { skipApiFailed: options.skipApiFailed }
      : {}),
  };
  let summary;
  if (typeof options.pipelineRunner === 'function') {
    summary = await options.pipelineRunner(runOptions);
  } else {
    const pipeline = await loadPipeline();
    if (typeof pipeline.run !== 'function') {
      throw new Error(
        'lib/index.mjs 未导出 run()，无法执行 testBeforeGenerate'
      );
    }
    summary = await pipeline.run(runOptions);
  }
  const files = summary && summary.test ? summary.test.files.length : 0;
  console.log(
    `[mihomo] source=${resolved.id} 同进程测速完成，tested 文件 ${files} 个`
  );
}

async function ensureTestedSnapshot(resolved, config, configPath, options) {
  const expected = {
    source: resolved.id,
    providersHash: providersHash(resolved.providers),
    testHash: testConfigHash(config, resolved.configDir),
  };
  const updateInterval = config.updateInterval ?? 0;
  let snapshot = await readTestedSnapshot(resolved.testedDir);
  if (isSnapshotFresh(snapshot, expected, updateInterval)) {
    console.log(`[mihomo] source=${resolved.id} 复用 tested 快照`);
    return snapshot;
  }

  console.log(`[mihomo] source=${resolved.id} tested 缺失或已过期，先运行测速`);
  try {
    await runTestForSource(resolved, configPath, options);
  } catch (error) {
    // CFW 刷新 profile 时可能并发触发多次解析；另一进程正在测速时直接复用
    // 已有快照，避免整个 profile 因缓存锁等待超时而失败。
    if (error?.code !== 'ELOCKTIMEOUT') throw error;
    const latest = await readTestedSnapshot(resolved.testedDir);
    const usable = [latest, snapshot].find(
      (item) =>
        item &&
        item.manifest.source === expected.source &&
        item.files.length > 0
    );
    if (!usable) throw error;
    console.warn(
      `[mihomo] source=${resolved.id} 另一轮测速正在进行，复用已有 tested 快照` +
        `（generatedAt=${usable.manifest.generatedAt}）`
    );
    return usable;
  }
  snapshot = await readTestedSnapshot(resolved.testedDir);
  if (!snapshot) {
    throw new Error(`source ${resolved.id} 测速后仍未生成 tested manifest`);
  }
  if (snapshot.manifest.source !== expected.source) {
    throw new Error(
      `source ${resolved.id} 测速后 manifest 来源不匹配: ${snapshot.manifest.source}`
    );
  }
  if (snapshot.files.length === 0) {
    throw new Error(`source ${resolved.id} 测速后 tested 结果为空`);
  }
  return snapshot;
}

async function genClashCfg(options = {}) {
  const miCfg = options.miCfg ?? mihomoCfg;
  try {
    const configPath = path.resolve(
      options.configPath ?? path.join(__dirname, 'config.yaml')
    );
    const configFile = await fs.readFile(configPath, 'utf8');
    const config = yaml.load(configFile);
    const sourceId = options.source ?? 'custom';
    const source = await resolveMihomoSource({
      config,
      configPath,
      sourceId,
    });
    const useTested = options.useTested ?? source.useTested;
    const testBeforeGenerate =
      options.testBeforeGenerate ?? source.testBeforeGenerate;
    const method = options.method ?? source.setting.method ?? config.method;
    const templateset =
      options.templateset ?? source.setting.templateset ?? config.templateset;
    const effectiveConfig = {
      ...config,
      method,
      templateset,
      providers: source.providers,
    };

    let testedSnapshot = null;
    if (useTested) {
      testedSnapshot = testBeforeGenerate
        ? await ensureTestedSnapshot(
            source,
            effectiveConfig,
            configPath,
            options
          )
        : await readTestedSnapshot(source.testedDir);
      if (!testedSnapshot) {
        throw new Error(
          `source ${sourceId} 没有 tested 结果，请先运行：` +
            `pnpm dev test --source ${sourceId} --config ${configPath}`
        );
      }
      if (testedSnapshot.manifest.source !== sourceId) {
        throw new Error(
          `tested manifest 来源不匹配: ${testedSnapshot.manifest.source} != ${sourceId}`
        );
      }
      if (testedSnapshot.files.length === 0) {
        throw new Error(
          `source ${sourceId} 的 tested 结果为空，请检查测速或重新运行 test`
        );
      }
    } else if (testBeforeGenerate) {
      console.warn(
        `[mihomo] useTested=false，忽略 testBeforeGenerate（source=${sourceId}）`
      );
    }
    console.log(
      `[mihomo] source=${sourceId} useTested=${useTested} ` +
        `providers=${source.providers.length} output=${source.outputDir}`
    );
    const context = {
      source,
      useTested,
      testedSnapshot,
      sharedMainProviders: (config.providers || []).filter(
        (provider) => provider.main
      ),
      mainConfig: source.mainConfig,
      downloadDir: source.downloadDir,
      configPath,
      options,
    };
    let generatedConfig;

    if (method === 1) {
      console.log('🚀 执行方案一：修复策略');
      generatedConfig = await methodOne(effectiveConfig, context);
    } else if (method === 2) {
      console.log('🚀 执行方案二：模板策略');
      generatedConfig = await methodTwo(effectiveConfig, miCfg, context);
    } else {
      throw new Error('method 必须为 1 或 2');
    }

    // 5. 保存最终配置
    if (!generatedConfig) {
      throw new Error(`generatedConfig: ${generatedConfig}`);
    }
    const sourceOutput = path.join(
      source.outputDir,
      'generated',
      'mihomo.yaml'
    );
    await fs.mkdir(path.dirname(sourceOutput), { recursive: true });
    await fs.writeFile(sourceOutput, generatedConfig);
    const outputPath = (process.platform === 'win32' && sourceId === 'custom') ? path.resolve('t_modified.yaml') : (options.miCfg
      ? path.resolve(options.miCfg)
      : sourceOutput);
    if (path.resolve(outputPath) !== path.resolve(sourceOutput)) {
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, generatedConfig);
    }
    // if (require('node:process').platform !== 'win32') await reloadConfig();
    return generatedConfig;
  } catch (error) {
    console.error('💥 执行出错:', error);
    // throw new Error(error.message)
    throw new Error(`${error.message}\n ${error.stack}`);
    // process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  genClashCfg({ source: 'custom' });
}

export {
  methodOne,
  methodTwo,
  genClashCfg,
  checkDuplicateProxies,
  base64Decode,
  linkToConfig,
};

import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import yaml from 'js-yaml';

const MANIFEST_FILE = '.manifest.json';
const DEFAULT_SOURCE_ID = 'custom';

function hashText(text) {
  return createHash('sha256').update(text).digest('hex');
}

function providersHash(providers) {
  return hashText(
    JSON.stringify(
      providers.map((provider) => ({
        name: provider.name,
        type: provider.type,
        url: provider.url,
        mode: provider.mode || 'normal',
        main: Boolean(provider.main),
      }))
    )
  );
}

function testConfigHash(config, _configDir) {
  return hashText(
    JSON.stringify({
      engine: config.test?.engine || 'mihomo',
      url: config.test?.url || 'https://www.gstatic.com/generate_204',
      timeout: config.test?.timeout ?? 5000,
      concurrency: config.test?.concurrency ?? 50,
      cacheFingerprint: config.test?.cacheFingerprint !== false,
      groupBy: config.group?.by || 'provider',
    })
  );
}

function normalizeProviders(raw, file) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`providers 必须是非空数组: ${file}`);
  }
  const seen = new Set();
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`providers[${index}] 不是对象: ${file}`);
    }
    const name = String(item.name || '').trim();
    if (!name) throw new Error(`providers[${index}].name 为空: ${file}`);
    if (seen.has(name)) {
      throw new Error(`provider name 重复: ${name} (${file})`);
    }
    seen.add(name);
    const type = item.type;
    if (type !== 'yaml' && type !== 'base64') {
      throw new Error(
        `providers[${index}].type 必须是 yaml 或 base64: ${file}`
      );
    }
    const url = Array.isArray(item.url)
      ? item.url.map(String)
      : [String(item.url || '')];
    if (url.length === 0 || url.some((value) => !/^https?:\/\//i.test(value))) {
      throw new Error(`providers[${index}].url 不是合法 http(s) 地址: ${file}`);
    }
    const mode = item.mode || 'normal';
    if (!['normal', 'skipTest', 'unused'].includes(mode)) {
      throw new Error(`providers[${index}].mode 非法: ${mode}`);
    }
    return { ...item, name, type, url, mode };
  });
}

async function loadProvidersFile(file) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (e) {
    throw new Error(`无法读取 providers 文件 ${file}: ${e.message}`);
  }
  let raw;
  try {
    raw = yaml.load(text, { json: true });
  } catch (e) {
    throw new Error(`providers 文件不是合法 YAML ${file}: ${e.message}`);
  }
  return normalizeProviders(raw, file);
}

async function loadModuleProviders(setting, sourceId, configDir) {
  if (!setting.module) {
    throw new Error(`source ${sourceId} 未配置 module`);
  }
  if (!setting.export) {
    throw new Error(`source ${sourceId} 未配置 export`);
  }
  if (
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(setting.module) &&
    !/^[A-Za-z]:[\\/]/.test(setting.module)
  ) {
    throw new Error(`source ${sourceId} 的 module 必须是本地文件路径`);
  }

  const moduleFile = path.resolve(configDir, setting.module);
  let imported;
  try {
    imported = await import(pathToFileURL(moduleFile).href);
  } catch (error) {
    throw new Error(
      `source ${sourceId} 无法加载模块 ${moduleFile}: ${error.message}`
    );
  }

  const generator = imported[setting.export];
  if (typeof generator !== 'function') {
    throw new Error(
      `source ${sourceId} 模块 ${moduleFile} 未导出函数: ${setting.export}`
    );
  }

  let generated;
  try {
    generated = await generator();
  } catch (error) {
    throw new Error(
      `source ${sourceId} 模块 ${setting.export}() 执行失败: ${error.message}`
    );
  }
  return normalizeProviders(generated, `${moduleFile}#${setting.export}()`);
}

function sourceSetting(config, sourceId) {
  const sources = config.sources || {};
  if (sources[sourceId]) return sources[sourceId];
  if (sourceId === DEFAULT_SOURCE_ID) {
    return {
      type: 'config',
      useTested: false,
      testBeforeGenerate: false,
    };
  }
  throw new Error(
    `未配置 source: ${sourceId}。请在 config.yaml.sources 中添加，或使用 custom`
  );
}

async function resolveMihomoSource(options) {
  const {
    config,
    configPath,
    sourceId = DEFAULT_SOURCE_ID,
  } = options;
  if (
    sourceId === '.' ||
    sourceId === '..' ||
    !/^[A-Za-z0-9._-]+$/.test(sourceId)
  ) {
    throw new Error(`source id 非法: ${sourceId}`);
  }
  const setting = sourceSetting(config, sourceId);
  const configDir = path.dirname(path.resolve(configPath));
  const downloadDir = path.resolve(
    configDir,
    config.downloadDir || './downloads'
  );
  const outputDir = path.resolve(
    configDir,
    config.outputDir || './outputs',
    sourceId
  );

  let providers;
  if (setting.type === 'config') {
    providers = normalizeProviders(config.providers, configPath);
  } else if (setting.type === 'file') {
    if (!setting.providersFile) {
      throw new Error(`source ${sourceId} 未配置 providersFile`);
    }
    providers = await loadProvidersFile(
      path.resolve(configDir, setting.providersFile)
    );
  } else if (setting.type === 'module') {
    providers = await loadModuleProviders(setting, sourceId, configDir);
  } else {
    throw new Error(`不支持的 source type: ${setting.type}`);
  }

  return {
    id: sourceId,
    setting,
    providers,
    configDir,
    downloadDir,
    outputDir,
    testedDir: path.join(outputDir, 'tested'),
    mainConfig: setting.mainConfig
      ? path.resolve(configDir, setting.mainConfig)
      : undefined,
    useTested: Boolean(setting.useTested),
    testBeforeGenerate: Boolean(setting.testBeforeGenerate),
  };
}

function parseManifestFile(value) {
  if (!value || typeof value !== 'object') return null;
  const fields = ['key', 'yaml', 'report', 'sha256', 'reportSha256'];
  if (fields.some((field) => typeof value[field] !== 'string')) return null;
  if (
    typeof value.total !== 'number' ||
    typeof value.ok !== 'number' ||
    typeof value.bypassed !== 'number'
  ) {
    return null;
  }
  return value;
}

async function readTestedSnapshot(testedDir) {
  const file = path.join(testedDir, MANIFEST_FILE);
  let raw;
  try {
    raw = await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`tested manifest 不是合法 JSON: ${file}`);
  }
  if (
    !data ||
    data.version !== 1 ||
    typeof data.source !== 'string' ||
    typeof data.providersHash !== 'string' ||
    typeof data.testHash !== 'string' ||
    !Array.isArray(data.files)
  ) {
    throw new Error(`tested manifest 格式不受支持: ${file}`);
  }

  const files = [];
  for (const item of data.files) {
    const entry = parseManifestFile(item);
    if (!entry) throw new Error(`tested manifest 文件项非法: ${file}`);
    const yamlPath = path.join(testedDir, entry.yaml);
    const reportPath = path.join(testedDir, entry.report);
    let text;
    let reportText;
    try {
      text = await fsp.readFile(yamlPath, 'utf8');
      reportText = await fsp.readFile(reportPath, 'utf8');
    } catch (e) {
      throw new Error(`tested 快照文件缺失: ${yamlPath}: ${e.message}`);
    }
    if (hashText(text) !== entry.sha256) {
      throw new Error(`tested 快照 hash 不匹配（可能正在更新）: ${yamlPath}`);
    }
    if (entry.reportSha256 && hashText(reportText) !== entry.reportSha256) {
      throw new Error(
        `tested report hash 不匹配（可能正在更新）: ${reportPath}`
      );
    }
    let parsed;
    try {
      parsed = yaml.load(text, { json: true });
    } catch (e) {
      throw new Error(`tested 文件不是合法 YAML ${yamlPath}: ${e.message}`);
    }
    const proxies = Array.isArray(parsed?.proxies) ? parsed.proxies : [];
    files.push({
      ...entry,
      yamlPath,
      reportPath,
      proxies,
    });
  }

  return { manifest: data, files };
}

function snapshotAgeMs(snapshot) {
  const generatedAt = Date.parse(snapshot.manifest.generatedAt);
  if (!Number.isFinite(generatedAt)) return Number.POSITIVE_INFINITY;
  return Date.now() - generatedAt;
}

function isSnapshotFresh(snapshot, expected, updateInterval) {
  if (!snapshot) return false;
  if (!Array.isArray(snapshot.files) || snapshot.files.length === 0)
    return false;
  if (snapshot.manifest.source !== expected.source) return false;
  if (snapshot.manifest.providersHash !== expected.providersHash) return false;
  if (snapshot.manifest.testHash !== expected.testHash) return false;
  if (updateInterval <= 0) return false;
  const age = snapshotAgeMs(snapshot);
  return age >= 0 && age < updateInterval;
}

export {
  DEFAULT_SOURCE_ID,
  MANIFEST_FILE,
  hashText,
  providersHash,
  testConfigHash,
  normalizeProviders,
  loadProvidersFile,
  sourceSetting,
  resolveMihomoSource,
  readTestedSnapshot,
  isSnapshotFresh,
  snapshotAgeMs,
};

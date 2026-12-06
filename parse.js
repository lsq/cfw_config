import { genClashCfg } from './genMihomo.js';
import { parseData } from './get_newpac.js';

export async function parse(
  raw,
  { axios, yaml, notify, console },
  { name, url, interval, selected }
) {
  /*
// 1. 记录主模块 console 的特征 (用于对比)
  const mainConsoleInfo = {
    constructor: console.constructor.name,
    hasLog: typeof console.log === 'function',
    isNative: console.constructor.name === 'Console'
  };
  console.log(`[MAIN] Console Info: ${JSON.stringify(mainConsoleInfo)}`);

  try {
    // 2. 调用子模块，传入 console
    // 注意：确保这里传进去的就是上面解构出来的 console
    const childReport = await parseData(console);
    // 3. 【关键步骤】如果子模块打印失败，我们用主模块的 console 把子模块的诊断报告写进文件！
    // 这样你就能在日志文件中看到为什么子模块失败了
    if (childReport) {
      console.log("[MAIN] Received Child Module Report:");
      console.log(childReport);
    }
  } catch (error) {
    // 如果子模块直接报错（比如 console 是 undefined），这里会捕获并写入日志
    console.error(`[MAIN] Error in parseData: ${error.message}`);
  }
  */

  // --------------------------
  // console.log(obj['proxy-groups'][0]['proxies'])
  // const free_pac = 'https://dgithub.xyz/Alvin9999/new-pac/wiki/ss%E5%85%8D%E8%B4%B9%E8%B4%A6%E5%8F%B7'
  // let {data, status} =  await axios.get(url)
  console.log(new Date().toLocaleString());
  console.log(`Name: ${name} -> Url: ${url}`);
  console.log(process.cwd(), ': ', process.report.getReport().header.osName);
  console.log('Node.js 版本:', process.version);
  console.log('Node.js 路径:', process.execPath);
  console.log('平台:', process.platform);
  console.log('架构:', process.arch);
  console.log('当前工作目录:', process.cwd());
  console.log('启动参数:', process.argv);
  console.log('环境变量:', process.env);
  console.log('进程 ID:', process.pid);
  console.log('父进程 ID:', process.ppid);
  console.log('执行目录:', process.execArgv);
  console.log('内存使用情况:', process.memoryUsage());
  console.log('运行时间 (秒):', process.uptime());

  const sourceOptions = {
    // 可按需覆盖 config.yaml.sources 中的值
    custom: { useTested: false, testBeforeGenerate: false },
    flClashNode: { useTested: false },
    jiedian: { useTested: true, testBeforeGenerate: true },
  };
  const sourceIds = new Set(['custom', 'flClashNode', 'jiedian']);

  if (sourceIds.has(name)) {
    console.log(`开始为${name}生成genClashCfg`);
    const newRaw = await genClashCfg({
      source: name,
      ...(sourceOptions[name] || {}),
    });
    console.log(`genClashCfg生成${name}成功...`);
    return newRaw;
  }

  const obj = yaml.parse(raw);
  const parsed = await parseData(console);
  const prependProxies = parsed.proxies;
  console.log(prependProxies);
  const prxoyNames = prependProxies.map((item) => item.name);
  // if (prependProxies) {
  obj.proxies = [...prependProxies, ...obj.proxies];
  // console.log(data)
  // axios.get(free_pac).then(function(res) {console.log(res)}).catch(function(err){console.log(err)})
  obj['proxy-groups'][0].proxies.push(...prxoyNames);
  // }
  obj['allow-lan'] = true;
  let yamlString = yaml.stringify(obj);
  yamlString = yamlString.replace(
    /^(\s*)([^\s"][^\s"+.:]*[+.:]:*[^\s":]+(?::+[^\s":]+)*)\s*:/gm,
    '$1"$2":'
  );
  return yamlString;
}

export default { parse };

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getPyodide = getPyodide;
exports.parsePyYaml = parsePyYaml;
const pyodide_1 = require("pyodide");
let pyodidePromise = null;
async function getPyodide() {
    if (pyodidePromise)
        return pyodidePromise;
    console.log('Pyodide 加载中（首次约 2-5 秒）...');
    pyodidePromise = (async () => {
        const py = await (0, pyodide_1.loadPyodide)({
            indexURL: `https://cdn.jsdelivr.net/pyodide/v${pyodide_1.version}/full/`,
        });
        // 步骤1: 加载 micropip（Pyodide 内置）
        await py.loadPackage('micropip');
        const micropip = py.pyimport('micropip');
        // 步骤2: 用自定义镜像安装 PyYAML（加速下载），失败则回退到官方 PyPI
        console.log('通过镜像安装 PyYAML...');
        try {
            await micropip.install('PyYAML', {
                index_url: 'https://pypi-mirror.siiway.top/pypi/simple/',
                trusted_host: 'pypi-mirror.siiway.top',
            });
        }
        catch (mirrorErr) {
            console.warn('PyPI mirror failed, falling back to official PyPI:', mirrorErr);
            await micropip.install('PyYAML');
        }
        console.log('PyYAML 安装完成！');
        return py;
    })();
    try {
        return await pyodidePromise;
    }
    catch (err) {
        console.error('Pyodide + PyYAML 加载失败:', err);
        pyodidePromise = null;
        throw new Error(`PyYAML 加载失败：${err.message}`);
    }
}
/** 解析 YAML（使用 PyYAML，100% 兼容） */
async function parsePyYaml(yamlText) {
    try {
        const py = await getPyodide();
        // Strip control chars except tab (\x09), LF (\x0A), CR (\x0D) — newlines are required for YAML structure
        const safeText = yamlText.replace(/[\x00-\x08\v\f\x0E-\x1F\x7F-\x9F]/g, '');
        // Pass YAML via globals.set to avoid string-interpolation injection issues
        py.globals.set('_yaml_input', safeText);
        const result = await py.runPythonAsync(`
import yaml
yaml.safe_load(_yaml_input) or {}
`);
        return result?.toJs({ dict_converter: Object.fromEntries }) || {};
    }
    catch (err) {
        console.error('PyYAML 解析错误:', err);
        throw err;
    }
}

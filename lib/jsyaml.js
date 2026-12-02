Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
let js_yaml = require("js-yaml");
// src/utils/jsyaml.ts
function parseJsYaml(yamlText) {
	try {
		return (0, js_yaml.load)(yamlText, { json: true }) || {};
	} catch (e) {
		console.warn("js-yaml 解析失败", e);
		return null;
	}
}
exports.parseJsYaml = parseJsYaml;

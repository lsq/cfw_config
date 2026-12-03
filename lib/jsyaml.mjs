import { load } from "js-yaml";
// src/utils/jsyaml.ts
function parseJsYaml(yamlText) {
	try {
		return load(yamlText, { json: true }) || {};
	} catch (e) {
		console.warn("js-yaml 解析失败", e);
		return null;
	}
}
export { parseJsYaml };

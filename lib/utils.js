Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
let ts_punycode = require("ts-punycode");
// src/utils/utils.ts
/**
* 将包含 IDN 的域名转换为 Punycode（每个标签独立转换）
* 输入： example-测试.你好-hello.com
* 输出： xn--example--6v8re75v.xn---hello-on9im40e.com
*/
function punycodeDomain(domain) {
	return domain.split(".").map((label) => {
		return /[^\x00-\x7F]/.test(label) ? `xn--${(0, ts_punycode.encode)(label)}` : label;
	}).join(".");
}
exports.punycodeDomain = punycodeDomain;

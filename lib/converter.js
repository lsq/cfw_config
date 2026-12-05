Object.defineProperties(exports, {
	__esModule: { value: true },
	[Symbol.toStringTag]: { value: "Module" }
});
let js_yaml = require("js-yaml");
const require_proxy_compat = require("./proxy-compat-DZEAa-ZF.js");
const require_jsyaml = require("./jsyaml.js");
const require_pyyaml = require("./pyyaml.js");
const require_utils = require("./utils.js");
// src/utils/converter.ts
let currentParser = "js";
const CIPHER_VALUES = [
	"none",
	"auto",
	"dummy",
	"aes-128-gcm",
	"aes-192-gcm",
	"aes-256-gcm",
	"lea-128-gcm",
	"lea-192-gcm",
	"lea-256-gcm",
	"aes-128-gcm-siv",
	"aes-256-gcm-siv",
	"2022-blake3-aes-128-gcm",
	"2022-blake3-aes-256-gcm",
	"aes-128-cfb",
	"aes-192-cfb",
	"aes-256-cfb",
	"aes-128-ctr",
	"aes-192-ctr",
	"aes-256-ctr",
	"chacha20",
	"chacha20-ietf",
	"chacha20-ietf-poly1305",
	"2022-blake3-chacha20-poly1305",
	"rabbit128-poly1305",
	"xchacha20-ietf-poly1305",
	"xchacha20",
	"aegis-128l",
	"aegis-256",
	"aez-384",
	"deoxys-ii-256-128",
	"rc4-md5"
];
function setParser(type) {
	currentParser = type;
}
function linkToClash(links, mode = "proxies") {
	let nodeStrings = linksToClashNodes(links);
	if (nodeStrings.length === 0) {
		const decodedLinks = tryDecodeBase64SubscriptionLinks(links);
		if (decodedLinks) nodeStrings = linksToClashNodes(decodedLinks);
	}
	if (nodeStrings.length === 0) return {
		success: false,
		data: "# 无有效节点 (请检查链接格式是否正确)\n# No valid node (please check link format)"
	};
	const content = nodeStrings.join("\n");
	if (mode === "payload") return {
		success: true,
		data: `payload:\n${content}`
	};
	if (mode === "none") return {
		success: true,
		data: content
	};
	return {
		success: true,
		data: `proxies:\n${content}`
	};
}
function linksToClashNodes(links) {
	return links.map((link) => {
		try {
			const node = parseUri(link.trim());
			return node ? generateClashNode(node) : null;
		} catch (e) {
			console.error(e);
			return null;
		}
	}).filter((node) => Boolean(node));
}
function tryDecodeBase64SubscriptionLinks(links) {
	const rawText = links.join("\n").trim();
	if (!rawText) return null;
	const normalized = rawText.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
	if (!/^[A-Z0-9+/=]+$/i.test(normalized)) return null;
	const decoded = decodeBase64Strict(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
	if (!decoded) return null;
	const decodedLinks = decoded.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	if (!decodedLinks.some((line) => /^[a-z][a-z0-9+.-]*:\/\//i.test(line))) return null;
	return decodedLinks;
}
async function clashToLink(yamlText) {
	try {
		yamlText = yamlText.replace(/[\x00-\x08\v\f\x0E-\x1F\x7F-\x9F]/g, "");
		let config;
		if (currentParser === "js") {
			config = require_jsyaml.parseJsYaml(yamlText);
			if (!config) return {
				success: false,
				data: "# js-yaml 解析失败，建议切换到 PyYAML 引擎\n# js-yaml failed, try PyYAML"
			};
		} else config = await require_pyyaml.parsePyYaml(yamlText);
		const candidates = [
			config?.proxies,
			config?.Proxy,
			config?.payload,
			...(() => {
				const providers = config?.["proxy-providers"];
				if (providers && typeof providers === "object" && !Array.isArray(providers)) return Object.values(providers).flatMap((p) => p?.proxies || p?.payload || []);
				return [];
			})(),
			Array.isArray(config) ? config : null
		].flat().filter(Boolean);
		const seen = /* @__PURE__ */ new Set();
		const proxies = [];
		for (const node of candidates) if (node?.name && node?.server && node?.port) {
			const key = `${node.type}|${node.name}|${node.server}|${node.port}`;
			if (!seen.has(key)) {
				seen.add(key);
				proxies.push(node);
			}
		}
		if (proxies.length === 0) return {
			success: false,
			data: "# 未检测到任何节点 (支持: proxies / payload / 节点数组)\n# No valid node found (Support: proxies / payload / nodes array)"
		};
		return {
			success: true,
			data: proxies.map((node) => generateUri(node)).filter(Boolean).join("\n")
		};
	} catch (e) {
		return {
			success: false,
			data: `# YAML 解析失败: ${e.message || e}\n# YAML parse failed: ${e.message || e}`
		};
	}
}
function parseUri(uri) {
	const head = uri.split("://")[0];
	switch (head) {
		case "ss": return URI_SS(uri);
		case "ssr": return URI_SSR(uri);
		case "vmess": return URI_VMESS(uri);
		case "vless": return URI_VLESS(uri);
		case "trojan": return URI_Trojan(uri);
		case "anytls": return URI_ANYTLS(uri);
		case "hysteria2":
		case "hy2": return URI_Hysteria2(uri);
		case "hysteria":
		case "hy": return URI_Hysteria(uri);
		case "tuic": return URI_TUIC(uri);
		case "wireguard":
		case "wg": return URI_Wireguard(uri);
		case "http": return URI_HTTP(uri);
		case "socks5": return URI_SOCKS(uri);
		default: throw new Error(`Unknown uri type: ${head}`);
	}
}
function getIfNotBlank(value, dft) {
	return value && value.trim() !== "" ? value : dft;
}
function getIfPresent(value, dft) {
	return value || dft;
}
/** mihomo 的 http-opts.path / http-opts.headers 要求数组。 */
function toStringSlice(value) {
	const out = (Array.isArray(value) ? value : [value]).filter((item) => item !== void 0 && item !== null && String(item).trim() !== "").map((item) => String(item));
	return out.length > 0 ? out : void 0;
}
function isPresent(value) {
	return value !== null && value !== void 0;
}
function trimStr(str) {
	return str ? str.trim() : str;
}
function isIPv4(address) {
	return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address);
}
function isIPv6(address) {
	if (!address.includes(":")) return false;
	const dcolon = (address.match(/::/g) || []).length;
	if (dcolon > 1) return false;
	const parts = address.split(":");
	if (parts.length < 3 || parts.length > 8) return false;
	const emptyCount = parts.filter((p) => p === "").length;
	if (dcolon === 0 && emptyCount > 0) return false;
	if (dcolon === 1) {
		if (emptyCount !== (address.startsWith("::") || address.endsWith("::") ? 2 : 1)) return false;
	}
	return parts.every((p) => p === "" || /^[0-9a-f]{1,4}$/i.test(p));
}
function decodeBase64OrOriginal(str) {
	try {
		const binary = atob(str);
		try {
			const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			return binary;
		}
	} catch {
		return str;
	}
}
function decodeUriComponentSafe(value) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}
function decodeBase64Strict(str) {
	try {
		const binary = atob(str);
		try {
			const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			return binary;
		}
	} catch {
		return null;
	}
}
function isCipherType(value) {
	return CIPHER_VALUES.includes(value);
}
function getCipher(str) {
	if (str !== void 0 && isCipherType(str)) return str;
	return "auto";
}
function URI_SS(line) {
	let content = line.split("ss://")[1];
	const rawName = line.includes("#") ? line.slice(line.indexOf("#") + 1) : void 0;
	const proxy = {
		name: rawName ? decodeURIComponent(rawName).trim() : "",
		type: "ss",
		server: "",
		port: 0
	};
	content = content.split("#")[0];
	let serverAndPortArray = content.match(/@([^/]*)(\/|$)/);
	let userInfoStr = decodeUriComponentSafe(decodeBase64OrOriginal(content.split("@")[0]));
	let query = "";
	if (!serverAndPortArray) {
		if (content.includes("?")) {
			const parsed = content.match(/^(.*)(\?.*)$/);
			content = parsed?.[1] ?? "";
			query = parsed?.[2] ?? "";
		}
		content = decodeBase64OrOriginal(content);
		if (query) {
			if (/(&|\?)v2ray-plugin=/.test(query)) {
				const v2rayPlugin = query.match(/(&|\?)v2ray-plugin=(.*?)(&|$)/)[2];
				if (v2rayPlugin) {
					proxy.plugin = "v2ray-plugin";
					proxy["plugin-opts"] = JSON.parse(decodeBase64OrOriginal(v2rayPlugin));
				}
			}
			content = `${content}${query}`;
		}
		userInfoStr = decodeUriComponentSafe(content.split("@")[0]);
		serverAndPortArray = content.match(/@([^/]*)(\/|$)/);
	}
	const serverAndPort = serverAndPortArray?.[1];
	const portIdx = serverAndPort?.lastIndexOf(":") ?? 0;
	proxy.server = serverAndPort?.substring(0, portIdx)?.replace(/^\[|\]$/g, "") ?? "";
	proxy.port = Number.parseInt(`${serverAndPort?.substring(portIdx + 1)}`.match(/\d+/)?.[0] ?? "0", 10);
	const userInfo = userInfoStr.match(/(^.*?):(.*$)/);
	if (!userInfo?.[1] || !userInfo[2]) throw new Error("Invalid Shadowsocks URI: missing cipher/password");
	proxy.cipher = getCipher(userInfo?.[1]);
	proxy.password = userInfo?.[2];
	if (content.indexOf("?plugin=") !== -1) {
		const pluginInfo = `plugin=${decodeURIComponent(content.split("?plugin=")[1].split("&")[0])}`.split(";");
		const params = {};
		for (const item of pluginInfo) {
			const [key, val] = item.split("=");
			if (key) params[key] = val || true;
		}
		switch (params.plugin) {
			case "obfs-local":
			case "simple-obfs":
				proxy.plugin = "obfs";
				proxy["plugin-opts"] = {
					mode: params.obfs,
					host: getIfNotBlank(params["obfs-host"])
				};
				break;
			case "v2ray-plugin":
				proxy.plugin = "v2ray-plugin";
				proxy["plugin-opts"] = {
					mode: "websocket",
					host: getIfNotBlank(params["obfs-host"]),
					path: getIfNotBlank(params.path),
					tls: getIfPresent(params.tls)
				};
				break;
			default: throw new Error(`Unsupported plugin option: ${params.plugin}`);
		}
	}
	if (/(&|\?)uot=(1|true)/i.test(query)) proxy["udp-over-tcp"] = true;
	if (/(&|\?)tfo=(1|true)/i.test(query)) proxy.tfo = true;
	if (!proxy.name) proxy.name = `SS ${proxy.server}:${proxy.port}`;
	return proxy;
}
function URI_SSR(line) {
	line = decodeBase64OrOriginal(line.split("ssr://")[1]);
	let splitIdx = line.indexOf(":origin");
	if (splitIdx === -1) splitIdx = line.indexOf(":auth_");
	const serverAndPort = line.substring(0, splitIdx);
	const server = serverAndPort.substring(0, serverAndPort.lastIndexOf(":"));
	const port = Number.parseInt(serverAndPort.substring(serverAndPort.lastIndexOf(":") + 1));
	const params = line.substring(splitIdx + 1).split("/?")[0].split(":");
	let proxy = {
		name: "SSR",
		type: "ssr",
		server,
		port,
		protocol: params[0],
		cipher: getCipher(params[1]),
		obfs: params[2],
		password: decodeBase64OrOriginal(params[3])
	};
	const other_params = {};
	const paramsArray = line.split("/?")[1]?.split("&") || [];
	for (const item of paramsArray) {
		const [key, val] = item.split("=");
		if (val?.trim().length > 0) other_params[key] = val.trim();
	}
	proxy = {
		...proxy,
		name: other_params.remarks ? decodeBase64OrOriginal(other_params.remarks).trim() : proxy.server ?? "",
		"protocol-param": getIfNotBlank(decodeBase64OrOriginal(other_params.protoparam || "").replace(/\s/g, "")),
		"obfs-param": getIfNotBlank(decodeBase64OrOriginal(other_params.obfsparam || "").replace(/\s/g, ""))
	};
	return proxy;
}
function URI_VMESS(line) {
	line = line.split("vmess://")[1];
	const hashIndex = line.indexOf("#");
	const fragment = hashIndex !== -1 ? decodeURIComponent(line.slice(hashIndex + 1)) : "";
	if (hashIndex !== -1) line = line.slice(0, hashIndex);
	let content = decodeBase64OrOriginal(line);
	if (/=\s*vmess/.test(content)) {
		const partitions = content.split(",").map((p) => p.trim());
		const params = {};
		for (const part of partitions) if (part.includes("=")) {
			const [key, val] = part.split("=");
			params[key.trim()] = val.trim();
		}
		const proxy = {
			name: partitions[0].split("=")[0].trim(),
			type: "vmess",
			server: partitions[1],
			port: Number.parseInt(partitions[2], 10),
			cipher: getCipher(getIfNotBlank(partitions[3], "auto")),
			uuid: partitions[4].match(/^"(.*)"$/)?.[1] || "",
			tls: params.obfs === "wss",
			udp: getIfPresent(params["udp-relay"]),
			tfo: getIfPresent(params["fast-open"]),
			"skip-cert-verify": isPresent(params["tls-verification"]) ? !params["tls-verification"] : void 0
		};
		if (isPresent(params.obfs)) {
			if (params.obfs === "ws" || params.obfs === "wss") {
				proxy.network = "ws";
				proxy["ws-opts"] = {
					path: (getIfNotBlank(params["obfs-path"]) || "\"/\"").match(/^"(.*)"$/)?.[1] || "/",
					headers: { Host: params["obfs-header"]?.match(/Host:\s*([a-zA-Z0-9-.]*)/)?.[1] || "" }
				};
			} else throw new Error(`Unsupported obfs: ${params.obfs}`);
		}
		return proxy;
	} else {
		let params = {};
		try {
			params = JSON.parse(content);
		} catch (e) {
			console.warn("[URI_VMESS] JSON.parse(content) failed, falling back to Shadowrocket parsing:", e);
			const match = /(^[^?]+?)\/?\?(.*)$/.exec(line);
			if (match) {
				const [_, base64Line, qs] = match;
				content = decodeBase64OrOriginal(base64Line);
				for (const addon of qs.split("&")) {
					const [key, valueRaw] = addon.split("=");
					const value = decodeURIComponent(valueRaw);
					if (!value.includes(",")) params[key] = value;
					else params[key] = value.split(",");
				}
				const contentMatch = /(^[^:]+):([^:]+?)@(.*):(\d+)$/.exec(content);
				if (contentMatch) {
					const [__, cipher, uuid, server, port] = contentMatch;
					params.scy = cipher;
					params.id = uuid;
					params.port = port;
					params.add = server;
				}
			}
		}
		const server = params.add;
		const port = Number.parseInt(getIfPresent(params.port), 10);
		if (!server || isNaN(port)) {
			console.warn("VMess node missing server or port, skipping");
			return null;
		}
		const proxy = {
			name: trimStr(params.ps) ?? trimStr(params.remarks) ?? trimStr(params.remark) ?? trimStr(fragment) ?? `VMess ${server}:${port}`,
			type: "vmess",
			server,
			port,
			cipher: getCipher(getIfPresent(params.scy, "auto")),
			uuid: params.id,
			tls: [
				"tls",
				true,
				1,
				"1"
			].includes(params.tls),
			"skip-cert-verify": isPresent(params.verify_cert) ? !params.verify_cert : void 0
		};
		proxy.alterId = Number.parseInt(getIfPresent(params.aid ?? params.alterId, 0), 10);
		if (proxy.tls && params.sni) proxy.servername = params.sni;
		let httpupgrade = false;
		if (params.net === "ws" || params.obfs === "websocket") proxy.network = "ws";
		else if (["http"].includes(params.net) || ["http"].includes(params.obfs) || ["http"].includes(params.type)) proxy.network = "http";
		else if (["grpc"].includes(params.net)) proxy.network = "grpc";
		else if (params.net === "httpupgrade") {
			proxy.network = "ws";
			httpupgrade = true;
		} else if (params.net === "h2" || proxy.network === "h2") proxy.network = "h2";
		if (proxy.network) {
			let transportHost = params.host ?? params.obfsParam;
			if (typeof transportHost === "string" && transportHost.trim().startsWith("{")) try {
				const parsedHost = JSON.parse(transportHost)?.Host;
				if (parsedHost) transportHost = parsedHost;
			} catch (e) {
				console.warn("[URI_VMESS] transportHost JSON.parse failed:", e);
			}
			let transportPath = params.path;
			if (proxy.network === "http") {
				if (transportHost) transportHost = Array.isArray(transportHost) ? transportHost[0] : transportHost;
				if (transportPath) transportPath = Array.isArray(transportPath) ? transportPath[0] : transportPath;
				else transportPath = "/";
			}
			if (transportPath || transportHost) {
				if (["grpc"].includes(proxy.network)) proxy[`grpc-opts`] = { "grpc-service-name": getIfNotBlank(transportPath) };
				else {
					const httpTransport = proxy.network === "http";
					const opts = {
						path: httpTransport ? toStringSlice(transportPath) ?? ["/"] : getIfNotBlank(transportPath),
						headers: { Host: httpTransport ? toStringSlice(transportHost) : getIfNotBlank(transportHost) }
					};
					if (httpupgrade) {
						opts["v2ray-http-upgrade"] = true;
						opts["v2ray-http-upgrade-fast-open"] = true;
					}
					switch (proxy.network) {
						case "ws":
							proxy["ws-opts"] = opts;
							break;
						case "http":
							proxy["http-opts"] = opts;
							break;
						case "h2": proxy["h2-opts"] = opts;
					}
				}
			} else delete proxy.network;
			if (proxy.tls && !proxy.servername && transportHost) proxy.servername = transportHost;
		}
		return proxy;
	}
}
/**
* VLess URL Decode.
*/
function URI_VLESS(line) {
	line = line.split("vless://")[1];
	let isShadowrocket = false;
	let parsed = /^(.*?)@(.*?):(\d+)\/?(\?(.*?))?(?:#(.*))?$/.exec(line);
	if (!parsed) {
		const match = line.match(/^([a-z0-9+/=]+)(\?.*?)?(#.*)?$/i);
		if (match) {
			const base64 = match[1];
			const query = match[2] || "";
			const hash = match[3] || "";
			try {
				const decoded = atob(base64) + query + hash;
				line = decoded;
				parsed = /^(.*?)@(.*?):(\d+)\/?(\?(.*?))?(?:#(.*))?$/.exec(decoded);
				isShadowrocket = true;
			} catch (e) {
				console.warn("Shadowrocket base64 decode failed:", e);
			}
		}
	}
	if (!parsed) throw new Error("Invalid VLESS URI");
	const [, uuidRaw, serverRaw, portStr, , addons = "", nameRaw] = parsed;
	const server = serverRaw.startsWith("[") && serverRaw.endsWith("]") ? serverRaw.slice(1, -1) : serverRaw;
	let uuid = uuidRaw;
	if (isShadowrocket) uuid = uuidRaw.replace(/^.*?:/g, "");
	const port = Number.parseInt(portStr, 10);
	uuid = decodeURIComponent(uuid);
	const name = decodeURIComponent(nameRaw || "");
	const proxy = {
		type: "vless",
		name: "",
		server,
		port,
		uuid
	};
	const params = {};
	for (const addon of addons.split("&")) {
		if (!addon) continue;
		const [key, valueRaw = ""] = addon.split("=");
		const value = decodeURIComponent(valueRaw);
		params[key.toLowerCase()] = value;
	}
	proxy.name = trimStr(name) || trimStr(params.remarks) || trimStr(params.remark) || `VLESS ${server}:${port}`;
	proxy.tls = params.security && params.security !== "none" || void 0;
	if (isShadowrocket && /^(TRUE|1)$/i.test(params.tls || "")) {
		proxy.tls = true;
		params.security = params.security ?? "reality";
	}
	proxy.servername = params.sni || params.peer || void 0;
	proxy.flow = params.flow || void 0;
	proxy["client-fingerprint"] = params.fp;
	proxy.alpn = params.alpn ? params.alpn.split(",").map((a) => a.trim()) : void 0;
	proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(params.allowinsecure || params.allowInsecure || params["skip-cert-verify"] || "");
	if (params.security === "reality") {
		const opts = {};
		if (params.pbk) opts["public-key"] = params.pbk;
		if (params.sid) opts["short-id"] = params.sid;
		if (params.spx) opts["spider-x"] = params.spx;
		if (params.pqv) opts["mldsa65-verify"] = params.pqv;
		if (params.ech) opts.ech = params.ech;
		if (Object.keys(opts).length > 0) proxy["reality-opts"] = opts;
	}
	let network = "tcp";
	if (params.type === "ws" || params.type === "websocket") network = "ws";
	else if (params.type === "http") network = "http";
	else if (params.type === "xhttp") network = "xhttp";
	else if (params.type === "grpc") network = "grpc";
	else if (params.type === "h2") network = "h2";
	proxy.network = network;
	if ([
		"ws",
		"http",
		"xhttp",
		"grpc",
		"h2"
	].includes(network)) {
		const opts = {};
		const host = params.host || params.obfsparam || params["obfs-param"];
		if (host) try {
			opts.headers = { Host: host };
			if (host.startsWith("{") && host.endsWith("}")) opts.headers = JSON.parse(host);
		} catch {
			opts.headers = { Host: host };
		}
		if (params.path) opts.path = params.path;
		if (network === "http") {
			opts.path = toStringSlice(params.path) ?? ["/"];
			if (opts.headers) {
				const headers = {};
				for (const [key, value] of Object.entries(opts.headers)) {
					const slice = toStringSlice(value);
					if (slice) headers[key] = slice;
				}
				opts.headers = Object.keys(headers).length > 0 ? headers : void 0;
			}
		}
		if (network === "ws" && params.headerType === "http") opts["v2ray-http-upgrade"] = true;
		if (Object.keys(opts).length > 0 && network !== "tcp") proxy[`${network}-opts`] = opts;
	}
	if (proxy.tls && !proxy.servername) {
		if (proxy["ws-opts"]?.headers?.Host) proxy.servername = proxy["ws-opts"].headers.Host;
		else if (proxy["http-opts"]?.headers?.Host) {
			const h = proxy["http-opts"].headers.Host;
			proxy.servername = Array.isArray(h) ? h[0] : h;
		}
	}
	return proxy;
}
function URI_Trojan(line) {
	line = line.split("trojan://")[1];
	const [, passwordRaw, serverRaw, , port, , addons = "", nameRaw] = /^(.*?)@(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line) || [];
	const server = serverRaw?.startsWith("[") && serverRaw?.endsWith("]") ? serverRaw.slice(1, -1) : serverRaw;
	let portNum = Number.parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	let password = passwordRaw;
	password = decodeURIComponent(password);
	let name = nameRaw;
	name = trimStr(decodeURIComponent(name)) ?? `Trojan ${server}:${portNum}`;
	const proxy = {
		type: "trojan",
		name,
		server,
		port: portNum,
		password
	};
	let host = "";
	let path = "";
	for (const addon of addons.split("&")) {
		const [key, valueRaw] = addon.split("=");
		const value = decodeURIComponent(valueRaw);
		switch (key) {
			case "type":
				if (["ws", "h2"].includes(value)) proxy.network = value;
				else proxy.network = "tcp";
				break;
			case "host":
				host = value;
				break;
			case "path":
				path = value;
				break;
			case "alpn":
				proxy.alpn = value ? value.split(",") : void 0;
				break;
			case "sni":
				proxy.sni = value;
				break;
			case "skip-cert-verify":
				proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
				break;
			case "fingerprint":
				proxy.fingerprint = value;
				break;
			case "fp":
				proxy.fingerprint = value;
				break;
			case "encryption":
				{
					const encryption = value.split(";");
					if (encryption.length === 3) proxy["ss-opts"] = {
						enabled: true,
						method: encryption[1],
						password: encryption[2]
					};
				}
				break;
			case "client-fingerprint": proxy["client-fingerprint"] = value;
		}
	}
	if (proxy.network === "ws") proxy["ws-opts"] = {
		headers: { Host: host },
		path
	};
	else if (proxy.network === "grpc") proxy["grpc-opts"] = { "grpc-service-name": path };
	return proxy;
}
function URI_ANYTLS(line) {
	line = line.split(/anytls:\/\//)[1];
	const [, passwordRaw, serverRaw, , port, , addons = "", nameRaw] = /^(.*?)@(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line) || [];
	const server = serverRaw?.startsWith("[") && serverRaw?.endsWith("]") ? serverRaw.slice(1, -1) : serverRaw;
	let portNum = parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	let password = passwordRaw;
	password = decodeURIComponent(password);
	const proxy = {
		type: "anytls",
		name: trimStr(decodeURIComponent(nameRaw || "")) || `anytls ${server}:${portNum}`,
		server,
		port: portNum,
		password
	};
	for (const addon of (addons || "").split("&")) {
		if (!addon) continue;
		const [key, valueRaw] = addon.split("=");
		const value = decodeURIComponent(valueRaw || "");
		switch (key) {
			case "sni":
				proxy.sni = value;
				break;
			case "alpn":
				proxy.alpn = value ? value.split(",").map((s) => s.trim()) : void 0;
				break;
			case "fp":
			case "fingerprint":
			case "client-fingerprint":
				proxy["client-fingerprint"] = value;
				break;
			case "skip-cert-verify":
			case "allowInsecure":
			case "allow_insecure":
				proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
				break;
			case "udp":
				proxy.udp = /^(TRUE|1)$/i.test(value);
				break;
			case "idle-session-check-interval":
				proxy["idle-session-check-interval"] = parseInt(value) || void 0;
				break;
			case "idle-session-timeout":
				proxy["idle-session-timeout"] = parseInt(value) || void 0;
				break;
			case "min-idle-session": proxy["min-idle-session"] = parseInt(value) || void 0;
		}
	}
	return proxy;
}
function URI_Hysteria2(line) {
	const hashIndex = line.indexOf("#");
	const mainPart = hashIndex !== -1 ? line.slice(0, hashIndex) : line;
	const namePart = hashIndex !== -1 ? line.slice(hashIndex + 1) : "";
	const name = decodeURIComponent(namePart) || "Hysteria2 Node";
	const core = mainPart.replace(/^(hysteria2|hy2):\/\//i, "");
	const atIndex = core.lastIndexOf("@");
	if (atIndex === -1) throw new Error("No password (auth) found in hysteria2 link");
	const passwordRaw = core.slice(0, atIndex);
	const addrAndQuery = core.slice(atIndex + 1);
	const password = decodeURIComponent(passwordRaw);
	const [addr, query = ""] = addrAndQuery.split("?");
	const params = new URLSearchParams(query);
	const colonIndex = addr.lastIndexOf(":");
	if (colonIndex === -1) throw new Error("No password (auth) found in hysteria2 link");
	const server = addr.slice(0, colonIndex)?.replace(/^\[|\]$/g, "");
	const port = parseInt(addr.slice(colonIndex + 1)) || 443;
	const proxy = {
		name: name.trim(),
		type: "hysteria2",
		server,
		port,
		password,
		...(params.get("insecure") === "1" || params.get("skip-cert-verify") === "1" || /true/i.test(params.get("skip-cert-verify") || "")) && { "skip-cert-verify": true },
		...params.get("sni") && { sni: params.get("sni") },
		...params.get("obfs") && { obfs: params.get("obfs") },
		...params.get("obfs-password") && { "obfs-password": params.get("obfs-password") }
	};
	if (params.has("alpn")) proxy.alpn = params.get("alpn").split(",").map((a) => a.trim()).filter(Boolean);
	if (params.has("fp") || params.has("fingerprint")) proxy.fingerprint = params.get("fp") || params.get("fingerprint");
	if (params.has("pinSHA256")) proxy.fingerprint = params.get("pinSHA256");
	return proxy;
}
function URI_Hysteria(line) {
	line = line.split(/(hysteria|hy):\/\//)[2];
	const [, server, , port, , addons = "", nameRaw] = /^(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line);
	let portNum = parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	const proxy = {
		type: "hysteria",
		name: trimStr(decodeURIComponent(nameRaw || "")) || `Hysteria ${server}:${portNum}`,
		server,
		port: portNum
	};
	let peerFallback;
	for (const addon of addons.split("&")) {
		let [key, value] = addon.split("=");
		key = key.replace(/_/g, "-");
		value = decodeURIComponent(value);
		switch (key) {
			case "alpn":
				proxy.alpn = value ? value.split(",") : void 0;
				break;
			case "insecure":
			case "skip-cert-verify":
				proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
				break;
			case "auth":
				proxy["auth-str"] = value;
				break;
			case "mport":
				proxy.ports = value;
				break;
			case "obfsParam":
				proxy.obfs = value;
				break;
			case "upmbps":
				proxy.up = value;
				break;
			case "downmbps":
				proxy.down = value;
				break;
			case "obfs":
				proxy.obfs = value || "";
				break;
			case "fast-open":
				proxy["fast-open"] = /^(TRUE|1)$/i.test(value);
				break;
			case "peer":
				peerFallback = value;
				break;
			case "recv-window-conn":
				proxy["recv-window-conn"] = parseInt(value);
				break;
			case "recv-window":
				proxy["recv-window"] = parseInt(value);
				break;
			case "ca":
				proxy.ca = value;
				break;
			case "ca-str":
				proxy["ca-str"] = value;
				break;
			case "disable-mtu-discovery":
				proxy["disable-mtu-discovery"] = /^(TRUE|1)$/i.test(value);
				break;
			case "fingerprint":
				proxy.fingerprint = value;
				break;
			case "protocol":
				proxy.protocol = value;
				break;
			case "sni": proxy.sni = value;
		}
	}
	if (!proxy.sni && peerFallback) proxy.sni = peerFallback;
	if (peerFallback && peerFallback !== proxy.sni) proxy.peer = peerFallback;
	if (!proxy.protocol) proxy.protocol = "udp";
	return proxy;
}
function URI_TUIC(line) {
	line = line.split(/tuic:\/\//)[1];
	const [, uuid, passwordRaw, server, , port, , addons = "", nameRaw] = /^(.*?):(.*?)@(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line) || [];
	let portNum = Number.parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	const password = decodeURIComponent(passwordRaw);
	const proxy = {
		type: "tuic",
		name: trimStr(decodeURIComponent(nameRaw || "")) || `TUIC ${server}:${port}`,
		server,
		port: portNum,
		password,
		uuid
	};
	for (const addon of addons.split("&")) {
		let [key, value] = addon.split("=");
		key = key.replace(/_/g, "-");
		value = decodeURIComponent(value);
		switch (key) {
			case "token":
				proxy.token = value;
				break;
			case "ip":
				proxy.ip = value;
				break;
			case "heartbeat-interval":
				proxy["heartbeat-interval"] = parseInt(value);
				break;
			case "alpn":
				proxy.alpn = value ? value.split(",") : void 0;
				break;
			case "disable-sni":
				proxy["disable-sni"] = /^(TRUE|1)$/i.test(value);
				break;
			case "reduce-rtt":
				proxy["reduce-rtt"] = /^(TRUE|1)$/i.test(value);
				break;
			case "request-timeout":
				proxy["request-timeout"] = parseInt(value);
				break;
			case "udp-relay-mode":
				proxy["udp-relay-mode"] = value;
				break;
			case "congestion-controller":
				proxy["congestion-controller"] = value;
				break;
			case "max-udp-relay-packet-size":
				proxy["max-udp-relay-packet-size"] = parseInt(value);
				break;
			case "fast-open":
				proxy["fast-open"] = /^(TRUE|1)$/i.test(value);
				break;
			case "skip-cert-verify":
				proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
				break;
			case "max-open-streams":
				proxy["max-open-streams"] = parseInt(value);
				break;
			case "sni":
				proxy.sni = value;
				break;
			case "allow-insecure": proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
		}
	}
	return proxy;
}
function URI_Wireguard(line) {
	line = line.split(/(wireguard|wg):\/\//)[2];
	const [, , privateKeyRaw, server, , port, , addons = "", nameRaw] = /^((.*?)@)?(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line);
	let portNum = Number.parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	const privateKey = decodeURIComponent(privateKeyRaw);
	const proxy = {
		type: "wireguard",
		name: trimStr(decodeURIComponent(nameRaw || "")) || `WireGuard ${server}:${port}`,
		server,
		port: portNum,
		"private-key": privateKey,
		udp: true
	};
	for (const addon of addons.split("&")) {
		let [key, value] = addon.split("=");
		key = key.replace(/_/g, "-");
		value = decodeURIComponent(value);
		switch (key) {
			case "address":
			case "ip":
				value.split(",").map((i) => {
					const ip = i.trim().replace(/\/\d+$/, "").replace(/^\[/, "").replace(/\]$/, "");
					if (isIPv4(ip)) proxy.ip = ip;
					else if (isIPv6(ip)) proxy.ipv6 = ip;
				});
				break;
			case "publickey":
				proxy["public-key"] = value;
				break;
			case "allowed-ips":
				proxy["allowed-ips"] = value.split(",");
				break;
			case "pre-shared-key":
				proxy["pre-shared-key"] = value;
				break;
			case "reserved":
				{
					const parsed = value.split(",").map((i) => Number.parseInt(i.trim(), 10)).filter((i) => Number.isInteger(i));
					if (parsed.length === 3) proxy.reserved = parsed;
				}
				break;
			case "udp":
				proxy.udp = /^(TRUE|1)$/i.test(value);
				break;
			case "mtu":
				proxy.mtu = Number.parseInt(value.trim(), 10);
				break;
			case "dialer-proxy":
				proxy["dialer-proxy"] = value;
				break;
			case "remote-dns-resolve":
				proxy["remote-dns-resolve"] = /^(TRUE|1)$/i.test(value);
				break;
			case "dns": proxy.dns = value.split(",");
		}
	}
	return proxy;
}
function URI_HTTP(line) {
	line = line.split(/(http|https):\/\//)[2];
	const [, , authRaw, server, , port, , addons = "", nameRaw] = /^((.*?)@)?(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line);
	let portNum = Number.parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	let auth = authRaw;
	if (auth) auth = decodeURIComponent(auth);
	const proxy = {
		type: "http",
		name: trimStr(decodeURIComponent(nameRaw || "")) || `HTTP ${server}:${portNum}`,
		server,
		port: portNum
	};
	if (auth) {
		const [username, password] = auth.split(":");
		proxy.username = username;
		proxy.password = password;
	}
	for (const addon of addons.split("&")) {
		let [key, value] = addon.split("=");
		key = key.replace(/_/g, "-");
		value = decodeURIComponent(value);
		switch (key) {
			case "tls":
				proxy.tls = /^(TRUE|1)$/i.test(value);
				break;
			case "fingerprint":
				proxy.fingerprint = value;
				break;
			case "skip-cert-verify":
				proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
				break;
			case "ip-version": if ([
				"dual",
				"ipv4",
				"ipv6",
				"ipv4-prefer",
				"ipv6-prefer"
			].includes(value)) proxy["ip-version"] = value;
			else proxy["ip-version"] = "dual";
		}
	}
	return proxy;
}
function URI_SOCKS(line) {
	line = line.split(/socks5:\/\//)[1];
	const [, , authRaw, server, , port, , addons = "", nameRaw] = /^((.*?)@)?(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*))?$/.exec(line);
	let portNum = Number.parseInt(`${port}`, 10);
	if (isNaN(portNum)) portNum = 443;
	let auth = authRaw;
	if (auth) auth = decodeURIComponent(auth);
	const proxy = {
		type: "socks5",
		name: trimStr(decodeURIComponent(nameRaw || "")) || `SOCKS5 ${server}:${portNum}`,
		server,
		port: portNum
	};
	if (auth) {
		const [username, password] = auth.split(":");
		proxy.username = username;
		proxy.password = password;
	}
	for (const addon of addons.split("&")) {
		let [key, value] = addon.split("=");
		key = key.replace(/_/g, "-");
		value = decodeURIComponent(value);
		switch (key) {
			case "tls":
				proxy.tls = /^(TRUE|1)$/i.test(value);
				break;
			case "fingerprint":
				proxy.fingerprint = value;
				break;
			case "skip-cert-verify":
				proxy["skip-cert-verify"] = /^(TRUE|1)$/i.test(value);
				break;
			case "udp":
				proxy.udp = /^(TRUE|1)$/i.test(value);
				break;
			case "ip-version": if ([
				"dual",
				"ipv4",
				"ipv6",
				"ipv4-prefer",
				"ipv6-prefer"
			].includes(value)) proxy["ip-version"] = value;
			else proxy["ip-version"] = "dual";
		}
	}
	return proxy;
}
function generateClashNode(node) {
	const clashNode = {
		name: node.name || `${node.type?.toUpperCase() || "Node"} ${node.server}:${node.port}`,
		type: node.type,
		server: node.server ? require_utils.punycodeDomain(node.server) : node.server,
		port: node.port
	};
	const handled = /* @__PURE__ */ new Set([
		"name",
		"server",
		"port",
		"type"
	]);
	for (const field of Object.keys(node)) {
		if (handled.has(field) || field.startsWith("_")) continue;
		if (node[field] !== void 0 && node[field] !== null && node[field] !== "") clashNode[field] = node[field];
	}
	if (node.sni && !clashNode.servername) clashNode.servername = node.sni;
	const cleanEmpty = (obj) => {
		if (obj === null || obj === void 0) return void 0;
		if (Array.isArray(obj)) {
			const arr = obj.map(cleanEmpty).filter((v) => v !== void 0 && v !== null);
			return arr.length > 0 ? arr : void 0;
		}
		if (typeof obj === "object") {
			const cleaned = {};
			for (const [k, v] of Object.entries(obj)) {
				const cv = cleanEmpty(v);
				if (cv !== void 0 && cv !== null && cv !== "" && (typeof cv !== "object" || Object.keys(cv).length > 0)) cleaned[k] = cv;
			}
			return Object.keys(cleaned).length > 0 ? cleaned : void 0;
		}
		return obj;
	};
	const cleaned = cleanEmpty(clashNode);
	if (!cleaned) return null;
	const prepared = require_proxy_compat.prepareProxyForClash(cleaned);
	if (prepared.errors.length > 0) {
		console.error(`Invalid ${cleaned.type} node ${cleaned.name ?? ""}: ${prepared.errors.join(", ")}`);
		return null;
	}
	return `- ${(0, js_yaml.dump)(prepared.proxy, { indent: 2 }).trim().split("\n").map((line, i) => i === 0 ? line : `  ${line}`).join("\n")}`;
}
function utf8ToBase64(str) {
	const bytes = new TextEncoder().encode(str);
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}
function generateUri(node) {
	const name = encodeURIComponent(node.name || "Node");
	const server = node.server ? require_utils.punycodeDomain(node.server) : node.server;
	const port = node.port;
	switch (node.type) {
		case "ss": return `ss://${utf8ToBase64(`${node.cipher || "auto"}:${node.password || ""}`)}@${server}:${port}#${name}`;
		case "vmess":
			const vmess = {
				v: "2",
				ps: node.name,
				add: server,
				port,
				id: node.uuid,
				aid: node.alterId || 0,
				scy: node.cipher || "auto",
				net: node.network || "tcp",
				type: "none",
				host: node["ws-opts"]?.headers?.Host || "",
				path: node["ws-opts"]?.path || node["grpc-opts"]?.["grpc-service-name"] || "",
				tls: node.tls ? "tls" : "none",
				sni: node.servername || "",
				alpn: node.alpn?.join(",") || "",
				fp: node.fingerprint || node["client-fingerprint"] || ""
			};
			return `vmess://${utf8ToBase64(JSON.stringify(vmess))}`;
		case "vless":
			const link = `vless://${node.uuid}@${server}:${port}`;
			const params = new URLSearchParams();
			params.set("type", node.network || "tcp");
			params.set("encryption", "none");
			if (node.flow) params.set("flow", node.flow);
			if (node[`${node.network}-opts`]) Object.entries(node[`${node.network}-opts`]).forEach(([key, value]) => {
				params.append(key, String(value));
			});
			if (node.tls || node["reality-opts"]) {
				const isReality = !!node["reality-opts"];
				params.set("security", isReality ? "reality" : "tls");
				if (node.servername || node.sni) params.set("sni", node.servername || node.sni);
				if (node.fingerprint || node["client-fingerprint"]) params.set("fp", node.fingerprint || node["client-fingerprint"]);
				if (node["skip-cert-verify"]) params.set("allowInsecure", "1");
				if (Array.isArray(node.alpn) && node.alpn.length) params.set("alpn", node.alpn.join(","));
				if (isReality) {
					const ro = node["reality-opts"];
					if (ro["public-key"]) params.set("pbk", ro["public-key"]);
					if (ro["short-id"]) params.set("sid", ro["short-id"] || "");
					if (ro["spider-x"]) params.set("spx", ro["spider-x"]);
					if (ro["mldsa65-verify"]) params.set("pqv", ro["mldsa65-verify"]);
					if (ro.ech) params.set("ech", ro.ech);
				}
			}
			return `${link}?${params.toString()}#${name}`;
		case "trojan":
			const trojan = `trojan://${encodeURIComponent(node.password || "")}@${server}:${port}`;
			const tParams = new URLSearchParams();
			if (node.network && node.network !== "tcp") tParams.set("type", node.network);
			if (node.sni || node.servername) tParams.set("sni", node.sni || node.servername);
			if (node["skip-cert-verify"]) tParams.set("allowInsecure", "1");
			if (node.fingerprint) tParams.set("fp", node.fingerprint);
			return `${trojan + (tParams.toString() ? `?${tParams.toString()}` : "")}#${name}`;
		case "anytls":
			const anytls = `anytls://${encodeURIComponent(node.password || "")}@${server}:${port}`;
			const aParams = new URLSearchParams();
			if (node.sni) aParams.set("sni", node.sni);
			if (Array.isArray(node.alpn) && node.alpn.length) aParams.set("alpn", node.alpn.join(","));
			if (node["client-fingerprint"]) aParams.set("client-fingerprint", node["client-fingerprint"]);
			if (node["skip-cert-verify"]) aParams.set("allowInsecure", "1");
			if (node.udp) aParams.set("udp", "1");
			if (node["idle-session-check-interval"]) aParams.set("idle-session-check-interval", String(node["idle-session-check-interval"]));
			if (node["idle-session-timeout"]) aParams.set("idle-session-timeout", String(node["idle-session-timeout"]));
			if (node["min-idle-session"]) aParams.set("min-idle-session", String(node["min-idle-session"]));
			return `${anytls + (aParams.toString() ? `?${aParams.toString()}` : "")}#${name}`;
		case "hysteria2":
			const hy2 = `hysteria2://${encodeURIComponent(node.password || "")}@${server}:${port}`;
			const hyParams = new URLSearchParams();
			if (node.sni) hyParams.set("sni", node.sni);
			if (node.obfs) hyParams.set("obfs", node.obfs);
			if (node["obfs-password"]) hyParams.set("obfs-password", node["obfs-password"]);
			if (node["skip-cert-verify"]) hyParams.set("insecure", "1");
			if (node.alpn && Array.isArray(node.alpn) && node.alpn.length > 0) hyParams.set("alpn", node.alpn.join(","));
			return `${hy2 + (hyParams.toString() ? `?${hyParams.toString()}` : "")}#${name}`;
		case "tuic":
			const tuic = `tuic://${node.uuid}:${encodeURIComponent(node.password || "")}@${server}:${port}`;
			const tuicParams = new URLSearchParams();
			if (node.sni) tuicParams.set("sni", node.sni);
			if (Array.isArray(node.alpn) && node.alpn.length) tuicParams.set("alpn", node.alpn.join(","));
			if (node["skip-cert-verify"]) tuicParams.set("allow_insecure", "1");
			return `${tuic + (tuicParams.toString() ? `?${tuicParams.toString()}` : "")}#${name}`;
		case "hysteria": {
			const hy = `hysteria://${server}:${port}`;
			const hParams = new URLSearchParams();
			if (node.protocol) hParams.set("protocol", node.protocol);
			if (node["auth-str"]) hParams.set("auth", node["auth-str"]);
			if (node.sni) hParams.set("sni", node.sni);
			if (node.up) hParams.set("upmbps", String(node.up));
			if (node.down) hParams.set("downmbps", String(node.down));
			if (Array.isArray(node.alpn) && node.alpn.length) hParams.set("alpn", node.alpn.join(","));
			if (node.obfs) hParams.set("obfs", node.obfs);
			if (node.ports) hParams.set("mport", String(node.ports));
			if (node["skip-cert-verify"]) hParams.set("insecure", "1");
			return `${hy + (hParams.toString() ? `?${hParams.toString()}` : "")}#${name}`;
		}
		case "wireguard": {
			const wg = `wireguard://${encodeURIComponent(node["private-key"] || "")}@${server}:${port}`;
			const wgParams = new URLSearchParams();
			if (node["public-key"]) wgParams.set("public-key", node["public-key"]);
			const wgAddrs = [node.ip, node.ipv6].filter(Boolean);
			if (wgAddrs.length) wgParams.set("address", wgAddrs.join(","));
			if (Array.isArray(node["allowed-ips"]) && node["allowed-ips"].length) wgParams.set("allowed-ips", node["allowed-ips"].join(","));
			if (node["pre-shared-key"]) wgParams.set("pre-shared-key", node["pre-shared-key"]);
			if (Array.isArray(node.reserved) && node.reserved.length === 3) wgParams.set("reserved", node.reserved.join(","));
			if (node.mtu) wgParams.set("mtu", String(node.mtu));
			if (Array.isArray(node.dns) && node.dns.length) wgParams.set("dns", node.dns.join(","));
			return `${wg + (wgParams.toString() ? `?${wgParams.toString()}` : "")}#${name}`;
		}
		case "http": {
			const http = `http://${!!(node.username || node.password) ? `${encodeURIComponent(node.username || "")}:${encodeURIComponent(node.password || "")}@` : ""}${server}:${port}`;
			const httpParams = new URLSearchParams();
			if (node.tls) httpParams.set("tls", "1");
			if (node.fingerprint) httpParams.set("fingerprint", node.fingerprint);
			if (node["skip-cert-verify"]) httpParams.set("skip-cert-verify", "1");
			if (node["ip-version"]) httpParams.set("ip-version", node["ip-version"]);
			return `${http + (httpParams.toString() ? `?${httpParams.toString()}` : "")}#${name}`;
		}
		case "socks5": {
			const socks = `socks5://${!!(node.username || node.password) ? `${encodeURIComponent(node.username || "")}:${encodeURIComponent(node.password || "")}@` : ""}${server}:${port}`;
			const socksParams = new URLSearchParams();
			if (node.tls) socksParams.set("tls", "1");
			if (node.fingerprint) socksParams.set("fingerprint", node.fingerprint);
			if (node["skip-cert-verify"]) socksParams.set("skip-cert-verify", "1");
			if (node.udp) socksParams.set("udp", "1");
			if (node["ip-version"]) socksParams.set("ip-version", node["ip-version"]);
			return `${socks + (socksParams.toString() ? `?${socksParams.toString()}` : "")}#${name}`;
		}
		default:
			console.warn(`Unknown proxy type: ${node.type}`);
			return "";
	}
}
exports.clashToLink = clashToLink;
exports.default = parseUri;
exports.generateUri = generateUri;
exports.linkToClash = linkToClash;
exports.setParser = setParser;
exports.tryDecodeBase64SubscriptionLinks = tryDecodeBase64SubscriptionLinks;

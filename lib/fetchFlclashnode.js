Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
let _bratel_dgit = require("@bratel/dgit");
// src/utils/fetchFlclashnode.ts
const jsUrl = "https://gh-proxy.com/https://github.com/flclashnode/flclashnode.github.io/blob/main/assets/website/js/frontend/G.js";
function getLatestPath(paths) {
	if (paths.length === 0) return void 0;
	return paths.reduce((latest, current) => current > latest ? current : latest);
}
function groupByDim(paths, dim) {
	const groups = {};
	for (const p of paths) {
		if (!p) continue;
		const sepIndex = p.lastIndexOf(dim);
		const key = sepIndex > -1 ? p.slice(0, sepIndex) : "NA";
		(groups[key] ??= []).push(p.slice(sepIndex + 1, p.length));
	}
	return groups;
}
async function getFlclashNode(reO, reDo) {
	const result = groupByDim((await (0, _bratel_dgit.getRepoTree)(reO, reDo)).map((it) => it.path), "/");
	const latestDate = getLatestPath(Object.keys(result));
	if (!latestDate) {
		console.error(`cannot find ${latestDate}!`);
		return;
	}
	const srcs = groupByDim(result[latestDate], "-");
	const getLatestFile = () => {
		const groups = {};
		for (const [key, arr] of Object.entries(srcs)) {
			if (!key) continue;
			const result = getLatestPath(arr);
			if (!result) continue;
			groups[key] = result;
		}
		return groups;
	};
	const downLoadFiles = Object.entries(getLatestFile()).map(([k, v]) => {
		return { [k]: `${latestDate}/${k === "NA" ? v : `${k}-${v}`}` };
	});
	console.log(downLoadFiles);
	return downLoadFiles;
}
function formatter_date(time) {
	return (typeof time == "undefined" ? /* @__PURE__ */ new Date() : new Date(time)).toLocaleString("zh-CN", {
		year: "numeric",
		month: "numeric",
		day: "numeric"
	});
}
function formatter_date_to_items(time) {
	const dSplit = formatter_date(time).split("/");
	return {
		year: dSplit[0],
		month: dSplit[1].length === 1 ? `0${dSplit[1]}` : dSplit[1],
		day: dSplit[2].length === 1 ? `0${dSplit[2]}` : dSplit[2]
	};
}
async function fetchGjs() {
	const response = await fetch(jsUrl, {
		credentials: "omit",
		headers: {
			"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:158.0) Gecko/20100101 Firefox/158.0",
			Accept: "*/*",
			"Accept-Language": "en-US,en;q=0.9",
			"Sec-Fetch-Dest": "script"
		},
		referrer: "https://flclashnode.github.io/newly-discovered-nodes/index.html?date=2026-11-3",
		method: "GET",
		mode: "cors"
	});
	if (!response.ok) {
		console.log(response);
		return;
	}
	const match = (await response.text()).match(/var clash_url = '([^']+)'/);
	if (match) return match[1];
}
async function genFlclashNode(date) {
	const dateItems = formatter_date_to_items(date);
	const flUrl = await fetchGjs();
	if (!flUrl) return [];
	const clash_rows = [];
	for (let i = 0; i < 5; i++) {
		const clash_url = `${flUrl + dateItems.year}/${dateItems.month}/${i}-${dateItems.year}${dateItems.month}${dateItems.day}.yaml`;
		clash_rows.push({
			name: `fl${i}`,
			type: "yaml",
			url: [clash_url]
		});
	}
	return clash_rows;
}
exports.genFlclashNode = genFlclashNode;
exports.getFlclashNode = getFlclashNode;

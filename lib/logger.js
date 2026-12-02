Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
// src/utils/logger.ts
const ORDER = {
	debug: 10,
	info: 20,
	warn: 30,
	error: 40,
	silent: 99
};
const fromEnv = process.env.CLASH_AGG_LOG;
let current = fromEnv && fromEnv in ORDER ? fromEnv : "info";
function setLogLevel(level) {
	current = level;
}
function emit(level, args) {
	if (ORDER[level] < ORDER[current]) return;
	(level === "error" ? console.error : level === "warn" ? console.warn : console.log)(`[${level}]`, ...args);
}
const logger = {
	debug: (...args) => emit("debug", args),
	info: (...args) => emit("info", args),
	warn: (...args) => emit("warn", args),
	error: (...args) => emit("error", args)
};
exports.logger = logger;
exports.setLogLevel = setLogLevel;

// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { isDevelopment as __extern0$isDevelopment, logLine as __extern0$logLine, setLogSink as __extern0$setLogSink } from "./runtime.js";
import { log } from "./Math.js";
export function logLine(level: string, subsystem: string, category: string, message: string): void {
	__extern0$logLine(level, subsystem, category, message);
}
export function isDevelopment(): boolean {
	return __extern0$isDevelopment() satisfies boolean;
}
export function setLogSink(sink: (p0: string, p1: string, p2: string, p3: string) => void): void {
	__extern0$setLogSink(sink);
}
export type LogLevel = "debug" | "info" | "notice" | "warning" | "error" | "fault";
export interface Logger {
	readonly subsystem: string;
	category: string;
}
function levelOf(name: string): LogLevel {
	return name === "debug" ? "debug" : name === "notice" ? "notice" : name === "warning" ? "warning" : name === "error" ? "error" : name === "fault" ? "fault" : "info";
}
function levelName(level: LogLevel): string {
	return level === "debug" ? "debug" : level === "info" ? "info" : level === "notice" ? "notice" : level === "warning" ? "warning" : level === "error" ? "error" : "fault";
}
export function Logger$log(self: Logger, level: LogLevel, message: string): void {
	if (level === "debug" && !isDevelopment()) {
		return;
	}
	logLine(levelName(level), self.subsystem, self.category, message);
}
export function Logger$debug(self: Logger, message: string): void {
	Logger$log(self, "debug", message);
}
export function Logger$info(self: Logger, message: string): void {
	Logger$log(self, "info", message);
}
export function Logger$notice(self: Logger, message: string): void {
	Logger$log(self, "notice", message);
}
export function Logger$warning(self: Logger, message: string): void {
	Logger$log(self, "warning", message);
}
export function Logger$error(self: Logger, message: string): void {
	Logger$log(self, "error", message);
}
export function Logger$fault(self: Logger, message: string): void {
	Logger$log(self, "fault", message);
}
export function Logger$$setSink(sink: (p0: LogLevel, p1: string, p2: string, p3: string) => void): void {
	setLogSink((level: string, subsystem: string, category: string, message: string) => sink(levelOf(level), subsystem, category, message));
}
export function print(message: string): void {
	logLine("info", "print", "", message);
}

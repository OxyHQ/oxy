// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { decodeComponent as __extern0$decodeComponent, encodeComponent as __extern0$encodeComponent, parseURL as __extern0$parseURL } from "./runtime.js";
import { Dictionary$sortedEntries } from "./Core.js";
function $mapOption<
	T,
	U
>(value: T | null | undefined, f: (value: T) => U): U | undefined {
	return value == null ? undefined : f(value);
}
function $toInt(text: string): number | undefined {
	const value = Number(text.trim());
	return text.trim() !== "" && Number.isSafeInteger(value) ? value : undefined;
}
export function parseURL(s: string, base: string): URLParts | undefined {
	return (__extern0$parseURL(s, base) ?? undefined) satisfies URLParts | undefined;
}
export function encodeComponent(s: string): string {
	return __extern0$encodeComponent(s) satisfies string;
}
export function decodeComponent(s: string): string {
	return __extern0$decodeComponent(s) satisfies string;
}
export interface URLParts {
	readonly href: string;
	readonly scheme: string;
	readonly host: string;
	readonly port: string;
	readonly path: string;
	readonly query: string;
	readonly fragment: string;
}
export interface URL {
	readonly absoluteString: string;
	readonly scheme: string;
	readonly host: string;
	readonly port: number | undefined;
	readonly path: string;
	readonly query: string;
	readonly fragment: string;
}
export interface URLQueryItem {
	readonly name: string;
	readonly value: string;
}
function urlOf(p: URLParts): URL {
	return {
		absoluteString: p.href,
		scheme: p.scheme,
		host: p.host,
		port: $toInt(p.port),
		path: p.path,
		query: p.query,
		fragment: p.fragment
	};
}
export function URL$$init$string(string: string): URL | undefined {
	let self = {} as URL;
	const $t0 = parseURL(string, "");
	if (!($t0 != null)) {
		return undefined;
	}
	self = urlOf($t0);
	return self;
}
export function URL$$parse(text: string): URL | undefined {
	return $mapOption(parseURL(text, ""), ($0: URLParts) => urlOf($0));
}
export function URL$$resolve(text: string, base: URL): URL | undefined {
	return $mapOption(parseURL(text, base.absoluteString), ($0: URLParts) => urlOf($0));
}
export function URL$queryItems(self: URL): readonly URLQueryItem[] {
	return self.query.length === 0 ? [] : self.query.split("&").map((pair: string) => {
		const parts = pair.split("=");
		return {
			name: decodeComponent(parts[0] ?? ""),
			value: decodeComponent(parts.slice(Math.max(0, 1)).join("="))
		};
	});
}
export function URL$queryValue(self: URL, name: string): string | undefined {
	return $mapOption(URL$queryItems(self).find(($0: URLQueryItem) => $0.name === name), ($0: URLQueryItem) => $0.value);
}
export function URL$pathComponents(self: URL): readonly string[] {
	return self.path.split("/").filter(($0: string) => !($0.length === 0)).map(($0: string) => decodeComponent($0));
}
export function URL$lastPathComponent(self: URL): string {
	return URL$pathComponents(self).at(-1) ?? "";
}
export function URL$appending(self: URL, path: string): URL {
	const segments = path.split("/").filter(($0: string) => !($0.length === 0)).map(($0: string) => encodeComponent($0)).join("/");
	const base = self.path.endsWith("/") ? self.path : self.path + "/";
	const joined = segments.length === 0 ? self.path : base + segments;
	return URL$with(self, joined, self.query);
}
export function URL$appendingQuery(self: URL, items: Readonly<Record<string, string>>): URL {
	const added = Dictionary$sortedEntries(items).map((e: readonly [string, string]) => `${encodeComponent(e[0])}=${encodeComponent(e[1])}`).join("&");
	const query = self.query.length === 0 ? added : added.length === 0 ? self.query : self.query + "&" + added;
	return URL$with(self, self.path, query);
}
function URL$with(self: URL, path: string, query: string): URL {
	const port = $mapOption(self.port, ($0: number) => `:${$0}`) ?? "";
	const q = query.length === 0 ? "" : `?${query}`;
	const f = self.fragment.length === 0 ? "" : `#${self.fragment}`;
	return URL$$parse(`${self.scheme}://${self.host}${port}${path}${q}${f}`) ?? self;
}
export function percentEncoded(text: string): string {
	return encodeComponent(text);
}
export function percentDecoded(text: string): string {
	return decodeComponent(text);
}

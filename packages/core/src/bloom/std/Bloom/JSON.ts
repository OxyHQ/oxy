// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import * as __extern0 from "./runtime.js";
import { Dictionary$mapValues } from "./Core.js";
import { Date$$fromMilliseconds, Date$$init$_$strategy, Date$$init$millisecondsSince1970, Date$$init$timeIntervalSince1970, Date$$parse, Date$iso8601 } from "./Time.js";
import { type URL, URL$$init$string, URL$$parse } from "./URL.js";
function $mapOption<
	T,
	U
>(value: T | null | undefined, f: (value: T) => U): U | undefined {
	return value == null ? undefined : f(value);
}
export type JSONValue = unknown;
function parseJSON(text: string): unknown {
	return __extern0.parseJSON(text);
}
function stringifyJSON(value: unknown, indent: number): string {
	return __extern0.stringifyJSON(value, indent) satisfies string;
}
function jsonKind(value: unknown): string {
	return __extern0.jsonKind(value) satisfies string;
}
function jsonMember(value: unknown, key: string): unknown {
	return __extern0.jsonMember(value, key);
}
function jsonKeys(value: unknown): readonly string[] {
	return __extern0.jsonKeys(value) satisfies readonly string[];
}
function jsonItems(value: unknown): readonly unknown[] {
	return __extern0.jsonItems(value) satisfies readonly unknown[];
}
function jsonString(value: unknown): string {
	return __extern0.jsonString(value) satisfies string;
}
function jsonNumber(value: unknown): number {
	return __extern0.jsonNumber(value) satisfies number;
}
function jsonBool(value: unknown): boolean {
	return __extern0.jsonBool(value) satisfies boolean;
}
function jsonOneOf<T>(value: unknown, cases: readonly T[]): T | undefined {
	return (__extern0.jsonOneOf(value, cases) ?? undefined) satisfies T | undefined;
}
function jsonOfCase<T>(value: T): unknown {
	return __extern0.jsonOfCase(value);
}
function jsonOfString(s: string): unknown {
	return __extern0.jsonOfString(s);
}
function jsonOfNumber(n: number): unknown {
	return __extern0.jsonOfNumber(n);
}
function jsonOfBool(b: boolean): unknown {
	return __extern0.jsonOfBool(b);
}
function jsonNull(): unknown {
	return __extern0.jsonNull();
}
function jsonAbsent(): unknown {
	return __extern0.jsonAbsent();
}
function jsonOfArray(xs: readonly unknown[]): unknown {
	return __extern0.jsonOfArray(xs);
}
function jsonOfObject(entries: Readonly<Record<string, unknown>>): unknown {
	return __extern0.jsonOfObject(entries);
}
function jsonAsString(value: unknown): string | undefined {
	return (__extern0.jsonAsString(value) ?? undefined) satisfies string | undefined;
}
function jsonAsNumber(value: unknown): number | undefined {
	return (__extern0.jsonAsNumber(value) ?? undefined) satisfies number | undefined;
}
function jsonAsInt(value: unknown): number | undefined {
	return (__extern0.jsonAsInt(value) ?? undefined) satisfies number | undefined;
}
function jsonAsBool(value: unknown): boolean | undefined {
	return (__extern0.jsonAsBool(value) ?? undefined) satisfies boolean | undefined;
}
function jsonAsArray(value: unknown): (readonly unknown[]) | undefined {
	return (__extern0.jsonAsArray(value) ?? undefined) satisfies (readonly unknown[]) | undefined;
}
function jsonAsObject(value: unknown): Readonly<Record<string, unknown>> | undefined {
	return (__extern0.jsonAsObject(value) ?? undefined) satisfies Readonly<Record<string, unknown>> | undefined;
}
function errorValue(error: Error): unknown | undefined {
	return (__extern0.errorValue(error) ?? undefined) satisfies unknown | undefined;
}
export function JSONValue$string(self: unknown): string | undefined {
	return jsonAsString(self);
}
export function JSONValue$number(self: unknown): number | undefined {
	return jsonAsNumber(self);
}
export function JSONValue$int(self: unknown): number | undefined {
	return jsonAsInt(self);
}
export function JSONValue$bool(self: unknown): boolean | undefined {
	return jsonAsBool(self);
}
export function JSONValue$array(self: unknown): (readonly unknown[]) | undefined {
	return jsonAsArray(self);
}
export function JSONValue$object(self: unknown): Readonly<Record<string, unknown>> | undefined {
	return jsonAsObject(self);
}
export function Error$jsValue(self: Error): unknown | undefined {
	return errorValue(self);
}
export interface DecodingError {
	readonly at: string;
	readonly expected: string;
	readonly found: string;
	readonly message: string;
}
export interface Codec<T> {
	readonly decode: (p0: unknown, p1: string) => T;
	readonly encode: (p0: T) => unknown;
}
function described(value: unknown): string {
	const $t0 = jsonKind(value);
	if ($t0 === "absent") {
		return "nothing";
	} else if ($t0 === "null") {
		return "null";
	} else if ($t0 === "bool") {
		return "a boolean";
	} else if ($t0 === "number") {
		return "a number";
	} else if ($t0 === "string") {
		return "a string";
	} else if ($t0 === "array") {
		return "an array";
	} else {
		return "an object";
	}
}
export function decodingFailure<T>(value: unknown, at: string, expected: string): T {
	const found = described(value);
	throw {
		at,
		expected,
		found,
		message: `${at}: expected ${expected}, found ${found}`
	};
}
export function jsonField(value: unknown, key: string, at: string): unknown {
	if (jsonKind(value) !== "object") {
		return decodingFailure(value, at, "an object");
	}
	return jsonMember(value, key);
}
export function jsonObject(entries: Readonly<Record<string, unknown>>): unknown {
	return jsonOfObject(entries);
}
export function jsonCaseKey(value: unknown, at: string): string {
	if (jsonKind(value) !== "object") {
		return decodingFailure(value, at, "an object of one case");
	}
	const keys = jsonKeys(value);
	if (keys.length !== 1) {
		return decodingFailure(value, at, "an object of one case");
	}
	return keys[0]!;
}
export function String$$decode(value: unknown, at: string): string {
	return jsonKind(value) === "string" ? jsonString(value) : decodingFailure(value, at, "a string");
}
export function String$$encode(value: string): unknown {
	return jsonOfString(value);
}
export const String$$self: Codec<string> = {
	decode: String$$decode,
	encode: String$$encode
};
export function Int$$decode(value: unknown, at: string): number {
	if (jsonKind(value) !== "number") {
		return decodingFailure(value, at, "an integer");
	}
	const n = jsonNumber(value);
	return Math.trunc(n) === n ? Math.trunc(n) : decodingFailure(value, at, "an integer");
}
export function Int$$encode(value: number): unknown {
	return jsonOfNumber(value);
}
export const Int$$self: Codec<number> = {
	decode: Int$$decode,
	encode: Int$$encode
};
export function Double$$decode(value: unknown, at: string): number {
	return jsonKind(value) === "number" ? jsonNumber(value) : decodingFailure(value, at, "a number");
}
export function Double$$encode(value: number): unknown {
	return jsonOfNumber(value);
}
export const Double$$self: Codec<number> = {
	decode: Double$$decode,
	encode: Double$$encode
};
export function Bool$$decode(value: unknown, at: string): boolean {
	return jsonKind(value) === "bool" ? jsonBool(value) : decodingFailure(value, at, "a boolean");
}
export function Bool$$encode(value: boolean): unknown {
	return jsonOfBool(value);
}
export const Bool$$self: Codec<boolean> = {
	decode: Bool$$decode,
	encode: Bool$$encode
};
export function Date$$decode(value: unknown, at: string): Date {
	const kind = jsonKind(value);
	if (kind === "number") {
		return Date$$fromMilliseconds(jsonNumber(value));
	}
	if (kind !== "string") {
		return decodingFailure(value, at, "a date");
	}
	const $t1 = Date$$parse(jsonString(value));
	if (!($t1 != null)) {
		return decodingFailure(value, at, "an ISO 8601 date");
	}
	return $t1;
}
export function Date$$encode(value: Date): unknown {
	return jsonOfString(Date$iso8601(value));
}
export const Date$$self: Codec<Date> = {
	decode: Date$$decode,
	encode: Date$$encode
};
export function URL$$decode(value: unknown, at: string): URL {
	if (jsonKind(value) !== "string") {
		return decodingFailure(value, at, "a URL");
	}
	const $t2 = URL$$parse(jsonString(value));
	if (!($t2 != null)) {
		return decodingFailure(value, at, "an absolute URL");
	}
	return $t2;
}
export function URL$$encode(value: URL): unknown {
	return jsonOfString(value.absoluteString);
}
export const URL$$self: Codec<URL> = {
	decode: URL$$decode,
	encode: URL$$encode
};
export function Array$$decode<Element>(value: unknown, at: string, element: (p0: unknown, p1: string) => Element): readonly Element[] {
	if (jsonKind(value) !== "array") {
		return decodingFailure(value, at, "an array");
	}
	return jsonItems(value).map(($0: unknown) => element($0, at));
}
export function Array$$encode<Element>(value: readonly Element[], element: (p0: Element) => unknown): unknown {
	return jsonOfArray(value.map(($0: Element) => element($0)));
}
export function Array$$decoder<Element>(element: (p0: unknown, p1: string) => Element): (p0: unknown, p1: string) => readonly Element[] {
	return (value: unknown, at: string) => Array$$decode(value, at, element);
}
export function Array$$encoder<Element>(element: (p0: Element) => unknown): (p0: readonly Element[]) => unknown {
	return (value: readonly Element[]) => Array$$encode(value, element);
}
export function Array$$codec<Element>(element: Codec<Element>): Codec<readonly Element[]> {
	return {
		decode: Array$$decoder(element.decode),
		encode: Array$$encoder(element.encode)
	};
}
export function Optional$$decode<Wrapped>(value: unknown, at: string, wrapped: (p0: unknown, p1: string) => Wrapped): Wrapped | undefined {
	const kind = jsonKind(value);
	return kind === "absent" || kind === "null" ? undefined : wrapped(value, at);
}
export function Optional$$encode<Wrapped>(value: Wrapped | undefined, wrapped: (p0: Wrapped) => unknown): unknown {
	return $mapOption(value, ($0: Wrapped) => wrapped($0)) ?? (jsonAbsent() ?? undefined) satisfies unknown | undefined;
}
export function Optional$$decoder<Wrapped>(wrapped: (p0: unknown, p1: string) => Wrapped): (p0: unknown, p1: string) => Wrapped | undefined {
	return (value: unknown, at: string) => Optional$$decode(value, at, wrapped);
}
export function Optional$$encoder<Wrapped>(wrapped: (p0: Wrapped) => unknown): (p0: Wrapped | undefined) => unknown {
	return (value: Wrapped | undefined) => Optional$$encode(value, wrapped);
}
export function Dictionary$$decode<Value>(value: unknown, at: string, element: (p0: unknown, p1: string) => Value): Readonly<Record<string, Value>> {
	if (jsonKind(value) !== "object") {
		return decodingFailure(value, at, "an object");
	}
	return jsonKeys(value).reduce((out: Readonly<Record<string, Value>>, key: string) => ({
		...out,
		[key]: element(jsonMember(value, key), at)
	}), {});
}
export function Dictionary$$encode<Value>(value: Readonly<Record<string, Value>>, element: (p0: Value) => unknown): unknown {
	return jsonOfObject(Dictionary$mapValues(value, ($0: Value) => element($0)));
}
export function Dictionary$$decoder<Value>(element: (p0: unknown, p1: string) => Value): (p0: unknown, p1: string) => Readonly<Record<string, Value>> {
	return (value: unknown, at: string) => Dictionary$$decode(value, at, element);
}
export function Dictionary$$encoder<Value>(element: (p0: Value) => unknown): (p0: Readonly<Record<string, Value>>) => unknown {
	return (value: Readonly<Record<string, Value>>) => Dictionary$$encode(value, element);
}
export function decodeCase<T>(value: unknown, at: string, cases: readonly T[], expected: string): T {
	if (jsonKind(value) !== "string") {
		return decodingFailure(value, at, expected);
	}
	const $t3 = jsonOneOf(value, cases);
	if (!($t3 != null)) {
		return decodingFailure(value, at, expected);
	}
	return $t3;
}
export function encodeCase<T>(value: T): unknown {
	return jsonOfCase(value);
}
export function JSON$$parse(text: string): unknown {
	return parseJSON(text);
}
export function JSON$$stringify(value: unknown, indent: number = 0): string {
	return stringifyJSON(value, indent);
}
export function JSON$$decode<T>(codec: Codec<T>, text: string): T {
	const decode = codec.decode;
	return decode(parseJSON(text), "JSON");
}
export function JSON$$encode<T>(codec: Codec<T>, value: T, indent: number = 0): string {
	const encode = codec.encode;
	return stringifyJSON(encode(value), indent);
}

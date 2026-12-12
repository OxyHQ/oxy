// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { errorValue as __extern0$errorValue, jsonAbsent as __extern0$jsonAbsent, jsonAsArray as __extern0$jsonAsArray, jsonAsBool as __extern0$jsonAsBool, jsonAsInt as __extern0$jsonAsInt, jsonAsNumber as __extern0$jsonAsNumber, jsonAsObject as __extern0$jsonAsObject, jsonAsString as __extern0$jsonAsString, jsonBool as __extern0$jsonBool, jsonItems as __extern0$jsonItems, jsonKeys as __extern0$jsonKeys, jsonKind as __extern0$jsonKind, jsonMember as __extern0$jsonMember, jsonNull as __extern0$jsonNull, jsonNumber as __extern0$jsonNumber, jsonOfArray as __extern0$jsonOfArray, jsonOfBool as __extern0$jsonOfBool, jsonOfCase as __extern0$jsonOfCase, jsonOfNumber as __extern0$jsonOfNumber, jsonOfObject as __extern0$jsonOfObject, jsonOfString as __extern0$jsonOfString, jsonOneOf as __extern0$jsonOneOf, jsonString as __extern0$jsonString, parseJSON as __extern0$parseJSON, stringifyJSON as __extern0$stringifyJSON } from "./runtime.js";
import { Dictionary$mapValues } from "./Core.js";
import { type Logger, Logger$debug } from "./Logger.js";
import { Date$$fromMilliseconds, Date$$init$_$strategy, Date$$init$millisecondsSince1970, Date$$init$timeIntervalSince1970, Date$$parse, Date$iso8601 } from "./Time.js";
import { type URL, URL$$init$string, URL$$parse } from "./URL.js";
function $mapOption<
	T,
	U
>(value: T | null | undefined, f: (value: T) => U): U | undefined {
	return value == null ? undefined : f(value);
}
function $put<V>(map: Record<string, V>, key: string, value: V): void {
	if (key === "__proto__") Object.defineProperty(map, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else map[key] = value;
}
function $setInserting<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
	const copy = new (set.constructor as new (s: ReadonlySet<T>) => Set<T>)(set);
	copy.add(value);
	return copy;
}
export type JSONValue = unknown;
export function parseJSON(text: string): unknown {
	return __extern0$parseJSON(text);
}
export function stringifyJSON(value: unknown, indent: number): string {
	return __extern0$stringifyJSON(value, indent) satisfies string;
}
export function jsonKind(value: unknown): string {
	return __extern0$jsonKind(value) satisfies string;
}
export function jsonMember(value: unknown, key: string): unknown {
	return __extern0$jsonMember(value, key);
}
export function jsonKeys(value: unknown): readonly string[] {
	return __extern0$jsonKeys(value) satisfies readonly string[];
}
export function jsonItems(value: unknown): readonly unknown[] {
	return __extern0$jsonItems(value) satisfies readonly unknown[];
}
export function jsonString(value: unknown): string {
	return __extern0$jsonString(value) satisfies string;
}
export function jsonNumber(value: unknown): number {
	return __extern0$jsonNumber(value) satisfies number;
}
export function jsonBool(value: unknown): boolean {
	return __extern0$jsonBool(value) satisfies boolean;
}
export function jsonOneOf<T>(value: unknown, cases: readonly T[]): T | undefined {
	return (__extern0$jsonOneOf(value, cases) ?? undefined) satisfies T | undefined;
}
export function jsonOfCase<T>(value: T): unknown {
	return __extern0$jsonOfCase(value);
}
export function jsonOfString(s: string): unknown {
	return __extern0$jsonOfString(s);
}
export function jsonOfNumber(n: number): unknown {
	return __extern0$jsonOfNumber(n);
}
export function jsonOfBool(b: boolean): unknown {
	return __extern0$jsonOfBool(b);
}
export function jsonNull(): unknown {
	return __extern0$jsonNull();
}
export function jsonAbsent(): unknown {
	return __extern0$jsonAbsent();
}
export function jsonOfArray(xs: readonly unknown[]): unknown {
	return __extern0$jsonOfArray(xs);
}
export function jsonOfObject(entries: Readonly<Record<string, unknown>>): unknown {
	return __extern0$jsonOfObject(entries);
}
export function jsonAsString(value: unknown): string | undefined {
	return (__extern0$jsonAsString(value) ?? undefined) satisfies string | undefined;
}
export function jsonAsNumber(value: unknown): number | undefined {
	return (__extern0$jsonAsNumber(value) ?? undefined) satisfies number | undefined;
}
export function jsonAsInt(value: unknown): number | undefined {
	return (__extern0$jsonAsInt(value) ?? undefined) satisfies number | undefined;
}
export function jsonAsBool(value: unknown): boolean | undefined {
	return (__extern0$jsonAsBool(value) ?? undefined) satisfies boolean | undefined;
}
export function jsonAsArray(value: unknown): (readonly unknown[]) | undefined {
	return (__extern0$jsonAsArray(value) ?? undefined) satisfies (readonly unknown[]) | undefined;
}
export function jsonAsObject(value: unknown): Readonly<Record<string, unknown>> | undefined {
	return (__extern0$jsonAsObject(value) ?? undefined) satisfies Readonly<Record<string, unknown>> | undefined;
}
export function errorValue(error: Error): unknown | undefined {
	return (__extern0$errorValue(error) ?? undefined) satisfies unknown | undefined;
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
export const JSONValue$$null: unknown = jsonNull();
export function JSONValue$$decode(value: unknown, at: string): unknown {
	return value;
}
export function JSONValue$$encode(value: unknown): unknown {
	return value;
}
export const JSONValue$$self: Codec<unknown> = {
	decode: JSONValue$$decode,
	encode: JSONValue$$encode
};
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
function decodingMessage(at: string, expected: string, found: string): string {
	const what = `expected ${expected}, found ${found}`;
	return at.length === 0 ? what : `${at}: ${what}`;
}
export function decodingFailure<T>(value: unknown, at: string, expected: string): T {
	const found = described(value);
	throw {
		at,
		expected,
		found,
		message: decodingMessage(at, expected, found)
	};
}
export function jsonField(value: unknown, key: string, at: string): unknown {
	if (jsonKind(value) !== "object") {
		return decodingFailure(value, at, "an object");
	}
	return jsonMember(value, key);
}
export function jsonIsObject(value: unknown): boolean {
	return jsonKind(value) === "object";
}
export function jsonIsAbsent(value: unknown): boolean {
	return jsonKind(value) === "absent";
}
export function jsonIsAbsentOrNull(value: unknown): boolean {
	const kind = jsonKind(value);
	return kind === "absent" || kind === "null";
}
export function jsonFound(value: unknown): string {
	return described(value);
}
export function jsonMemberOf(value: unknown, key: string): unknown {
	return jsonKind(value) === "object" ? jsonMember(value, key) : jsonAbsent();
}
export function jsonKeysOf(value: unknown): readonly string[] {
	return jsonKind(value) === "object" ? jsonKeys(value) : [];
}
export function jsonObject(entries: Readonly<Record<string, unknown>>): unknown {
	return jsonOfObject(entries);
}
export function jsonRest(value: unknown, named: readonly string[], at: string): Readonly<Record<string, unknown>> {
	if (jsonKind(value) !== "object") {
		return decodingFailure(value, at, "an object");
	}
	return jsonKeys(value).filter(($0: string) => !named.includes($0)).reduce((out: Readonly<Record<string, unknown>>, key: string) => ({
		...out,
		[key]: jsonMember(value, key)
	}), {});
}
export function jsonObjectWithRest(entries: Readonly<Record<string, unknown>>, rest: Readonly<Record<string, unknown>>, named: readonly string[]): unknown {
	return jsonOfObject(Object.entries(rest).reduce((out: Readonly<Record<string, unknown>>, entry: readonly [key: string, value: unknown]) => named.includes(entry[0]) ? out : {
		...out,
		[entry[0]]: entry[1]
	}, entries));
}
export function jsonTagged(value: unknown, key: string, tag: string): unknown {
	let entries: Record<string, unknown> = { [key]: jsonOfString(tag) };
	for (const [name, member] of Object.entries(jsonAsObject(value) ?? {})) {
		if (!(name !== key)) continue;
		{
			$put(entries, name, member);
		}
	}
	return jsonOfObject({ ...entries });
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
export function Array$$decodeLenient<Element>(value: unknown, at: string, element: (p0: unknown, p1: string) => Element): readonly Element[] {
	if (jsonKind(value) !== "array") {
		return [];
	}
	let out: Element[] = [];
	for (const item of jsonItems(value)) {
		const $t3 = (() => {
			try {
				return element(item, at);
			} catch {
				return undefined;
			}
		})();
		if ($t3 != null) {
			out.push($t3);
		}
	}
	return out;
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
	return $mapOption(value, ($0: Wrapped) => wrapped($0)) ?? jsonAbsent();
}
export function Optional$$encodeNull<Wrapped>(value: Wrapped | undefined, wrapped: (p0: Wrapped) => unknown): unknown {
	if (!(value != null)) {
		return jsonNull();
	}
	return wrapped(value);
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
function tupleItems(value: unknown, at: string, arity: number): readonly unknown[] {
	if (jsonKind(value) !== "array") {
		return decodingFailure(value, at, `an array of ${arity}`);
	}
	const items = jsonItems(value);
	if (items.length !== arity) {
		const expected = `an array of ${arity}`;
		const found = `an array of ${items.length}`;
		throw {
			at,
			expected,
			found,
			message: decodingMessage(at, expected, found)
		};
	}
	return items;
}
export function decodeTuple2<
	A,
	B
>(value: unknown, at: string, a: (p0: unknown, p1: string) => A, b: (p0: unknown, p1: string) => B): readonly [A, B] {
	const items = tupleItems(value, at, 2);
	return [a(items[0]!, `${at}[0]`), b(items[1]!, `${at}[1]`)] as const;
}
export function decodeTuple3<
	A,
	B,
	C
>(value: unknown, at: string, a: (p0: unknown, p1: string) => A, b: (p0: unknown, p1: string) => B, c: (p0: unknown, p1: string) => C): readonly [A, B, C] {
	const items = tupleItems(value, at, 3);
	return [
		a(items[0]!, `${at}[0]`),
		b(items[1]!, `${at}[1]`),
		c(items[2]!, `${at}[2]`)
	] as const;
}
export function decodeTuple4<
	A,
	B,
	C,
	D
>(value: unknown, at: string, a: (p0: unknown, p1: string) => A, b: (p0: unknown, p1: string) => B, c: (p0: unknown, p1: string) => C, d: (p0: unknown, p1: string) => D): readonly [A, B, C, D] {
	const items = tupleItems(value, at, 4);
	return [
		a(items[0]!, `${at}[0]`),
		b(items[1]!, `${at}[1]`),
		c(items[2]!, `${at}[2]`),
		d(items[3]!, `${at}[3]`)
	] as const;
}
export function tuple2Decoder<
	A,
	B
>(a: (p0: unknown, p1: string) => A, b: (p0: unknown, p1: string) => B): (p0: unknown, p1: string) => readonly [A, B] {
	return (value: unknown, at: string) => decodeTuple2(value, at, a, b);
}
export function tuple3Decoder<
	A,
	B,
	C
>(a: (p0: unknown, p1: string) => A, b: (p0: unknown, p1: string) => B, c: (p0: unknown, p1: string) => C): (p0: unknown, p1: string) => readonly [A, B, C] {
	return (value: unknown, at: string) => decodeTuple3(value, at, a, b, c);
}
export function tuple4Decoder<
	A,
	B,
	C,
	D
>(a: (p0: unknown, p1: string) => A, b: (p0: unknown, p1: string) => B, c: (p0: unknown, p1: string) => C, d: (p0: unknown, p1: string) => D): (p0: unknown, p1: string) => readonly [A, B, C, D] {
	return (value: unknown, at: string) => decodeTuple4(value, at, a, b, c, d);
}
export function encodeTuple2<
	A,
	B
>(value: readonly [A, B], a: (p0: A) => unknown, b: (p0: B) => unknown): unknown {
	return jsonOfArray([a(value[0]), b(value[1])]);
}
export function encodeTuple3<
	A,
	B,
	C
>(value: readonly [A, B, C], a: (p0: A) => unknown, b: (p0: B) => unknown, c: (p0: C) => unknown): unknown {
	return jsonOfArray([
		a(value[0]),
		b(value[1]),
		c(value[2])
	]);
}
export function encodeTuple4<
	A,
	B,
	C,
	D
>(value: readonly [A, B, C, D], a: (p0: A) => unknown, b: (p0: B) => unknown, c: (p0: C) => unknown, d: (p0: D) => unknown): unknown {
	return jsonOfArray([
		a(value[0]),
		b(value[1]),
		c(value[2]),
		d(value[3])
	]);
}
export function tuple2Encoder<
	A,
	B
>(a: (p0: A) => unknown, b: (p0: B) => unknown): (p0: readonly [A, B]) => unknown {
	return (value: readonly [A, B]) => encodeTuple2(value, a, b);
}
export function tuple3Encoder<
	A,
	B,
	C
>(a: (p0: A) => unknown, b: (p0: B) => unknown, c: (p0: C) => unknown): (p0: readonly [A, B, C]) => unknown {
	return (value: readonly [A, B, C]) => encodeTuple3(value, a, b, c);
}
export function tuple4Encoder<
	A,
	B,
	C,
	D
>(a: (p0: A) => unknown, b: (p0: B) => unknown, c: (p0: C) => unknown, d: (p0: D) => unknown): (p0: readonly [A, B, C, D]) => unknown {
	return (value: readonly [A, B, C, D]) => encodeTuple4(value, a, b, c, d);
}
export function decodeCase<T>(value: unknown, at: string, cases: readonly T[], expected: string): T {
	if (jsonKind(value) !== "string") {
		return decodingFailure(value, at, expected);
	}
	const $t4 = jsonOneOf(value, cases);
	if (!($t4 != null)) {
		return decodingFailure(value, at, expected);
	}
	return $t4;
}
export function encodeCase<T>(value: T): unknown {
	return jsonOfCase(value);
}
interface UnknownCases {}
let UnknownCases$$logged: ReadonlySet<string> = new Set<string>([]);
export function decodeCaseOr<T>(value: unknown, at: string, cases: readonly T[], expected: string, unknown: T, owner: string): T {
	if (jsonKind(value) !== "string") {
		return decodingFailure(value, at, expected);
	}
	const $t5 = jsonOneOf(value, cases);
	if ($t5 != null) {
		return $t5;
	}
	const raw = jsonString(value);
	const key = `${owner}: ${raw}`;
	if (!UnknownCases$$logged.has(key)) {
		UnknownCases$$logged = $setInserting(UnknownCases$$logged, key);
		Logger$debug({
			subsystem: "bloom",
			category: "codable"
		}, `${at}: "${raw}" is no case of ${owner}, decoded as its unknown case`);
	}
	return unknown;
}
export interface EncodingError {
	readonly at: string;
	readonly message: string;
}
export function encodingFailure<T>(at: string, reason: string): T {
	throw {
		at,
		message: `${at}: ${reason}`
	};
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

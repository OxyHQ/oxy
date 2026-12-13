// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { characterCount as $characterCount } from "./language/text.js";
import { arrayOfRange as __extern0$arrayOfRange, characters as __extern0$characters, compareStrings as __extern0$compareStrings, emojiOnlyCount as __extern0$emojiOnlyCount, errorMessage as __extern0$errorMessage, foldedForSearch as __extern0$foldedForSearch, indexOf as __extern0$indexOf, intersection as __extern0$intersection, isOne as __extern0$isOne, jsErrorFrom as __extern0$jsErrorFrom, lastIndexOf as __extern0$lastIndexOf, padEnd as __extern0$padEnd, padStart as __extern0$padStart, repeatString as __extern0$repeatString, runtimeError as __extern0$runtimeError, setOf as __extern0$setOf, setValues as __extern0$setValues, sortedBy as __extern0$sortedBy, subtracting as __extern0$subtracting, trimEnd as __extern0$trimEnd, trimStart as __extern0$trimStart, union as __extern0$union, uniqueStrings as __extern0$uniqueStrings, utf16IndexOf as __extern0$utf16IndexOf, utf16LastIndexOf as __extern0$utf16LastIndexOf, utf16Length as __extern0$utf16Length, utf16PadEnd as __extern0$utf16PadEnd, utf16PadStart as __extern0$utf16PadStart, utf16Slice as __extern0$utf16Slice, utf16Units as __extern0$utf16Units } from "./runtime.js";
type $Result<
	T,
	E
> = {
	readonly ok: true;
	readonly value: T;
} | {
	readonly ok: false;
	readonly error: E;
};
function $dropLast<T>(items: readonly T[], n: number): readonly T[] {
	return items.slice(0, Math.max(0, items.length - Math.max(0, n)));
}
function $okValue<
	T,
	E
>(result: $Result<T, E>): T | undefined {
	return result.ok ? result.value : undefined;
}
function $own<V>(map: Readonly<Record<string, V>> | null | undefined, key: string): V | undefined {
	return map != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}
function $setDeleting<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
	const copy = new (set.constructor as new (s: ReadonlySet<T>) => Set<T>)(set);
	copy.delete(value);
	return copy;
}
function $setInserting<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
	const copy = new (set.constructor as new (s: ReadonlySet<T>) => Set<T>)(set);
	copy.add(value);
	return copy;
}
function $sorted<T>(items: readonly T[], before: (a: T, b: T) => boolean): readonly T[] {
	return [...items].sort((a, b) => before(a, b) ? -1 : before(b, a) ? 1 : 0);
}
function $suffix<T>(items: readonly T[], n: number): readonly T[] {
	return n <= 0 ? [] : items.slice(Math.max(0, items.length - n));
}
export function graphemes(s: string): readonly string[] {
	return __extern0$characters(s) satisfies readonly string[];
}
export function indexOf(s: string, sub: string, from: number): number {
	return __extern0$indexOf(s, sub, from) satisfies number;
}
export function lastIndexOf(s: string, sub: string): number {
	return __extern0$lastIndexOf(s, sub) satisfies number;
}
export function padStart(s: string, length: number, pad: string): string {
	return __extern0$padStart(s, length, pad) satisfies string;
}
export function padEnd(s: string, length: number, pad: string): string {
	return __extern0$padEnd(s, length, pad) satisfies string;
}
export function utf16Length(s: string): number {
	return __extern0$utf16Length(s) satisfies number;
}
export function utf16Units(s: string): readonly number[] {
	return __extern0$utf16Units(s) satisfies readonly number[];
}
export function utf16Slice(s: string, start: number, end: number): string {
	return __extern0$utf16Slice(s, start, end) satisfies string;
}
export function utf16IndexOf(s: string, sub: string, from: number): number {
	return __extern0$utf16IndexOf(s, sub, from) satisfies number;
}
export function utf16LastIndexOf(s: string, sub: string): number {
	return __extern0$utf16LastIndexOf(s, sub) satisfies number;
}
export function utf16PadStart(s: string, length: number, pad: string): string {
	return __extern0$utf16PadStart(s, length, pad) satisfies string;
}
export function utf16PadEnd(s: string, length: number, pad: string): string {
	return __extern0$utf16PadEnd(s, length, pad) satisfies string;
}
export function repeatString(s: string, count: number): string {
	return __extern0$repeatString(s, count) satisfies string;
}
export function isOne(s: string, kind: string): boolean {
	return __extern0$isOne(s, kind) satisfies boolean;
}
export function emojiOnlyCount(s: string, max: number): number {
	return __extern0$emojiOnlyCount(s, max) satisfies number;
}
export function compareStrings(a: string, b: string, locale: string): number {
	return __extern0$compareStrings(a, b, locale) satisfies number;
}
export function trimStart(s: string): string {
	return __extern0$trimStart(s) satisfies string;
}
export function trimEnd(s: string): string {
	return __extern0$trimEnd(s) satisfies string;
}
export function foldedForSearch(s: string): string {
	return __extern0$foldedForSearch(s) satisfies string;
}
export function sortedBy<T>(xs: readonly T[], before: (p0: T, p1: T) => boolean): readonly T[] {
	return __extern0$sortedBy(xs, before) satisfies readonly T[];
}
export function uniqueStrings(xs: readonly string[]): readonly string[] {
	return __extern0$uniqueStrings(xs) satisfies readonly string[];
}
export function arrayOfRange(from: number, to: number, step: number): readonly number[] {
	return __extern0$arrayOfRange(from, to, step) satisfies readonly number[];
}
export function setOf<T>(xs: readonly T[]): ReadonlySet<T> {
	return __extern0$setOf(xs) satisfies ReadonlySet<T>;
}
export function setValues<T>(s: ReadonlySet<T>): readonly T[] {
	return __extern0$setValues(s) satisfies readonly T[];
}
export function setUnion<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): ReadonlySet<T> {
	return __extern0$union(a, b) satisfies ReadonlySet<T>;
}
export function setIntersection<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): ReadonlySet<T> {
	return __extern0$intersection(a, b) satisfies ReadonlySet<T>;
}
export function setSubtracting<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): ReadonlySet<T> {
	return __extern0$subtracting(a, b) satisfies ReadonlySet<T>;
}
export function errorMessage(error: Error): string {
	return __extern0$errorMessage(error) satisfies string;
}
export function jsErrorFrom(error: Error): JSError | undefined {
	return (__extern0$jsErrorFrom(error) ?? undefined) satisfies JSError | undefined;
}
export function runtimeError(message: string): RuntimeError {
	return __extern0$runtimeError(message) satisfies RuntimeError;
}
export type Character = string;
export type UniqueID = string;
export type UTF16View = string;
export function String$characters(self: string): readonly string[] {
	return graphemes(self);
}
export function String$first(self: string): string | undefined {
	return graphemes(self)[0];
}
export function String$last(self: string): string | undefined {
	return graphemes(self).at(-1);
}
export function String$isLetter(self: string): boolean {
	return isOne(self, "letter");
}
export function String$isNumber(self: string): boolean {
	return isOne(self, "number");
}
export function String$isWhitespace(self: string): boolean {
	return isOne(self, "whitespace");
}
export function String$isUppercase(self: string): boolean {
	return isOne(self, "uppercase");
}
export function String$isLowercase(self: string): boolean {
	return isOne(self, "lowercase");
}
export function String$isPunctuation(self: string): boolean {
	return isOne(self, "punctuation");
}
export function String$characterCount(self: string): number {
	return $characterCount(self);
}
export function String$utf16(self: string): UTF16View {
	return self;
}
export function String$isBlank(self: string): boolean {
	return self.trim().length === 0;
}
export function String$onlyEmojiCount(self: string, max: number): number {
	return emojiOnlyCount(self, max);
}
export function String$firstIndex(self: string, sub: string, from: number = 0): number | undefined {
	const at = indexOf(self, sub, from);
	return at < 0 ? undefined : at;
}
export function String$lastIndex(self: string, sub: string): number | undefined {
	const at = lastIndexOf(self, sub);
	return at < 0 ? undefined : at;
}
export function String$droppingPrefix(self: string, prefix: string): string {
	return self.startsWith(prefix) ? UTF16View$slice(String$utf16(self), UTF16View$count(String$utf16(prefix)), UTF16View$count(String$utf16(self))) : self;
}
export function String$droppingSuffix(self: string, suffix: string): string {
	return self.endsWith(suffix) ? UTF16View$slice(String$utf16(self), 0, UTF16View$count(String$utf16(self)) - UTF16View$count(String$utf16(suffix))) : self;
}
export function String$prefix(self: string, n: number): string {
	return graphemes(self).slice(0, n).join("");
}
export function String$suffix(self: string, n: number): string {
	return $suffix(graphemes(self), n).join("");
}
export function String$dropFirst(self: string, n: number = 1): string {
	return graphemes(self).slice(Math.max(0, n)).join("");
}
export function String$dropLast(self: string, n: number = 1): string {
	return $dropLast(graphemes(self), n).join("");
}
export function String$truncated(self: string, length: number, ellipsis: string = "…"): string {
	const all = graphemes(self);
	if (all.length <= length) {
		return self;
	}
	return all.slice(0, length).join("") + ellipsis;
}
export function String$trimmingStart(self: string): string {
	return trimStart(self);
}
export function String$trimmingEnd(self: string): string {
	return trimEnd(self);
}
export function String$localizedStandardContains(self: string, other: string): boolean {
	const needle = foldedForSearch(other);
	return !(needle.length === 0) && foldedForSearch(self).includes(needle);
}
export function String$paddingStart(self: string, length: number, pad: string = " "): string {
	return padStart(self, length, pad);
}
export function String$paddingEnd(self: string, length: number, pad: string = " "): string {
	return padEnd(self, length, pad);
}
export function String$capitalized(self: string): string {
	const all = graphemes(self);
	if (!(all[0] != null)) {
		return self;
	}
	return all[0].toUpperCase() + all.slice(Math.max(0, 1)).join("");
}
export function String$lines(self: string): readonly string[] {
	return self.replaceAll("\r\n", "\n").split("\n");
}
export function String$compare(self: string, other: string, locale: string = ""): number {
	return compareStrings(self, other, locale);
}
export function String$$repeating(s: string, count: number): string {
	return repeatString(s, count);
}
export function UTF16View$count(self: UTF16View): number {
	return utf16Length(self);
}
export function UTF16View$isEmpty(self: UTF16View): boolean {
	return utf16Length(self) === 0;
}
export function UTF16View$codeUnits(self: UTF16View): readonly number[] {
	return utf16Units(self);
}
export function UTF16View$slice(self: UTF16View, start: number, end: number): string {
	return utf16Slice(self, start, end);
}
export function UTF16View$prefix(self: UTF16View, n: number): string {
	return utf16Slice(self, 0, n < 0 ? 0 : n);
}
export function UTF16View$suffix(self: UTF16View, n: number): string {
	const all = utf16Length(self);
	return n <= 0 ? "" : utf16Slice(self, n >= all ? 0 : all - n, all);
}
export function UTF16View$firstIndex(self: UTF16View, sub: string, from: number = 0): number | undefined {
	const at = utf16IndexOf(self, sub, from);
	return at < 0 ? undefined : at;
}
export function UTF16View$lastIndex(self: UTF16View, sub: string): number | undefined {
	const at = utf16LastIndexOf(self, sub);
	return at < 0 ? undefined : at;
}
export function UTF16View$paddingStart(self: UTF16View, length: number, pad: string = " "): string {
	return utf16PadStart(self, length, pad);
}
export function UTF16View$paddingEnd(self: UTF16View, length: number, pad: string = " "): string {
	return utf16PadEnd(self, length, pad);
}
export function Array$lastIndex<Element>(self: readonly Element[], predicate: (p0: Element) => boolean): number | undefined {
	let i = self.length - 1;
	while (i >= 0) {
		if (predicate(self[i]!)) {
			return i;
		}
		i = i - 1;
	}
	return undefined;
}
export function Array$last<Element>(self: readonly Element[], predicate: (p0: Element) => boolean): Element | undefined {
	const $t0 = Array$lastIndex(self, predicate);
	if (!($t0 != null)) {
		return undefined;
	}
	return self[$t0]!;
}
export function Array$count<Element>(self: readonly Element[], predicate: (p0: Element) => boolean): number {
	return self.filter((v0) => predicate(v0)).length;
}
export function Array$indices<Element>(self: readonly Element[]): {
	readonly lowerBound: number;
	readonly upperBound: number;
} {
	return {
		lowerBound: 0,
		upperBound: self.length
	};
}
export function Array$sorted<Element>(self: readonly Element[], before: (p0: Element, p1: Element) => boolean): readonly Element[] {
	return sortedBy(self, before);
}
export function Array$min<Element>(self: readonly Element[], before: (p0: Element, p1: Element) => boolean): Element | undefined {
	if (!(self[0] != null)) {
		return undefined;
	}
	return self.reduce((best: Element, x: Element) => before(x, best) ? x : best, self[0]);
}
export function Array$max<Element>(self: readonly Element[], before: (p0: Element, p1: Element) => boolean): Element | undefined {
	if (!(self[0] != null)) {
		return undefined;
	}
	return self.reduce((best: Element, x: Element) => before(best, x) ? x : best, self[0]);
}
export function Array$chunked<Element>(self: readonly Element[], size: number): readonly (readonly Element[])[] {
	return arrayOfRange(0, self.length, size < 1 ? 1 : size).map(($0: number) => self.slice($0, $0 + size));
}
export function Array$grouped<Element>(self: readonly Element[], key: (p0: Element) => string): Readonly<Record<string, readonly Element[]>> {
	return self.reduce((groups: Readonly<Record<string, readonly Element[]>>, x: Element) => {
		const k = key(x);
		return {
			...groups,
			[k]: [...$own(groups, k) ?? [], x]
		};
	}, {});
}
export function Array$keyed<Element>(self: readonly Element[], key: (p0: Element) => string): Readonly<Record<string, Element>> {
	return self.reduce((out: Readonly<Record<string, Element>>, x: Element) => ({
		...out,
		[key(x)]: x
	}), {});
}
export function Array$uniqued<Element>(self: readonly Element[], key: (p0: Element) => string): readonly Element[] {
	const firsts = self.map((x, i) => [i, x] as const).reduce((seen: Readonly<Record<string, number>>, pair: readonly [offset: number, element: Element]) => $own(seen, key(pair[1])) == null ? {
		...seen,
		[key(pair[1])]: pair[0]
	} : seen, {});
	return self.map((x, i) => [i, x] as const).filter((pair: readonly [offset: number, element: Element]) => $own(firsts, key(pair[1])) === pair[0]).map((pair: readonly [offset: number, element: Element]) => pair[1]);
}
export function Array$partitioned<Element>(self: readonly Element[], predicate: (p0: Element) => boolean): readonly [readonly Element[], readonly Element[]] {
	return [self.filter((v0) => predicate(v0)), self.filter(($0: Element) => !predicate($0))] as const;
}
export function Array$replacing<Element>(self: readonly Element[], index: number, value: Element): readonly Element[] {
	return self.map((x, i) => [i, x] as const).map((pair: readonly [offset: number, element: Element]) => pair[0] === index ? value : pair[1]);
}
export function Array$updating<Element>(self: readonly Element[], predicate: (p0: Element) => boolean, update: (p0: Element) => Element): readonly Element[] {
	return self.map(($0: Element) => predicate($0) ? update($0) : $0);
}
export function Array$removingAll<Element>(self: readonly Element[], predicate: (p0: Element) => boolean): readonly Element[] {
	return self.filter(($0: Element) => !predicate($0));
}
export function Array$appendingAll<Element>(self: readonly Element[], other: readonly Element[]): readonly Element[] {
	return concat(self, other);
}
export function Array$windows<Element>(self: readonly Element[], n: number): readonly (readonly Element[])[] {
	return n < 1 || n > self.length ? [] : arrayOfRange(0, self.length - n + 1, 1).map(($0: number) => self.slice($0, $0 + n));
}
export function uniqued(xs: readonly string[]): readonly string[] {
	return uniqueStrings(xs);
}
export function concat<T>(a: readonly T[], b: readonly T[]): readonly T[] {
	return [...a, ...b];
}
export function stride$0$from$to$by(from: number, to: number, by: number = 1): readonly number[] {
	return arrayOfRange(from, to, by);
}
export function stride$0$from$through$by(from: number, through: number, by: number = 1): readonly number[] {
	return arrayOfRange(from, by > 0 ? through + 1 : through - 1, by);
}
export function range(n: number): readonly number[] {
	return arrayOfRange(0, n, 1);
}
export function zip<
	A,
	B
>(a: readonly A[], b: readonly B[]): readonly (readonly [A, B])[] {
	return a.slice(0, b.length).map((x, i) => [i, x] as const).map((pair: readonly [offset: number, element: A]) => [pair[1], b[pair[0]]!] as const);
}
export function Dictionary$mapValues<
	Value,
	T
>(self: Readonly<Record<string, Value>>, transform: (p0: Value) => T): Readonly<Record<string, T>> {
	return Object.entries(self).reduce((out: Readonly<Record<string, T>>, e: readonly [key: string, value: Value]) => ({
		...out,
		[e[0]]: transform(e[1])
	}), {});
}
export function Dictionary$merging<Value>(self: Readonly<Record<string, Value>>, other: Readonly<Record<string, Value>>): Readonly<Record<string, Value>> {
	return Object.entries(other).reduce((out: Readonly<Record<string, Value>>, e: readonly [key: string, value: Value]) => ({
		...out,
		[e[0]]: e[1]
	}), self);
}
export function Dictionary$value<Value>(self: Readonly<Record<string, Value>>, key: string, fallback: Value): Value {
	return $own(self, key) ?? fallback;
}
export function Dictionary$sortedEntries<Value>(self: Readonly<Record<string, Value>>): readonly (readonly [string, Value])[] {
	return $sorted(Object.entries(self), (a: readonly [key: string, value: Value], b: readonly [key: string, value: Value]) => a[0] < b[0]);
}
export function Set$elements<Element>(self: ReadonlySet<Element>): readonly Element[] {
	return setValues(self);
}
export function Set$union<Element>(self: ReadonlySet<Element>, other: ReadonlySet<Element>): ReadonlySet<Element> {
	return setUnion(self, other);
}
export function Set$intersection<Element>(self: ReadonlySet<Element>, other: ReadonlySet<Element>): ReadonlySet<Element> {
	return setIntersection(self, other);
}
export function Set$subtracting<Element>(self: ReadonlySet<Element>, other: ReadonlySet<Element>): ReadonlySet<Element> {
	return setSubtracting(self, other);
}
export function Set$isSubset<Element>(self: ReadonlySet<Element>, other: ReadonlySet<Element>): boolean {
	return setValues(self).every(($0: Element) => other.has($0));
}
export function Set$toggling<Element>(self: ReadonlySet<Element>, x: Element): ReadonlySet<Element> {
	return self.has(x) ? $setDeleting(self, x) : $setInserting(self, x);
}
export function Set$$of<Element>(xs: readonly Element[]): ReadonlySet<Element> {
	return setOf(xs);
}
export function Optional$isSome<Wrapped>(self: Wrapped | undefined): boolean {
	return self != null;
}
export function Optional$isNone<Wrapped>(self: Wrapped | undefined): boolean {
	return self == null;
}
export function Optional$flatMap<
	Wrapped,
	U
>(self: Wrapped | undefined, transform: (p0: Wrapped) => U | undefined): U | undefined {
	if (!(self != null)) {
		return undefined;
	}
	return transform(self);
}
export function Optional$orThrow<Wrapped>(self: Wrapped | undefined, error: Error): Wrapped {
	if (!(self != null)) {
		throw error;
	}
	return self;
}
export function Result$get<
	Success,
	Failure
>(self: $Result<Success, Failure>): Success {
	const $t1 = $okValue(self);
	if ($t1 != null) {
		return $t1;
	}
	if (!self.ok) {
		throw self.error;
	} else {}
	return fatal();
}
export type Glyph = import("./language/types.js").IconComponent;
export interface EdgeInsets {
	readonly top: number;
	readonly leading: number;
	readonly bottom: number;
	readonly trailing: number;
}
export type ScreensaverHost = "app" | "system";
export interface ScreensaverContext {
	readonly host: ScreensaverHost;
}
export class Ref<T> {
	value!: T;
}
export function Ref$$init<T>(value: T): Ref<T> {
	const self: Ref<T> = new Ref();
	self.value = value;
	return self;
}
export interface RuntimeError {
	readonly message: string;
}
export function RuntimeError$$init$message(message: string): RuntimeError {
	let self = {} as RuntimeError;
	self = runtimeError(message);
	return self;
}
export interface JSError {
	readonly name: string;
	readonly message: string;
	readonly stack: string | undefined;
}
export function JSError$$cast(error: Error): JSError | undefined {
	return jsErrorFrom(error);
}
export function Error$localizedDescription(self: Error): string {
	return errorMessage(self);
}
export function fatal(message: string = "unreachable"): never {
	throw RuntimeError$$init$message(message);
}

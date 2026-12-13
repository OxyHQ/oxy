// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { E as __extern0$E, INFINITY as __extern0$INFINITY, NAN as __extern0$NAN, PI as __extern0$PI, acos as __extern0$acos, acosh as __extern0$acosh, asin as __extern0$asin, asinh as __extern0$asinh, atan as __extern0$atan, atan2 as __extern0$atan2, atanh as __extern0$atanh, cbrt as __extern0$cbrt, cos as __extern0$cos, cosh as __extern0$cosh, exp as __extern0$exp, exp2 as __extern0$exp2, expm1 as __extern0$expm1, fmod as __extern0$fmod, formatCompact as __extern0$formatCompact, formatCompactCurrency as __extern0$formatCompactCurrency, formatCurrency as __extern0$formatCurrency, formatNumber as __extern0$formatNumber, hypot as __extern0$hypot, isFiniteNumber as __extern0$isFiniteNumber, isNaNNumber as __extern0$isNaNNumber, log as __extern0$log, log10 as __extern0$log10, log1p as __extern0$log1p, log2 as __extern0$log2, pow as __extern0$pow, random as __extern0$random, randomInt as __extern0$randomInt, sin as __extern0$sin, sinh as __extern0$sinh, sqrt as __extern0$sqrt, tan as __extern0$tan, tanh as __extern0$tanh, trunc as __extern0$trunc } from "./runtime.js";
function $own<V>(map: Readonly<Record<string, V>> | null | undefined, key: string): V | undefined {
	return map != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}
export const PI: number = __extern0$PI satisfies number;
export const E: number = __extern0$E satisfies number;
export const INFINITY: number = __extern0$INFINITY satisfies number;
export const NAN: number = __extern0$NAN satisfies number;
export function sqrt(x: number): number {
	return __extern0$sqrt(x) satisfies number;
}
export function cbrt(x: number): number {
	return __extern0$cbrt(x) satisfies number;
}
export function pow(x: number, y: number): number {
	return __extern0$pow(x, y) satisfies number;
}
export function exp(x: number): number {
	return __extern0$exp(x) satisfies number;
}
export function log(x: number): number {
	return __extern0$log(x) satisfies number;
}
export function log2(x: number): number {
	return __extern0$log2(x) satisfies number;
}
export function log10(x: number): number {
	return __extern0$log10(x) satisfies number;
}
export function sin(x: number): number {
	return __extern0$sin(x) satisfies number;
}
export function cos(x: number): number {
	return __extern0$cos(x) satisfies number;
}
export function tan(x: number): number {
	return __extern0$tan(x) satisfies number;
}
export function asin(x: number): number {
	return __extern0$asin(x) satisfies number;
}
export function acos(x: number): number {
	return __extern0$acos(x) satisfies number;
}
export function atan(x: number): number {
	return __extern0$atan(x) satisfies number;
}
export function atan2(y: number, x: number): number {
	return __extern0$atan2(y, x) satisfies number;
}
export function hypot(a: number, b: number): number {
	return __extern0$hypot(a, b) satisfies number;
}
export function sinh(x: number): number {
	return __extern0$sinh(x) satisfies number;
}
export function cosh(x: number): number {
	return __extern0$cosh(x) satisfies number;
}
export function tanh(x: number): number {
	return __extern0$tanh(x) satisfies number;
}
export function asinh(x: number): number {
	return __extern0$asinh(x) satisfies number;
}
export function acosh(x: number): number {
	return __extern0$acosh(x) satisfies number;
}
export function atanh(x: number): number {
	return __extern0$atanh(x) satisfies number;
}
export function exp2(x: number): number {
	return __extern0$exp2(x) satisfies number;
}
export function expm1(x: number): number {
	return __extern0$expm1(x) satisfies number;
}
export function log1p(x: number): number {
	return __extern0$log1p(x) satisfies number;
}
export function trunc(x: number): number {
	return __extern0$trunc(x) satisfies number;
}
export function fmod(x: number, y: number): number {
	return __extern0$fmod(x, y) satisfies number;
}
export function random(): number {
	return __extern0$random() satisfies number;
}
export function randomInt(from: number, to: number): number {
	return __extern0$randomInt(from, to) satisfies number;
}
export function isFiniteNumber(n: number): boolean {
	return __extern0$isFiniteNumber(n) satisfies boolean;
}
export function isNaNNumber(n: number): boolean {
	return __extern0$isNaNNumber(n) satisfies boolean;
}
export function formatNumber(n: number, locale: string, minFraction: number, maxFraction: number, percent: boolean): string {
	return __extern0$formatNumber(n, locale, minFraction, maxFraction, percent) satisfies string;
}
export function formatCurrency(n: number, locale: string, currency: string, symbol: string, minFraction: number, maxFraction: number): string {
	return __extern0$formatCurrency(n, locale, currency, symbol, minFraction, maxFraction) satisfies string;
}
export function formatCompact(n: number, locale: string): string {
	return __extern0$formatCompact(n, locale) satisfies string;
}
export function formatCompactCurrency(n: number, locale: string, currency: string, symbol: string): string {
	return __extern0$formatCompactCurrency(n, locale, currency, symbol) satisfies string;
}
interface OwnCurrency {
	readonly symbol: string;
	readonly minimumFractionDigits: number;
	readonly maximumFractionDigits: number;
}
const ownCurrencies: Readonly<Record<string, OwnCurrency>> = { "FAIR": {
	symbol: "⊜",
	minimumFractionDigits: 2,
	maximumFractionDigits: 8
} };
function currencyText(n: number, locale: string, code: string, lo: number, hi: number): string {
	const $t0 = $own(ownCurrencies, code.toUpperCase());
	if ($t0 != null) {
		const min = lo < 0 ? $t0.minimumFractionDigits : lo;
		const max = hi < 0 ? $t0.maximumFractionDigits : hi;
		return formatCurrency(n, locale, code, $t0.symbol, min, max < min ? min : max);
	}
	return formatCurrency(n, locale, code, "", lo, hi);
}
function compactCurrencyText(n: number, locale: string, code: string): string {
	const $t1 = $own(ownCurrencies, code.toUpperCase());
	if ($t1 != null) {
		return formatCompactCurrency(n, locale, code, $t1.symbol);
	}
	return formatCompactCurrency(n, locale, code, "");
}
export type FloatingPointRoundingRule = "toNearestOrAwayFromZero" | "towardZero";
function compactTowardZero(n: number): number {
	if (!Number.isFinite(n)) {
		return n;
	}
	const size = Math.abs(n);
	let unit = 1;
	for (const step of [
		1e3,
		1e6,
		1e9,
		0xe8d4a51000
	]) {
		if (size >= step) {
			unit = step;
		}
	}
	const shown = unit === 1 ? Math.floor(size) : Math.floor(size * 10 / unit) * unit / 10;
	return n < 0 ? 0 - shown : shown;
}
export function Double$truncatingRemainder(self: number, other: number): number {
	return fmod(self, other);
}
export const Double$$pi: number = PI;
export const Double$$e: number = E;
export const Double$$infinity: number = INFINITY;
export const Double$$nan: number = NAN;
export const Double$$zero: number = 0;
export function Double$squareRoot(self: number): number {
	return sqrt(self);
}
export function Double$isFinite(self: number): boolean {
	return isFiniteNumber(self);
}
export function Double$isNaN(self: number): boolean {
	return isNaNNumber(self);
}
export function Double$isInfinite(self: number): boolean {
	return !isFiniteNumber(self) && !isNaNNumber(self);
}
export function Double$formatted(self: number, digits: number | undefined = undefined, fractionDigits: {
	readonly lowerBound: number;
	readonly upperBound: number;
} | undefined = undefined, currency: string | undefined = undefined, percent: boolean = false, locale: string = ""): string {
	const unset = 0 - 1;
	let lo = unset;
	let hi = unset;
	if (fractionDigits != null) {
		lo = fractionDigits.lowerBound;
		hi = fractionDigits.upperBound;
	} else {
		if (digits != null) {
			lo = digits;
			hi = digits;
		}
	}
	if (currency != null) {
		return currencyText(self, locale, currency, lo, hi);
	}
	if (lo < 0) {
		return formatNumber(self, locale, 0, 0, percent);
	}
	return formatNumber(self, locale, lo, hi, percent);
}
export function Double$compact(self: number, currency: string | undefined = undefined, rounding: FloatingPointRoundingRule = "toNearestOrAwayFromZero", locale: string = ""): string {
	const shown = rounding === "towardZero" ? compactTowardZero(self) : self;
	if (currency != null) {
		return compactCurrencyText(shown, locale, currency);
	}
	return formatCompact(shown, locale);
}
export function Double$$random(from: number, to: number): number {
	return from + random() * (to - from);
}
export const Int$$zero: number = 0;
export const Int$$max: number = 9007199254740991;
export const Int$$min: number = -9007199254740991;
export function Int$formatted(self: number, currency: string | undefined = undefined, percent: boolean = false, locale: string = ""): string {
	if (currency != null) {
		return currencyText(self, locale, currency, 0 - 1, 0 - 1);
	}
	return formatNumber(percent ? self / 100 : self, locale, 0, 0, percent);
}
export function Int$compact(self: number, currency: string | undefined = undefined, rounding: FloatingPointRoundingRule = "toNearestOrAwayFromZero", locale: string = ""): string {
	return Double$compact(self, currency, rounding, locale);
}
export function Int$isEven(self: number): boolean {
	return self % 2 === 0;
}
export function Int$$random(from: number, to: number): number {
	return randomInt(from, to);
}

// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { currentTimeZone as __extern0$currentTimeZone, dateFromParts as __extern0$dateFromParts, dateNow as __extern0$dateNow, dateOfMs as __extern0$dateOfMs, dateParts as __extern0$dateParts, formatDate as __extern0$formatDate, formatDateFields as __extern0$formatDateFields, formatRelative as __extern0$formatRelative, formatRelativeNumeric as __extern0$formatRelativeNumeric, isoString as __extern0$isoString, monotonicMs as __extern0$monotonicMs, msOfDate as __extern0$msOfDate, nowMs as __extern0$nowMs, parseISO as __extern0$parseISO, sameCalendarDay as __extern0$sameCalendarDay } from "./runtime.js";
import { String$paddingStart } from "./Core.js";
import { type Locale, type Locale$HourCycle } from "./Localization.js";
function $own<V>(map: Readonly<Record<string, V>> | null | undefined, key: string): V | undefined {
	return map != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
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
export function dateNow(): Date {
	return __extern0$dateNow() satisfies Date;
}
export function dateOfMs(ms: number): Date {
	return __extern0$dateOfMs(ms) satisfies Date;
}
export function msOfDate(date: Date): number {
	return __extern0$msOfDate(date) satisfies number;
}
export function nowMs(): number {
	return __extern0$nowMs() satisfies number;
}
export function monotonicMs(): number {
	return __extern0$monotonicMs() satisfies number;
}
export function parseISO(s: string): number | undefined {
	return (__extern0$parseISO(s) ?? undefined) satisfies number | undefined;
}
export function isoString(ms: number): string {
	return __extern0$isoString(ms) satisfies string;
}
export function formatDate(ms: number, locale: string, date: string, time: string, timeZone: string): string {
	return __extern0$formatDate(ms, locale, date, time, timeZone) satisfies string;
}
export function formatDateFields(ms: number, locale: string, options: Readonly<Record<string, string>>, timeZone: string): string {
	return __extern0$formatDateFields(ms, locale, options, timeZone) satisfies string;
}
export function formatRelative(value: number, unit: string, locale: string, style: string): string {
	return __extern0$formatRelative(value, unit, locale, style) satisfies string;
}
export function formatRelativeNumeric(value: number, unit: string, locale: string, style: string): string {
	return __extern0$formatRelativeNumeric(value, unit, locale, style) satisfies string;
}
export function dateParts(ms: number, utc: boolean): DateComponents {
	return __extern0$dateParts(ms, utc) satisfies DateComponents;
}
export function sameCalendarDay(a: Date, b: Date, utc: boolean): boolean {
	return __extern0$sameCalendarDay(a, b, utc) satisfies boolean;
}
export function dateFromParts(year: number, month: number, day: number, hour: number, minute: number, second: number, utc: boolean): number {
	return __extern0$dateFromParts(year, month, day, hour, minute, second, utc) satisfies number;
}
export function currentTimeZone(): string {
	return __extern0$currentTimeZone() satisfies string;
}
export type DateParseStrategy = "iso8601";
export interface DateParseError {
	readonly text: string;
}
export interface Duration {
	readonly seconds: number;
}
export type DateStyle = "omitted" | "numeric" | "abbreviated" | "long" | "complete";
export type TimeStyle = "omitted" | "shortened" | "standard" | "complete";
export type DigitStyle = "defaultDigits" | "twoDigits";
export type AMPMStyle = "omitted" | "narrow" | "abbreviated" | "wide";
export interface HourStyle {
	readonly digits: string;
	readonly amPM: AMPMStyle;
}
export function HourStyle$$defaultDigits(amPM: AMPMStyle): HourStyle {
	return {
		digits: "numeric",
		amPM
	};
}
export function HourStyle$$twoDigits(amPM: AMPMStyle): HourStyle {
	return {
		digits: "2-digit",
		amPM
	};
}
export function HourStyle$$get$defaultDigitsNoAMPM(): HourStyle {
	return {
		digits: "numeric",
		amPM: "omitted"
	};
}
export function HourStyle$$get$twoDigitsNoAMPM(): HourStyle {
	return {
		digits: "2-digit",
		amPM: "omitted"
	};
}
export type MonthStyle = "defaultDigits" | "twoDigits" | "wide" | "abbreviated" | "narrow";
export type WeekdayStyle = "wide" | "abbreviated" | "narrow";
export type RelativePresentation = "numeric" | "named";
export type RelativeUnitsStyle = "wide" | "abbreviated" | "narrow";
export type RelativeField = "year" | "month" | "week" | "day" | "hour" | "minute" | "second";
export interface DateFormat {
	readonly kind: string;
	readonly fields: Readonly<Record<string, string>>;
}
export function DateFormat$$get$relative(): DateFormat {
	return {
		kind: "relative",
		fields: {}
	};
}
export function DateFormat$$relativeTime(presentation: RelativePresentation, unitsStyle: RelativeUnitsStyle = "wide", allowedFields: readonly RelativeField[] = []): DateFormat {
	const style = unitsStyle === "abbreviated" ? "short" : unitsStyle === "narrow" ? "narrow" : "long";
	let fields: Record<string, string> = {
		"presentation": presentation === "numeric" ? "numeric" : "named",
		"style": style
	};
	if (!(allowedFields.length === 0)) {
		const $t0 = "allowed";
		$put(fields, $t0, "," + allowedFields.map(($0: RelativeField) => relativeFieldName($0)).join(",") + ",");
	}
	return {
		kind: "relativeUnits",
		fields: { ...fields }
	};
}
export function DateFormat$$get$abbreviated(): DateFormat {
	return {
		kind: "abbreviated",
		fields: {}
	};
}
export function DateFormat$$get$iso8601(): DateFormat {
	return {
		kind: "iso8601",
		fields: {}
	};
}
export function DateFormat$$get$dateTime(): DateFormat {
	return {
		kind: "fields",
		fields: {}
	};
}
export function DateFormat$year(self: DateFormat, style: DigitStyle = "defaultDigits"): DateFormat {
	return DateFormat$field(self, "year", digits(style));
}
export function DateFormat$month(self: DateFormat, style: MonthStyle = "abbreviated"): DateFormat {
	return DateFormat$field(self, "month", monthName(style));
}
export function DateFormat$day(self: DateFormat, style: DigitStyle = "defaultDigits"): DateFormat {
	return DateFormat$field(self, "day", digits(style));
}
export function DateFormat$weekday(self: DateFormat, style: WeekdayStyle = "abbreviated"): DateFormat {
	return DateFormat$field(self, "weekday", weekdayName(style));
}
export function DateFormat$hour(self: DateFormat, style: HourStyle | undefined = undefined): DateFormat {
	if (!(style != null)) {
		return DateFormat$field(self, "hour", "numeric");
	}
	const hour = DateFormat$field(self, "hour", style.digits);
	return style.amPM === "omitted" ? DateFormat$field(hour, "amPM", "omitted") : hour;
}
export function DateFormat$minute(self: DateFormat, style: DigitStyle = "defaultDigits"): DateFormat {
	return DateFormat$field(self, "minute", digits(style));
}
export function DateFormat$second(self: DateFormat, style: DigitStyle = "defaultDigits"): DateFormat {
	return DateFormat$field(self, "second", digits(style));
}
export function DateFormat$locale(self: DateFormat, locale: Locale): DateFormat {
	const written = DateFormat$field(self, "locale", locale.identifier);
	if (!(locale.hourCycle != null)) {
		return written;
	}
	return DateFormat$field(written, "hourCycle", hourCycleName(locale.hourCycle));
}
function DateFormat$field(self: DateFormat, name: string, value: string): DateFormat {
	return {
		kind: "fields",
		fields: {
			...self.fields,
			[name]: value
		}
	};
}
export interface DateComponents {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly hour: number;
	readonly minute: number;
	readonly second: number;
	readonly weekday: number;
}
export function Date$$init(): Date {
	let self!: Date;
	self = dateNow();
	return self;
}
export function Date$$init$timeIntervalSince1970(seconds: number): Date {
	let self!: Date;
	self = dateOfMs(seconds * 1e3);
	return self;
}
export function Date$$init$millisecondsSince1970(ms: number): Date {
	let self!: Date;
	self = dateOfMs(ms);
	return self;
}
export function Date$$init$_$strategy(text: string, strategy: DateParseStrategy): Date {
	let self!: Date;
	const $t1 = parseISO(text);
	if (!($t1 != null)) {
		throw { text };
	}
	self = dateOfMs($t1);
	return self;
}
export function Date$$get$now(): Date {
	return dateNow();
}
export function Date$$fromMilliseconds(ms: number): Date {
	return dateOfMs(ms);
}
export function Date$$parse(text: string): Date | undefined {
	const $t2 = parseISO(text);
	if (!($t2 != null)) {
		return undefined;
	}
	return dateOfMs($t2);
}
export function Date$timeIntervalSince1970(self: Date): number {
	return msOfDate(self) / 1e3;
}
export function Date$millisecondsSince1970(self: Date): number {
	return msOfDate(self);
}
export function Date$addingTimeInterval(self: Date, seconds: number): Date {
	return dateOfMs(msOfDate(self) + seconds * 1e3);
}
export function Date$timeIntervalSince(self: Date, other: Date): number {
	return (msOfDate(self) - msOfDate(other)) / 1e3;
}
export function Date$iso8601(self: Date): string {
	return isoString(Date$millisecondsSince1970(self));
}
export function Date$adding(self: Date, duration: Duration): Date {
	return Date$addingTimeInterval(self, duration.seconds);
}
export function Date$distance(self: Date, other: Date): Duration {
	return { seconds: Date$timeIntervalSince1970(other) - Date$timeIntervalSince1970(self) };
}
export function Date$isBefore(self: Date, other: Date): boolean {
	return Date$timeIntervalSince1970(self) < Date$timeIntervalSince1970(other);
}
export function Date$isAfter(self: Date, other: Date): boolean {
	return Date$timeIntervalSince1970(self) > Date$timeIntervalSince1970(other);
}
export function Date$formatted(self: Date, format: DateFormat = DateFormat$$get$dateTime(), date: DateStyle | undefined = undefined, time: TimeStyle | undefined = undefined, locale: string = "", timeZone: string = "", now: Date = Date$$get$now()): string {
	if (date != null || time != null) {
		return formatDate(Date$millisecondsSince1970(self), locale, dateStyleName(date ?? "omitted"), timeStyleName(time ?? "omitted"), timeZone);
	}
	if (format.kind === "relative") {
		return relativeText(Date$timeIntervalSince1970(self) - Date$timeIntervalSince1970(now), locale, "long");
	} else if (format.kind === "relativeUnits") {
		const $t3 = $own(format.fields, "allowed");
		if ($t3 != null) {
			return relativeFieldsText(Date$timeIntervalSince1970(self) - Date$timeIntervalSince1970(now), locale, $own(format.fields, "style") ?? "long", $own(format.fields, "presentation") === "numeric", $t3);
		}
		return relativeUnitsText(Date$timeIntervalSince1970(self) - Date$timeIntervalSince1970(now), locale, $own(format.fields, "style") ?? "long", $own(format.fields, "presentation") === "numeric");
	} else if (format.kind === "abbreviated") {
		return abbreviatedText(Date$timeIntervalSince1970(now) - Date$timeIntervalSince1970(self));
	} else if (format.kind === "iso8601") {
		return Date$iso8601(self);
	} else {
		const fields = Object.keys(format.fields).length === 0 ? {
			"year": "numeric",
			"month": "numeric",
			"day": "numeric",
			"hour": "numeric",
			"minute": "2-digit"
		} : format.fields;
		return formatDateFields(Date$millisecondsSince1970(self), locale, fields, timeZone);
	}
}
export function Date$components(self: Date, utc: boolean = false): DateComponents {
	return dateParts(Date$millisecondsSince1970(self), utc);
}
function hourCycleName(cycle: Locale$HourCycle): string {
	return cycle === "zeroToEleven" ? "h11" : cycle === "oneToTwelve" ? "h12" : cycle === "zeroToTwentyThree" ? "h23" : "h24";
}
function dateStyleName(style: DateStyle): string {
	return style === "omitted" ? "omitted" : style === "numeric" ? "numeric" : style === "abbreviated" ? "medium" : style === "long" ? "long" : "full";
}
function timeStyleName(style: TimeStyle): string {
	return style === "omitted" ? "omitted" : style === "shortened" ? "short" : style === "standard" ? "medium" : "long";
}
function digits(style: DigitStyle): string {
	return style === "defaultDigits" ? "numeric" : "2-digit";
}
function monthName(style: MonthStyle): string {
	return style === "defaultDigits" ? "numeric" : style === "twoDigits" ? "2-digit" : style === "wide" ? "long" : style === "abbreviated" ? "short" : "narrow";
}
function weekdayName(style: WeekdayStyle): string {
	return style === "wide" ? "long" : style === "abbreviated" ? "short" : "narrow";
}
function relativeText(seconds: number, locale: string, style: string): string {
	const size = Math.abs(seconds);
	if (size < 60) {
		return formatRelative(Math.round(seconds), "second", locale, style);
	}
	if (size < 3600) {
		return formatRelative(Math.round(seconds / 60), "minute", locale, style);
	}
	if (size < 86400) {
		return formatRelative(Math.round(seconds / 3600), "hour", locale, style);
	}
	if (size < 604800) {
		return formatRelative(Math.round(seconds / 86400), "day", locale, style);
	}
	if (size < 2629800) {
		return formatRelative(Math.round(seconds / 604800), "week", locale, style);
	}
	if (size < 31557600) {
		return formatRelative(Math.round(seconds / 2629800), "month", locale, style);
	}
	return formatRelative(Math.round(seconds / 31557600), "year", locale, style);
}
function relativeUnitsText(seconds: number, locale: string, style: string, numeric: boolean): string {
	const size = Math.abs(seconds);
	const write = (value: number, unit: string) => numeric ? formatRelativeNumeric(value, unit, locale, style) : formatRelative(value, unit, locale, style);
	if (size < 45) {
		return write(0, "second");
	}
	if (size < 2700) {
		return write(Math.round(seconds / 60), "minute");
	}
	if (size < 79200) {
		return write(Math.round(seconds / 3600), "hour");
	}
	if (size < 2246400) {
		return write(Math.round(seconds / 86400), "day");
	}
	if (size < 27648e3) {
		return write(Math.round(seconds / 2592e3), "month");
	}
	return write(Math.round(seconds / 31536e3), "year");
}
function relativeFieldName(field: RelativeField): string {
	return field === "year" ? "year" : field === "month" ? "month" : field === "week" ? "week" : field === "day" ? "day" : field === "hour" ? "hour" : field === "minute" ? "minute" : "second";
}
function relativeFieldSeconds(unit: string): number {
	return unit === "year" ? 31536e3 : unit === "month" ? 2592e3 : unit === "week" ? 604800 : unit === "day" ? 86400 : unit === "hour" ? 3600 : unit === "minute" ? 60 : 1;
}
function relativeFieldsText(seconds: number, locale: string, style: string, numeric: boolean, allowed: string): string {
	const write = (value: number, unit: string) => numeric ? formatRelativeNumeric(value, unit, locale, style) : formatRelative(value, unit, locale, style);
	const size = Math.abs(seconds);
	let smallest = "second";
	for (const unit of [
		"year",
		"month",
		"week",
		"day",
		"hour",
		"minute",
		"second"
	]) {
		if (!allowed.includes(`,${unit},`)) {
			continue;
		}
		smallest = unit;
		const whole = Math.floor(size / relativeFieldSeconds(unit));
		if (whole >= 1) {
			return write(seconds < 0 ? 0 - whole : whole, unit);
		}
	}
	return write(0, smallest);
}
function abbreviatedText(ago: number): string {
	const s = Math.abs(ago);
	if (s < 60) {
		return "now";
	}
	if (s < 3600) {
		return `${Math.floor(s / 60)}m`;
	}
	if (s < 86400) {
		return `${Math.floor(s / 3600)}h`;
	}
	if (s < 604800) {
		return `${Math.floor(s / 86400)}d`;
	}
	if (s < 31557600) {
		return `${Math.floor(s / 604800)}w`;
	}
	return `${Math.floor(s / 31557600)}y`;
}
export function Duration$$milliseconds(n: number): Duration {
	return { seconds: n / 1e3 };
}
export function Duration$$seconds(n: number): Duration {
	return { seconds: n };
}
export function Duration$$minutes(n: number): Duration {
	return { seconds: n * 60 };
}
export function Duration$$hours(n: number): Duration {
	return { seconds: n * 3600 };
}
export function Duration$$days(n: number): Duration {
	return { seconds: n * 86400 };
}
export const Duration$$zero: Duration = { seconds: 0 };
export function Duration$milliseconds(self: Duration): number {
	return self.seconds * 1e3;
}
export function Duration$plus(self: Duration, other: Duration): Duration {
	return { seconds: self.seconds + other.seconds };
}
export function Duration$times(self: Duration, factor: number): Duration {
	return { seconds: self.seconds * factor };
}
export function Duration$unitsText(self: Duration): string {
	const total = Math.max(0, Math.trunc(Math.floor(self.seconds)));
	const h = Math.trunc(total / 3600);
	const m = Math.trunc(total % 3600 / 60);
	const sec = total % 60;
	if (h > 0) {
		return `${h}h ${m}m`;
	}
	if (m > 0) {
		return `${m}m ${sec}s`;
	}
	return `${sec}s`;
}
export function Duration$clockText(self: Duration): string {
	const total = Math.trunc(Math.floor(self.seconds));
	const h = Math.trunc(total / 3600);
	const m = Math.trunc(total % 3600 / 60);
	const sec = total % 60;
	const mm = h > 0 ? String$paddingStart(`${m}`, 2, "0") : `${m}`;
	const ss = String$paddingStart(`${sec}`, 2, "0");
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
export interface ContinuousClock {
	readonly milliseconds: number;
}
export function ContinuousClock$$get$now(): ContinuousClock {
	return { milliseconds: monotonicMs() };
}
export function ContinuousClock$elapsed(self: ContinuousClock): Duration {
	return Duration$$milliseconds(monotonicMs() - self.milliseconds);
}
export interface Calendar {
	utc: boolean;
}
export function Calendar$$get$current(): Calendar {
	return { utc: false };
}
export function Calendar$$get$timeZone(): string {
	return currentTimeZone();
}
export function Calendar$date(self: Calendar, year: number, month: number, day: number, hour: number = 0, minute: number = 0, second: number = 0): Date {
	return Date$$fromMilliseconds(dateFromParts(year, month, day, hour, minute, second, self.utc));
}
export function Calendar$startOfDay(self: Calendar, date: Date): Date {
	const c = Date$components(date, self.utc);
	return Calendar$date(self, c.year, c.month, c.day);
}
export function Calendar$isSameDay(self: Calendar, a: Date, b: Date): boolean {
	return sameCalendarDay(a, b, self.utc);
}

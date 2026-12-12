// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { localize as __extern0$localize, pluralCategory as __extern0$pluralCategory, preferredLocale as __extern0$preferredLocale, regionName as __extern0$regionName, registerCatalog as __extern0$registerCatalog, setPreferredLocale as __extern0$setPreferredLocale } from "./runtime.js";
import { type JSONValue } from "./JSON.js";
export function localize(key: string, args: Readonly<Record<string, string>>, count: number | undefined, locale: string | undefined, defaultValue: string | undefined): string {
	return __extern0$localize(key, args, count, locale, defaultValue) satisfies string;
}
export function registerCatalog(locale: string, catalog: unknown): void {
	__extern0$registerCatalog(locale, catalog);
}
export function setPreferredLocale(locale: string): void {
	__extern0$setPreferredLocale(locale);
}
export function preferredLocale(): string {
	return __extern0$preferredLocale() satisfies string;
}
export function pluralCategoryOf(n: number, locale: string): string {
	return __extern0$pluralCategory(n, locale) satisfies string;
}
export function regionNameOf(code: string, locale: string): string | undefined {
	return (__extern0$regionName(code, locale) ?? undefined) satisfies string | undefined;
}
export interface Locale {
	readonly identifier: string;
	readonly hourCycle?: Locale$HourCycle | undefined;
}
export type Locale$HourCycle = "zeroToEleven" | "oneToTwelve" | "zeroToTwentyThree" | "oneToTwentyFour";
export type HourCycle = Locale$HourCycle;
export function Locale$$get$current(): Locale {
	return { identifier: preferredLocale() };
}
export function Locale$$prefer(locale: Locale): void {
	setPreferredLocale(locale.identifier);
}
export function Locale$languageCode(self: Locale): string {
	return self.identifier.split("-")[0] ?? self.identifier;
}
export function Locale$regionCode(self: Locale): string | undefined {
	return self.identifier.split("-")[1];
}
export function Locale$pluralCategory(self: Locale, n: number): string {
	return pluralCategoryOf(n, self.identifier);
}
export function Locale$localizedString(self: Locale, code: string): string | undefined {
	return regionNameOf(code, self.identifier);
}
export function String$$localized(key: string, args: Readonly<Record<string, string>> = {}, count: number | undefined = undefined, locale: string | undefined = undefined, defaultValue: string | undefined = undefined): string {
	return localize(key, args, count, locale, defaultValue);
}
export function registerLocalizations(locale: string, catalog: unknown): void {
	registerCatalog(locale, catalog);
}

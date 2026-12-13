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
export type CommonString = "back" | "cancel" | "close" | "retry" | "done" | "save" | "delete" | "edit" | "share" | "more" | "remove" | "search" | "send" | "copy" | "add" | "ok" | "next" | "loading" | "failed" | "noResults" | "loadMore";
export function String$$common(word: CommonString): string {
	if (word === "back") {
		return localize("bloom.back", {}, undefined, undefined, "Back");
	} else if (word === "cancel") {
		return localize("bloom.cancel", {}, undefined, undefined, "Cancel");
	} else if (word === "close") {
		return localize("bloom.close", {}, undefined, undefined, "Close");
	} else if (word === "retry") {
		return localize("bloom.retry", {}, undefined, undefined, "Try again");
	} else if (word === "done") {
		return localize("bloom.done", {}, undefined, undefined, "Done");
	} else if (word === "save") {
		return localize("bloom.save", {}, undefined, undefined, "Save");
	} else if (word === "delete") {
		return localize("bloom.delete", {}, undefined, undefined, "Delete");
	} else if (word === "edit") {
		return localize("bloom.edit", {}, undefined, undefined, "Edit");
	} else if (word === "share") {
		return localize("bloom.share", {}, undefined, undefined, "Share");
	} else if (word === "more") {
		return localize("bloom.more", {}, undefined, undefined, "More");
	} else if (word === "remove") {
		return localize("bloom.remove", {}, undefined, undefined, "Remove");
	} else if (word === "search") {
		return localize("bloom.search", {}, undefined, undefined, "Search");
	} else if (word === "send") {
		return localize("bloom.send", {}, undefined, undefined, "Send");
	} else if (word === "copy") {
		return localize("bloom.copy", {}, undefined, undefined, "Copy");
	} else if (word === "add") {
		return localize("bloom.add", {}, undefined, undefined, "Add");
	} else if (word === "ok") {
		return localize("bloom.ok", {}, undefined, undefined, "OK");
	} else if (word === "next") {
		return localize("bloom.next", {}, undefined, undefined, "Next");
	} else if (word === "loading") {
		return localize("bloom.loading", {}, undefined, undefined, "Loading…");
	} else if (word === "failed") {
		return localize("bloom.failed", {}, undefined, undefined, "Something went wrong");
	} else if (word === "noResults") {
		return localize("bloom.noResults", {}, undefined, undefined, "No results");
	} else {
		return localize("bloom.loadMore", {}, undefined, undefined, "Load more");
	}
}
export function registerLocalizations(locale: string, catalog: unknown): void {
	registerCatalog(locale, catalog);
}

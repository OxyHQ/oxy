// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
export const ACCOUNT_CATEGORY_IDS: readonly string[] = [
	"news",
	"politics",
	"business",
	"startup",
	"finance",
	"crypto",
	"marketplace",
	"retail",
	"real_estate",
	"agency",
	"landlord",
	"cooperative",
	"architecture",
	"technology",
	"software",
	"ai",
	"security",
	"automation",
	"science",
	"education",
	"books",
	"health",
	"fitness",
	"sports",
	"gaming",
	"music",
	"film",
	"podcast",
	"art",
	"photography",
	"comedy",
	"food",
	"travel",
	"fashion",
	"home_garden",
	"diy",
	"automotive",
	"animals",
	"family",
	"nonprofit",
	"government",
	"community",
	"activism",
	"environment",
	"religion",
	"other"
];
export const RETIRED_ACCOUNT_CATEGORY_IDS: readonly string[] = [];
export const SELECTABLE_ACCOUNT_CATEGORY_IDS: readonly string[] = ACCOUNT_CATEGORY_IDS.filter(($0: string) => !RETIRED_ACCOUNT_CATEGORY_IDS.includes($0));
export const MAX_ACCOUNT_CATEGORIES = 4;
export const ACCOUNT_CATEGORY_KINDS: readonly string[] = [
	"organization",
	"project",
	"bot",
	"channel",
	"community"
];
export function kindAcceptsAccountCategories(kind: string | undefined): boolean {
	return ACCOUNT_CATEGORY_KINDS.includes(kind ?? "");
}
export function isKnownAccountCategory(id: string): boolean {
	return ACCOUNT_CATEGORY_IDS.includes(id);
}
export function toggleAccountCategory(current: readonly string[], id: string): readonly string[] {
	if (current.includes(id)) {
		return current.filter(($0: string) => $0 !== id);
	}
	if (current.length >= MAX_ACCOUNT_CATEGORIES) {
		return current;
	}
	return [...current, id];
}
export function promoteAccountCategory(current: readonly string[], id: string): readonly string[] {
	if (!current.includes(id)) {
		return current;
	}
	return [id, ...current.filter(($0: string) => $0 !== id)];
}
export function accountCategoriesEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every(($x0, $i0) => $x0 === b[$i0]!);
}

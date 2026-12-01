// Generated from bloom/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { String$droppingPrefix } from "../../std/Bloom/Core.js";
import { type Codec, type JSONValue, Optional$$decode, Optional$$encode, String$$decode, String$$encode, jsonField, jsonObject } from "../../std/Bloom/JSON.js";
import { type URL, URL$$init$string } from "../../std/Bloom/URL.js";
export interface ProfileLink {
	readonly id: string;
	readonly title?: string | undefined;
	readonly url: string;
	readonly description?: string | undefined;
	readonly image?: string | undefined;
	readonly faviconUrl?: string | undefined;
}
export function ProfileLink$$decode(value: unknown, at: string): ProfileLink {
	return {
		id: String$$decode(jsonField(value, "id", at), "ProfileLink.id"),
		title: Optional$$decode(jsonField(value, "title", at), "ProfileLink.title", String$$decode),
		url: String$$decode(jsonField(value, "url", at), "ProfileLink.url"),
		description: Optional$$decode(jsonField(value, "description", at), "ProfileLink.description", String$$decode),
		image: Optional$$decode(jsonField(value, "image", at), "ProfileLink.image", String$$decode),
		faviconUrl: Optional$$decode(jsonField(value, "faviconUrl", at), "ProfileLink.faviconUrl", String$$decode)
	};
}
export function ProfileLink$$encode(value: ProfileLink): unknown {
	return jsonObject({
		"id": String$$encode(value.id),
		"title": Optional$$encode(value.title, String$$encode),
		"url": String$$encode(value.url),
		"description": Optional$$encode(value.description, String$$encode),
		"image": Optional$$encode(value.image, String$$encode),
		"faviconUrl": Optional$$encode(value.faviconUrl, String$$encode)
	});
}
export const ProfileLink$$self: Codec<ProfileLink> = {
	decode: ProfileLink$$decode,
	encode: ProfileLink$$encode
};
export interface ProfileLinkMetadata {
	readonly url: string;
	readonly title?: string | undefined;
	readonly description?: string | undefined;
	readonly image?: string | undefined;
	readonly id?: string | undefined;
	readonly faviconUrl?: string | undefined;
}
export function ProfileLinkMetadata$$decode(value: unknown, at: string): ProfileLinkMetadata {
	return {
		url: String$$decode(jsonField(value, "url", at), "ProfileLinkMetadata.url"),
		title: Optional$$decode(jsonField(value, "title", at), "ProfileLinkMetadata.title", String$$decode),
		description: Optional$$decode(jsonField(value, "description", at), "ProfileLinkMetadata.description", String$$decode),
		image: Optional$$decode(jsonField(value, "image", at), "ProfileLinkMetadata.image", String$$decode),
		id: Optional$$decode(jsonField(value, "id", at), "ProfileLinkMetadata.id", String$$decode),
		faviconUrl: Optional$$decode(jsonField(value, "faviconUrl", at), "ProfileLinkMetadata.faviconUrl", String$$decode)
	};
}
export function ProfileLinkMetadata$$encode(value: ProfileLinkMetadata): unknown {
	return jsonObject({
		"url": String$$encode(value.url),
		"title": Optional$$encode(value.title, String$$encode),
		"description": Optional$$encode(value.description, String$$encode),
		"image": Optional$$encode(value.image, String$$encode),
		"id": Optional$$encode(value.id, String$$encode),
		"faviconUrl": Optional$$encode(value.faviconUrl, String$$encode)
	});
}
export const ProfileLinkMetadata$$self: Codec<ProfileLinkMetadata> = {
	decode: ProfileLinkMetadata$$decode,
	encode: ProfileLinkMetadata$$encode
};
export function cleanLinkURL(value: string): string | undefined {
	const trimmed = value.trim();
	return trimmed.length === 0 ? undefined : trimmed;
}
export function normalizedProfileLinks(linksMetadata: (readonly ProfileLinkMetadata[]) | undefined, links: (readonly string[]) | undefined): readonly ProfileLink[] {
	let result: ProfileLink[] = [];
	if (linksMetadata != null && !(linksMetadata.length === 0)) {
		let index = 0;
		for (const entry of linksMetadata) {
			const $t0 = cleanLinkURL(entry.url);
			if ($t0 != null) {
				const given = entry.id ?? "";
				const id = given.trim().length === 0 ? `${index}` : given;
				result.push({
					id,
					title: entry.title,
					url: $t0,
					description: entry.description,
					image: entry.image,
					faviconUrl: entry.faviconUrl
				});
			}
			index = index + 1;
		}
		return result;
	}
	if (links != null) {
		let index = 0;
		for (const value of links) {
			const $t1 = cleanLinkURL(value);
			if ($t1 != null) {
				result.push({
					id: `${index}`,
					url: $t1
				});
			}
			index = index + 1;
		}
	}
	return result;
}
export interface SupportProvider {
	readonly id: string;
	readonly name: string;
}
export function SupportProvider$$decode(value: unknown, at: string): SupportProvider {
	return {
		id: String$$decode(jsonField(value, "id", at), "SupportProvider.id"),
		name: String$$decode(jsonField(value, "name", at), "SupportProvider.name")
	};
}
export function SupportProvider$$encode(value: SupportProvider): unknown {
	return jsonObject({
		"id": String$$encode(value.id),
		"name": String$$encode(value.name)
	});
}
export const SupportProvider$$self: Codec<SupportProvider> = {
	decode: SupportProvider$$decode,
	encode: SupportProvider$$encode
};
export interface SupportHost {
	readonly provider: SupportProvider;
	readonly host: string;
}
export const supportHosts: readonly SupportHost[] = [
	{
		provider: {
			id: "patreon",
			name: "Patreon"
		},
		host: "patreon.com"
	},
	{
		provider: {
			id: "kofi",
			name: "Ko-fi"
		},
		host: "ko-fi.com"
	},
	{
		provider: {
			id: "buymeacoffee",
			name: "Buy Me a Coffee"
		},
		host: "buymeacoffee.com"
	},
	{
		provider: {
			id: "github-sponsors",
			name: "GitHub Sponsors"
		},
		host: "github.com"
	},
	{
		provider: {
			id: "liberapay",
			name: "Liberapay"
		},
		host: "liberapay.com"
	}
];
export function supportProviderOf(url: string): SupportProvider | undefined {
	const $t2 = URL$$init$string(url);
	if (!($t2 != null)) {
		return undefined;
	}
	const host = String$droppingPrefix($t2.host.toLowerCase(), "www.");
	for (const known of supportHosts) {
		if (host !== known.host && !host.endsWith(`.${known.host}`)) {
			continue;
		}
		if (known.provider.id === "github-sponsors" && !$t2.path.toLowerCase().startsWith("/sponsors/")) {
			continue;
		}
		return known.provider;
	}
	return undefined;
}

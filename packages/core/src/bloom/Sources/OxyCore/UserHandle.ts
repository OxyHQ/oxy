// Generated from bloom/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { String$droppingPrefix } from "../../std/Bloom/Core.js";
export const UserHandleInput$$UserHandleSource: UserHandleSource$Witness<UserHandleInput> = { userHandleInput: UserHandleInput$userHandleInput };
export interface UserHandleInput {
	readonly username?: string | undefined;
	readonly handle?: string | undefined;
	readonly instance?: string | undefined;
	readonly isFederated?: boolean | undefined;
	readonly type?: string | undefined;
	readonly federationDomain?: string | undefined;
}
export interface UserHandleSource$Witness<Self> {
	userHandleInput(self: Self): UserHandleInput;
}
export type UserHandleSource = {
	readonly self: unknown;
	readonly w: UserHandleSource$Witness<unknown>;
};
export function UserHandleInput$userHandleInput(self: UserHandleInput): UserHandleInput {
	return self;
}
export function handlePart(value: string | undefined): string | undefined {
	if (!(value != null)) {
		return undefined;
	}
	let part = value.trim();
	while (part.startsWith("@")) {
		part = String$droppingPrefix(part, "@");
	}
	if (part.length === 0 || part.includes("/") || part.includes("?") || part.includes("#")) {
		return undefined;
	}
	return part;
}
export function normalizedUserHandle(input: UserHandleInput | undefined): string | undefined {
	if (!(input != null)) {
		return undefined;
	}
	const $t0 = handlePart(input.username ?? input.handle);
	if (!($t0 != null)) {
		return undefined;
	}
	const federated = input.isFederated === true || input.type === "federated";
	if (federated && !$t0.includes("@")) {
		const $t1 = handlePart(input.instance ?? input.federationDomain);
		if ($t1 != null) {
			return `${$t0}@${$t1}`;
		}
	}
	return $t0;
}

// Generated from bloom/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import type { TokenClaims } from "./TokenClaims.js";
import { type Task, Task$$run, Task$value } from "../../std/Bloom/Concurrency.js";
import { type Codec, type JSONValue, Optional$$decode, Optional$$encode, String$$decode, String$$encode, jsonField, jsonObject } from "../../std/Bloom/JSON.js";
import { Date$$init$_$strategy, Date$$init$millisecondsSince1970, Date$$init$timeIntervalSince1970, Date$$parse, Date$millisecondsSince1970 } from "../../std/Bloom/Time.js";
import { type OxyCredentials, OxyCredentials$$init, OxyCredentials$authorization, OxyCredentials$endSession, OxyCredentials$epoch, OxyCredentials$noteRefreshRateLimited, OxyCredentials$setAuthRefreshHandler, OxyCredentials$setTokens } from "./Credentials.js";
import { type ClaimsDecoder } from "./TokenClaims.js";
const $jsRaw: unique symbol = Symbol("jsRaw");
type $Tail<F> = F extends (self: never, ...rest: infer R) => unknown ? R : never;
export interface PersistedAuthState {
	sessionId: string;
	userId: string;
	deviceId?: string | undefined;
	deviceSecret?: string | undefined;
	accessToken?: string | undefined;
	expiresAt?: string | undefined;
}
export function PersistedAuthState$$decode(value: unknown, at: string): PersistedAuthState {
	return {
		sessionId: String$$decode(jsonField(value, "sessionId", at), "PersistedAuthState.sessionId"),
		userId: String$$decode(jsonField(value, "userId", at), "PersistedAuthState.userId"),
		deviceId: Optional$$decode(jsonField(value, "deviceId", at), "PersistedAuthState.deviceId", String$$decode),
		deviceSecret: Optional$$decode(jsonField(value, "deviceSecret", at), "PersistedAuthState.deviceSecret", String$$decode),
		accessToken: Optional$$decode(jsonField(value, "accessToken", at), "PersistedAuthState.accessToken", String$$decode),
		expiresAt: Optional$$decode(jsonField(value, "expiresAt", at), "PersistedAuthState.expiresAt", String$$decode)
	};
}
export function PersistedAuthState$$encode(value: PersistedAuthState): unknown {
	return jsonObject({
		"sessionId": String$$encode(value.sessionId),
		"userId": String$$encode(value.userId),
		"deviceId": Optional$$encode(value.deviceId, String$$encode),
		"deviceSecret": Optional$$encode(value.deviceSecret, String$$encode),
		"accessToken": Optional$$encode(value.accessToken, String$$encode),
		"expiresAt": Optional$$encode(value.expiresAt, String$$encode)
	});
}
export const PersistedAuthState$$self: Codec<PersistedAuthState> = {
	decode: PersistedAuthState$$decode,
	encode: PersistedAuthState$$encode
};
export interface CredentialStore$Witness<Self> {
	load(self: Self): Promise<PersistedAuthState | undefined>;
	save(self: Self, state: PersistedAuthState): Promise<boolean>;
	saveIfCurrent(self: Self, next: PersistedAuthState, expected: PersistedAuthState): Promise<boolean>;
	isSignInSuppressed(self: Self): Promise<boolean>;
	suppressSignIn(self: Self, expected: PersistedAuthState): Promise<boolean>;
}
export type CredentialStore = {
	readonly self: unknown;
	readonly w: CredentialStore$Witness<unknown>;
};
export interface SessionAccount {
	readonly accountId: string;
	readonly sessionId: string;
}
export function SessionAccount$$decode(value: unknown, at: string): SessionAccount {
	return {
		accountId: String$$decode(jsonField(value, "accountId", at), "SessionAccount.accountId"),
		sessionId: String$$decode(jsonField(value, "sessionId", at), "SessionAccount.sessionId")
	};
}
export function SessionAccount$$encode(value: SessionAccount): unknown {
	return jsonObject({
		"accountId": String$$encode(value.accountId),
		"sessionId": String$$encode(value.sessionId)
	});
}
export const SessionAccount$$self: Codec<SessionAccount> = {
	decode: SessionAccount$$decode,
	encode: SessionAccount$$encode
};
export interface DeviceMint {
	readonly accessToken: string;
	readonly expiresAt: string;
	readonly nextDeviceSecret: string;
	readonly deviceId: string;
	readonly activeAccountId: string | undefined;
	readonly accounts: readonly SessionAccount[];
}
export type MintReply = {
	readonly kind: "minted";
	readonly _0: DeviceMint;
} | {
	readonly kind: "failed";
	readonly _0: number;
	readonly _1: string;
} | {
	readonly kind: "unreachable";
};
export interface DeviceTokenMinter$Witness<Self> {
	mintToken(self: Self, deviceId: string, deviceSecret: string): Promise<MintReply>;
}
export type DeviceTokenMinter = {
	readonly self: unknown;
	readonly w: DeviceTokenMinter$Witness<unknown>;
};
export type MintOutcome = {
	readonly kind: "ok";
	readonly _0: string;
	readonly _1: string;
	readonly _2: string;
} | {
	readonly kind: "noSecret";
} | {
	readonly kind: "invalidSecret";
} | {
	readonly kind: "noSession";
} | {
	readonly kind: "accountNotOnDevice";
} | {
	readonly kind: "transient";
} | {
	readonly kind: "sessionEnded";
} | {
	readonly kind: "persistFailed";
};
export function classifyMintFailure(status: number, body: string): MintOutcome {
	if (status !== 401) {
		return { kind: "transient" as const };
	}
	if (body.includes("invalid_device_secret")) {
		return { kind: "invalidSecret" as const };
	}
	if (body.includes("no_active_session")) {
		return { kind: "noSession" as const };
	}
	if (body.includes("account_not_on_device")) {
		return { kind: "accountNotOnDevice" as const };
	}
	return { kind: "transient" as const };
}
export function mintedState(persisted: PersistedAuthState, mint: DeviceMint): PersistedAuthState {
	let next = persisted;
	next = {
		...next,
		deviceId: mint.deviceId
	};
	next = {
		...next,
		deviceSecret: mint.nextDeviceSecret
	};
	next = {
		...next,
		accessToken: mint.accessToken
	};
	next = {
		...next,
		expiresAt: mint.expiresAt
	};
	if (mint.activeAccountId != null) {
		const $t0 = mint.accounts.find(($0: SessionAccount) => $0.accountId === mint.activeAccountId);
		if ($t0 != null) {
			next = {
				...next,
				sessionId: $t0.sessionId
			};
			next = {
				...next,
				userId: $t0.accountId
			};
		}
	}
	return next;
}
export const SESSION_TOKEN_LEAD_MS: number = 6e4;
export function plantableWarmToken(persisted: PersistedAuthState | undefined, nowMs: number): string | undefined {
	if (!(persisted != null)) {
		return undefined;
	}
	if (!(persisted.accessToken != null && persisted.expiresAt != null)) {
		return undefined;
	}
	if (persisted.accessToken.length === 0 || persisted.sessionId.length === 0 || persisted.userId.length === 0 || persisted.expiresAt.length === 0) {
		return undefined;
	}
	const $t1 = Date$$parse(persisted.expiresAt);
	if (!($t1 != null)) {
		return undefined;
	}
	if (Date$millisecondsSince1970($t1) <= nowMs + SESSION_TOKEN_LEAD_MS) {
		return undefined;
	}
	return persisted.accessToken;
}
export type BootOutcome = {
	readonly kind: "session";
	readonly _0: string;
	readonly _1: string;
	readonly _2: string;
} | {
	readonly kind: "signedOut";
	readonly _0: string;
};
export class OxySession {
	credentials!: OxyCredentials;
	store!: CredentialStore;
	minter!: DeviceTokenMinter;
	clock!: () => number;
	native!: boolean;
	minting: Task<MintOutcome> | undefined = undefined;
	userId: string | undefined = undefined;
	sessionId: string | undefined = undefined;
	isAuthResolved: boolean = false;
	constructor(...args: any[]) {
		if (args[0] === $jsRaw) return;
		return OxySession$$init.call(this, ...args as Parameters<typeof OxySession$$init>);
	}
	get isAuthenticated(): ReturnType<typeof OxySession$isAuthenticated> {
		return OxySession$isAuthenticated(this);
	}
	connect(...args: $Tail<typeof OxySession$connect>): ReturnType<typeof OxySession$connect> {
		return OxySession$connect(this, ...args);
	}
	authorization(...args: $Tail<typeof OxySession$authorization>): ReturnType<typeof OxySession$authorization> {
		return OxySession$authorization(this, ...args);
	}
	boot(...args: $Tail<typeof OxySession$boot>): ReturnType<typeof OxySession$boot> {
		return OxySession$boot(this, ...args);
	}
	mintFromDeviceSecret(...args: $Tail<typeof OxySession$mintFromDeviceSecret>): ReturnType<typeof OxySession$mintFromDeviceSecret> {
		return OxySession$mintFromDeviceSecret(this, ...args);
	}
	signOut(...args: $Tail<typeof OxySession$signOut>): ReturnType<typeof OxySession$signOut> {
		return OxySession$signOut(this, ...args);
	}
}
export function OxySession$$init(this: unknown, store: CredentialStore, minter: DeviceTokenMinter, claims: (p0: string) => TokenClaims | undefined, clock: () => number, native: boolean): OxySession {
	const self: OxySession = this instanceof OxySession ? this : new OxySession($jsRaw);
	self.store = store;
	self.minter = minter;
	self.clock = clock;
	self.native = native;
	self.credentials = OxyCredentials$$init(claims, clock);
	return self;
}
export function OxySession$isAuthenticated(self: OxySession): boolean {
	return self.userId != null;
}
export async function OxySession$connect(self: OxySession): Promise<void> {
	await OxyCredentials$setAuthRefreshHandler(self.credentials, async (_: string) => {
		const outcome = await OxySession$mintFromDeviceSecret(self);
		if (outcome.kind === "ok") {
			return outcome._0;
		}
		return undefined;
	});
}
export async function OxySession$authorization(self: OxySession): Promise<string | undefined> {
	return await OxyCredentials$authorization(self.credentials);
}
export async function OxySession$boot(self: OxySession, requireServerVerdict: boolean = false): Promise<BootOutcome> {
	let reason = "no_session";
	if (!requireServerVerdict) {
		const withheld = self.native ? await self.store.w.isSignInSuppressed(self.store.self) : false;
		if (!withheld) {
			const persisted = await self.store.w.load(self.store.self);
			const $t2 = plantableWarmToken(persisted, self.clock());
			if ($t2 != null) {
				if (persisted != null) {
					await OxyCredentials$setTokens(self.credentials, $t2);
					return OxySession$resolve(self, {
						kind: "session" as const,
						_0: "warm-token-plant",
						_1: persisted.sessionId,
						_2: persisted.userId
					});
				}
			}
		}
	}
	const outcome = await OxySession$mintFromDeviceSecret(self);
	if (outcome.kind === "ok") {
		return OxySession$resolve(self, {
			kind: "session" as const,
			_0: "device-secret-mint",
			_1: outcome._1,
			_2: outcome._2
		});
	} else if (outcome.kind === "invalidSecret") {
		if (await self.store.w.isSignInSuppressed(self.store.self)) {
			reason = "no_session";
		} else {
			const persisted = await self.store.w.load(self.store.self);
			if (persisted != null) {
				let dropped = persisted;
				dropped = {
					...dropped,
					deviceSecret: undefined
				};
				await self.store.w.save(self.store.self, dropped);
			}
		}
	} else if (outcome.kind === "noSession") {
		reason = "no_session";
	} else {
		reason = "no_session";
	}
	return OxySession$resolve(self, {
		kind: "signedOut" as const,
		_0: reason
	});
}
export function OxySession$resolve(self: OxySession, outcome: BootOutcome): BootOutcome {
	if (outcome.kind === "session") {
		self.sessionId = outcome._1;
		self.userId = outcome._2;
	} else {
		self.sessionId = undefined;
		self.userId = undefined;
	}
	self.isAuthResolved = true;
	return outcome;
}
export async function OxySession$mintFromDeviceSecret(self: OxySession): Promise<MintOutcome> {
	const $t3 = self.minting;
	if ($t3 != null) {
		return await mintSettled($t3);
	}
	const running = Task$$run(async (_: AbortSignal) => await OxySession$mintOnce(self));
	self.minting = running;
	const outcome = await mintSettled(running);
	self.minting = undefined;
	return outcome;
}
export async function OxySession$mintOnce(self: OxySession): Promise<MintOutcome> {
	const epoch = await OxyCredentials$epoch(self.credentials);
	const loaded = await self.store.w.load(self.store.self);
	if (!(loaded != null)) {
		return { kind: "noSecret" as const };
	}
	if (!(loaded.deviceId != null && loaded.deviceSecret != null)) {
		return { kind: "noSecret" as const };
	}
	const reply = await self.minter.w.mintToken(self.minter.self, loaded.deviceId, loaded.deviceSecret);
	if (reply.kind === "unreachable") {
		return { kind: "transient" as const };
	} else if (reply.kind === "failed") {
		if (reply._0 === 429) {
			await OxyCredentials$noteRefreshRateLimited(self.credentials);
			return { kind: "transient" as const };
		}
		const verdict = classifyMintFailure(reply._0, reply._1);
		const $t4 = { kind: "invalidSecret" as const } as MintOutcome;
		let $t6: boolean = verdict === $t4 || (verdict.kind === "ok" && $t4.kind === "ok" ? verdict._0 === $t4._0 && verdict._1 === $t4._1 && verdict._2 === $t4._2 : verdict.kind === "noSecret" && $t4.kind === "noSecret" ? true : verdict.kind === "invalidSecret" && $t4.kind === "invalidSecret" ? true : verdict.kind === "noSession" && $t4.kind === "noSession" ? true : verdict.kind === "accountNotOnDevice" && $t4.kind === "accountNotOnDevice" ? true : verdict.kind === "transient" && $t4.kind === "transient" ? true : verdict.kind === "sessionEnded" && $t4.kind === "sessionEnded" ? true : verdict.kind === "persistFailed" && $t4.kind === "persistFailed" ? true : false);
		if (!$t6) {
			const $t5 = { kind: "noSession" as const } as MintOutcome;
			$t6 = verdict === $t5 || (verdict.kind === "ok" && $t5.kind === "ok" ? verdict._0 === $t5._0 && verdict._1 === $t5._1 && verdict._2 === $t5._2 : verdict.kind === "noSecret" && $t5.kind === "noSecret" ? true : verdict.kind === "invalidSecret" && $t5.kind === "invalidSecret" ? true : verdict.kind === "noSession" && $t5.kind === "noSession" ? true : verdict.kind === "accountNotOnDevice" && $t5.kind === "accountNotOnDevice" ? true : verdict.kind === "transient" && $t5.kind === "transient" ? true : verdict.kind === "sessionEnded" && $t5.kind === "sessionEnded" ? true : verdict.kind === "persistFailed" && $t5.kind === "persistFailed" ? true : false);
		}
		if ($t6) {
			const $t7 = { kind: "noSession" as const } as MintOutcome;
			const judged = verdict === $t7 || (verdict.kind === "ok" && $t7.kind === "ok" ? verdict._0 === $t7._0 && verdict._1 === $t7._1 && verdict._2 === $t7._2 : verdict.kind === "noSecret" && $t7.kind === "noSecret" ? true : verdict.kind === "invalidSecret" && $t7.kind === "invalidSecret" ? true : verdict.kind === "noSession" && $t7.kind === "noSession" ? true : verdict.kind === "accountNotOnDevice" && $t7.kind === "accountNotOnDevice" ? true : verdict.kind === "transient" && $t7.kind === "transient" ? true : verdict.kind === "sessionEnded" && $t7.kind === "sessionEnded" ? true : verdict.kind === "persistFailed" && $t7.kind === "persistFailed" ? true : false) || !(loaded.sessionId.length === 0) && !(loaded.userId.length === 0);
			if (judged) {
				const current = await self.store.w.load(self.store.self);
				if (await OxyCredentials$epoch(self.credentials) !== epoch || !(current == null || loaded == null ? current == null === (loaded == null) : current.sessionId === loaded.sessionId && current.userId === loaded.userId && current.deviceId === loaded.deviceId && current.deviceSecret === loaded.deviceSecret && current.accessToken === loaded.accessToken && current.expiresAt === loaded.expiresAt)) {
					return { kind: "sessionEnded" as const };
				}
				if (!await self.store.w.suppressSignIn(self.store.self, loaded)) {
					return { kind: "sessionEnded" as const };
				}
			}
		}
		return verdict;
	} else {
		const next = mintedState(loaded, reply._0);
		if (await OxyCredentials$epoch(self.credentials) !== epoch) {
			const current = await self.store.w.load(self.store.self);
			if (current != null) {
				if (current.sessionId === loaded.sessionId && current.userId === loaded.userId && current.deviceId === loaded.deviceId && current.deviceSecret === loaded.deviceSecret && current.accessToken === loaded.accessToken && current.expiresAt === loaded.expiresAt) {
					let rotated = current;
					rotated = {
						...rotated,
						deviceSecret: reply._0.nextDeviceSecret
					};
					await self.store.w.saveIfCurrent(self.store.self, rotated, current);
				}
			}
			return { kind: "sessionEnded" as const };
		}
		if (!await self.store.w.saveIfCurrent(self.store.self, next, loaded)) {
			return { kind: "persistFailed" as const };
		}
		if (await OxyCredentials$epoch(self.credentials) !== epoch) {
			return { kind: "sessionEnded" as const };
		}
		await OxyCredentials$setTokens(self.credentials, reply._0.accessToken);
		return {
			kind: "ok" as const,
			_0: reply._0.accessToken,
			_1: next.sessionId,
			_2: next.userId
		};
	}
}
export async function OxySession$signOut(self: OxySession): Promise<void> {
	await OxyCredentials$endSession(self.credentials);
	self.sessionId = undefined;
	self.userId = undefined;
	self.isAuthResolved = true;
}
export async function mintSettled(running: Task<MintOutcome>): Promise<MintOutcome> {
	try {
		return await Task$value(running);
	} catch ($error) {
		const error = $error as Error;
		{
			return { kind: "transient" as const };
		}
	}
}

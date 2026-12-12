// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { Observable } from "../../std/Bloom/language/observable.js";
import type { TokenClaims } from "./TokenClaims.js";
import { type Task, Task$$run, Task$value } from "../../std/Bloom/Concurrency.js";
import { type Codec, type JSONValue, Optional$$decode, Optional$$encode, String$$decode, String$$encode, jsonField, jsonObject, JSONValue$object, JSONValue$string } from "../../std/Bloom/JSON.js";
import { Date$$init$_$strategy, Date$$init$millisecondsSince1970, Date$$init$timeIntervalSince1970, Date$$parse, Date$millisecondsSince1970 } from "../../std/Bloom/Time.js";
import { type OxyCredentials, OxyCredentials$$init, OxyCredentials$accessToken, OxyCredentials$authorization, OxyCredentials$clearTokens, OxyCredentials$endSession, OxyCredentials$epoch, OxyCredentials$noteRefreshRateLimited, OxyCredentials$refreshAccessToken, OxyCredentials$setAuthRefreshHandler, OxyCredentials$setTokens } from "./Credentials.js";
import { type FirstFactor, type SessionGrant, signInFailure, SessionGrant$$init$raw } from "./SignIn.js";
import { type ClaimsDecoder, Claim$known } from "./TokenClaims.js";
const $jsRaw: unique symbol = Symbol("jsRaw");
type $Tail<F> = F extends (self: never, ...rest: infer R) => unknown ? R : never;
function $own<V>(map: Readonly<Record<string, V>> | null | undefined, key: string): V | undefined {
	return map != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}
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
	signedIn(self: Self, state: PersistedAuthState, firstFactor: FirstFactor): Promise<boolean>;
	allowSignIn(self: Self): Promise<boolean>;
}
export type CredentialStore = {
	readonly self: unknown;
	readonly w: CredentialStore$Witness<unknown>;
};
export interface DeviceProof {
	readonly deviceId: string;
	readonly deviceSecret: string;
}
export function DeviceProof$$init$deviceId$deviceSecret(deviceId: string, deviceSecret: string): DeviceProof {
	let self = {} as DeviceProof;
	self = {
		...self,
		deviceId
	};
	self = {
		...self,
		deviceSecret
	};
	return self;
}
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
export const PAINTED_LANE = "painted";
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
export class OxySession extends Observable {
	credentials!: OxyCredentials;
	store!: CredentialStore;
	minter!: DeviceTokenMinter;
	claims!: (p0: string) => TokenClaims | undefined;
	clock!: () => number;
	native!: boolean;
	minting: Task<MintOutcome> | undefined = undefined;
	transitions: number = 0;
	userId: string | undefined = undefined;
	sessionId: string | undefined = undefined;
	isAuthResolved: boolean = false;
	hasAccessToken: boolean = false;
	bearerSubject: string | undefined = undefined;
	constructor(...args: any[]) {
		super();
		if (args[0] === $jsRaw) return;
		return OxySession$$init.call(this, ...args as Parameters<typeof OxySession$$init>);
	}
	get isAuthenticated(): ReturnType<typeof OxySession$isAuthenticated> {
		return OxySession$isAuthenticated(this);
	}
	get canUsePrivateApi(): ReturnType<typeof OxySession$canUsePrivateApi> {
		return OxySession$canUsePrivateApi(this);
	}
	get isPrivateApiPending(): ReturnType<typeof OxySession$isPrivateApiPending> {
		return OxySession$isPrivateApiPending(this);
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
	commit(...args: $Tail<typeof OxySession$commit>): ReturnType<typeof OxySession$commit> {
		return OxySession$commit(this, ...args);
	}
	adoptDeviceAccount(...args: $Tail<typeof OxySession$adoptDeviceAccount>): ReturnType<typeof OxySession$adoptDeviceAccount> {
		return OxySession$adoptDeviceAccount(this, ...args);
	}
	deviceProof(...args: $Tail<typeof OxySession$deviceProof>): ReturnType<typeof OxySession$deviceProof> {
		return OxySession$deviceProof(this, ...args);
	}
	hasStoredSession(...args: $Tail<typeof OxySession$hasStoredSession>): ReturnType<typeof OxySession$hasStoredSession> {
		return OxySession$hasStoredSession(this, ...args);
	}
	paintStored(...args: $Tail<typeof OxySession$paintStored>): ReturnType<typeof OxySession$paintStored> {
		return OxySession$paintStored(this, ...args);
	}
	confirmPainted(...args: $Tail<typeof OxySession$confirmPainted>): ReturnType<typeof OxySession$confirmPainted> {
		return OxySession$confirmPainted(this, ...args);
	}
	get bootEpoch(): ReturnType<typeof OxySession$bootEpoch> {
		return OxySession$bootEpoch(this);
	}
	settleSignedOut(...args: $Tail<typeof OxySession$settleSignedOut>): ReturnType<typeof OxySession$settleSignedOut> {
		return OxySession$settleSignedOut(this, ...args);
	}
	signOut(...args: $Tail<typeof OxySession$signOut>): ReturnType<typeof OxySession$signOut> {
		return OxySession$signOut(this, ...args);
	}
}
export function OxySession$$init(this: unknown, store: CredentialStore, minter: DeviceTokenMinter, claims: (p0: string) => TokenClaims | undefined, clock: () => number, native: boolean): OxySession {
	const self: OxySession = this instanceof OxySession ? this : new OxySession($jsRaw);
	self.store = store;
	self.minter = minter;
	self.claims = claims;
	self.clock = clock;
	self.native = native;
	self.credentials = OxyCredentials$$init(claims, clock);
	return self;
}
export function OxySession$isAuthenticated(self: OxySession): boolean {
	return self.userId != null;
}
export function OxySession$subjectMismatch(self: OxySession): boolean {
	const $t2 = self.userId;
	let $t3: string | undefined;
	if (!($t2 != null && ($t3 = self.bearerSubject) != null)) {
		return false;
	}
	return !($t2.length === 0) && $t2 !== $t3;
}
export function OxySession$canUsePrivateApi(self: OxySession): boolean {
	return self.isAuthResolved && OxySession$isAuthenticated(self) && self.hasAccessToken && !OxySession$subjectMismatch(self);
}
export function OxySession$isPrivateApiPending(self: OxySession): boolean {
	return !self.isAuthResolved || OxySession$isAuthenticated(self) && (!self.hasAccessToken || OxySession$subjectMismatch(self));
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
	if (self.userId != null && await OxyCredentials$accessToken(self.credentials) == null) {
		await OxyCredentials$refreshAccessToken(self.credentials, "preflight");
	}
	const header = await OxyCredentials$authorization(self.credentials);
	await OxySession$readBearer(self);
	return header;
}
export async function OxySession$plant(self: OxySession, token: string): Promise<void> {
	await OxyCredentials$setTokens(self.credentials, token);
	await OxySession$readBearer(self);
}
export async function OxySession$readBearer(self: OxySession): Promise<void> {
	const token = await OxyCredentials$accessToken(self.credentials);
	let subject: string | undefined = undefined;
	if (token != null) {
		const $t4 = self.claims(token);
		if ($t4 != null) {
			subject = Claim$known($t4.userId) ?? Claim$known($t4.id);
		}
	}
	if (self.hasAccessToken !== (token != null)) {
		self.$set("hasAccessToken", token != null);
	}
	if (self.bearerSubject != subject) {
		self.$set("bearerSubject", subject);
	}
}
export async function OxySession$boot(self: OxySession, requireServerVerdict: boolean = false): Promise<BootOutcome> {
	const started = self.transitions;
	let reason = "no_session";
	if (!requireServerVerdict) {
		const withheld = self.native ? await self.store.w.isSignInSuppressed(self.store.self) : false;
		if (!withheld) {
			const persisted = await self.store.w.load(self.store.self);
			const $t5 = plantableWarmToken(persisted, self.clock());
			if ($t5 != null) {
				if (persisted != null) {
					if (self.transitions === started) {
						await OxySession$plant(self, $t5);
					}
					return OxySession$resolve(self, {
						kind: "session" as const,
						_0: "warm-token-plant",
						_1: persisted.sessionId,
						_2: persisted.userId
					}, started);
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
		}, started);
	} else if (outcome.kind === "invalidSecret") {
		if (await self.store.w.isSignInSuppressed(self.store.self) || self.transitions !== started) {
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
	}, started);
}
export function OxySession$resolve(self: OxySession, outcome: BootOutcome, started: number): BootOutcome {
	if (self.transitions !== started) {
		return outcome;
	}
	if (outcome.kind === "session") {
		self.$set("sessionId", outcome._1);
		self.$set("userId", outcome._2);
	} else {
		self.$set("sessionId", undefined);
		self.$set("userId", undefined);
	}
	self.$set("isAuthResolved", true);
	return outcome;
}
export async function OxySession$mintFromDeviceSecret(self: OxySession): Promise<MintOutcome> {
	const $t6 = self.minting;
	if ($t6 != null) {
		return await mintSettled($t6);
	}
	const running = Task$$run(async (_: AbortSignal) => await OxySession$mintOnce(self));
	self.$set("minting", running);
	const outcome = await mintSettled(running);
	self.$set("minting", undefined);
	return outcome;
}
export async function OxySession$mintOnce(self: OxySession): Promise<MintOutcome> {
	const epoch = await OxyCredentials$epoch(self.credentials);
	const started = self.transitions;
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
		const $t7 = { kind: "invalidSecret" as const } as MintOutcome;
		let $t9: boolean = verdict === $t7 || (verdict.kind === "ok" && $t7.kind === "ok" ? verdict._0 === $t7._0 && verdict._1 === $t7._1 && verdict._2 === $t7._2 : verdict.kind === "noSecret" && $t7.kind === "noSecret" ? true : verdict.kind === "invalidSecret" && $t7.kind === "invalidSecret" ? true : verdict.kind === "noSession" && $t7.kind === "noSession" ? true : verdict.kind === "accountNotOnDevice" && $t7.kind === "accountNotOnDevice" ? true : verdict.kind === "transient" && $t7.kind === "transient" ? true : verdict.kind === "sessionEnded" && $t7.kind === "sessionEnded" ? true : verdict.kind === "persistFailed" && $t7.kind === "persistFailed" ? true : false);
		if (!$t9) {
			const $t8 = { kind: "noSession" as const } as MintOutcome;
			$t9 = verdict === $t8 || (verdict.kind === "ok" && $t8.kind === "ok" ? verdict._0 === $t8._0 && verdict._1 === $t8._1 && verdict._2 === $t8._2 : verdict.kind === "noSecret" && $t8.kind === "noSecret" ? true : verdict.kind === "invalidSecret" && $t8.kind === "invalidSecret" ? true : verdict.kind === "noSession" && $t8.kind === "noSession" ? true : verdict.kind === "accountNotOnDevice" && $t8.kind === "accountNotOnDevice" ? true : verdict.kind === "transient" && $t8.kind === "transient" ? true : verdict.kind === "sessionEnded" && $t8.kind === "sessionEnded" ? true : verdict.kind === "persistFailed" && $t8.kind === "persistFailed" ? true : false);
		}
		if ($t9) {
			const $t10 = { kind: "noSession" as const } as MintOutcome;
			const judged = verdict === $t10 || (verdict.kind === "ok" && $t10.kind === "ok" ? verdict._0 === $t10._0 && verdict._1 === $t10._1 && verdict._2 === $t10._2 : verdict.kind === "noSecret" && $t10.kind === "noSecret" ? true : verdict.kind === "invalidSecret" && $t10.kind === "invalidSecret" ? true : verdict.kind === "noSession" && $t10.kind === "noSession" ? true : verdict.kind === "accountNotOnDevice" && $t10.kind === "accountNotOnDevice" ? true : verdict.kind === "transient" && $t10.kind === "transient" ? true : verdict.kind === "sessionEnded" && $t10.kind === "sessionEnded" ? true : verdict.kind === "persistFailed" && $t10.kind === "persistFailed" ? true : false) || !(loaded.sessionId.length === 0) && !(loaded.userId.length === 0);
			if (judged) {
				const current = await self.store.w.load(self.store.self);
				if (await OxyCredentials$epoch(self.credentials) !== epoch || self.transitions !== started || !(current == null || loaded == null ? current == null === (loaded == null) : current.sessionId === loaded.sessionId && current.userId === loaded.userId && current.deviceId === loaded.deviceId && current.deviceSecret === loaded.deviceSecret && current.accessToken === loaded.accessToken && current.expiresAt === loaded.expiresAt)) {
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
		if (await OxyCredentials$epoch(self.credentials) !== epoch || self.transitions !== started) {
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
		if (await OxyCredentials$epoch(self.credentials) !== epoch || self.transitions !== started) {
			return { kind: "sessionEnded" as const };
		}
		await OxySession$plant(self, reply._0.accessToken);
		return {
			kind: "ok" as const,
			_0: reply._0.accessToken,
			_1: next.sessionId,
			_2: next.userId
		};
	}
}
export async function OxySession$commit(self: OxySession, grant: SessionGrant, firstFactor: FirstFactor): Promise<void> {
	const raw = JSONValue$object(grant.raw) ?? {};
	const $t11 = $own(raw, "sessionId");
	const session = ($t11 == null ? undefined : JSONValue$string($t11)) ?? "";
	const $t12 = $own(raw, "accessToken");
	const token = ($t12 == null ? undefined : JSONValue$string($t12)) ?? "";
	const $t14 = $own(raw, "user");
	const $t13 = $own($t14 == null ? undefined : JSONValue$object($t14), "id");
	const user = ($t13 == null ? undefined : JSONValue$string($t13)) ?? "";
	if (session.length === 0 || token.length === 0 || user.length === 0) {
		throw signInFailure("invalid_session_grant", 0);
	}
	self.$set("transitions", self.transitions + 1);
	await OxySession$plant(self, token);
	const $t15 = $own(raw, "deviceId");
	const deviceId = ($t15 == null ? undefined : JSONValue$string($t15)) ?? "";
	const $t16 = $own(raw, "deviceSecret");
	const deviceSecret = ($t16 == null ? undefined : JSONValue$string($t16)) ?? "";
	if (!(deviceId.length === 0) && !(deviceSecret.length === 0)) {
		const $t17 = $own(raw, "expiresAt");
		const expiresAt = ($t17 == null ? undefined : JSONValue$string($t17)) ?? "";
		const next = {
			sessionId: session,
			userId: user,
			deviceId,
			deviceSecret,
			accessToken: token,
			expiresAt: expiresAt.length === 0 ? undefined : expiresAt
		};
		await self.store.w.signedIn(self.store.self, next, firstFactor);
	}
	self.$set("sessionId", session);
	self.$set("userId", user);
	self.$set("isAuthResolved", true);
	await self.store.w.allowSignIn(self.store.self);
}
export async function OxySession$adoptDeviceAccount(self: OxySession, accountId: string, sessionId: string | undefined, accessToken: string | undefined, expiresAt: string | undefined): Promise<void> {
	self.$set("transitions", self.transitions + 1);
	if (accessToken != null) {
		await OxySession$plant(self, accessToken);
	} else {
		if (self.bearerSubject != null && self.bearerSubject! !== accountId) {
			await OxyCredentials$clearTokens(self.credentials);
			await OxySession$readBearer(self);
		}
	}
	const $t18 = await self.store.w.load(self.store.self);
	if ($t18 != null) {
		let next = $t18;
		next = {
			...next,
			userId: accountId
		};
		next = {
			...next,
			sessionId: sessionId ?? ""
		};
		next = {
			...next,
			accessToken
		};
		next = {
			...next,
			expiresAt: accessToken == null ? undefined : expiresAt
		};
		await self.store.w.saveIfCurrent(self.store.self, next, $t18);
	}
	self.$set("sessionId", sessionId);
	self.$set("userId", accountId);
	self.$set("isAuthResolved", true);
}
export async function OxySession$deviceProof(self: OxySession): Promise<DeviceProof | undefined> {
	if (self.native) {
		return undefined;
	}
	const $t19 = await self.store.w.load(self.store.self);
	if (!($t19 != null)) {
		return undefined;
	}
	if (!($t19.deviceId != null && $t19.deviceSecret != null)) {
		return undefined;
	}
	if ($t19.deviceId.length === 0 || $t19.deviceSecret.length === 0) {
		return undefined;
	}
	return DeviceProof$$init$deviceId$deviceSecret($t19.deviceId, $t19.deviceSecret);
}
export async function OxySession$hasStoredSession(self: OxySession): Promise<boolean> {
	const $t20 = await self.store.w.load(self.store.self);
	if (!($t20 != null)) {
		return false;
	}
	return !($t20.sessionId.length === 0) && !($t20.userId.length === 0) || !(($t20.deviceSecret ?? "").length === 0);
}
export async function OxySession$paintStored(self: OxySession): Promise<BootOutcome | undefined> {
	if (await self.store.w.isSignInSuppressed(self.store.self)) {
		return undefined;
	}
	const $t21 = await self.store.w.load(self.store.self);
	if (!($t21 != null)) {
		return undefined;
	}
	if ($t21.sessionId.length === 0 || $t21.userId.length === 0 || ($t21.deviceId ?? "").length === 0 || ($t21.deviceSecret ?? "").length === 0) {
		return undefined;
	}
	self.$set("transitions", self.transitions + 1);
	const $t22 = plantableWarmToken($t21, self.clock());
	if ($t22 != null) {
		await OxySession$plant(self, $t22);
	}
	self.$set("sessionId", $t21.sessionId);
	self.$set("userId", $t21.userId);
	self.$set("isAuthResolved", true);
	return {
		kind: "session" as const,
		_0: PAINTED_LANE,
		_1: $t21.sessionId,
		_2: $t21.userId
	};
}
export async function OxySession$confirmPainted(self: OxySession): Promise<boolean> {
	const started = self.transitions;
	const outcome = await OxySession$mintFromDeviceSecret(self);
	if (outcome.kind === "ok") {
		OxySession$resolve(self, {
			kind: "session" as const,
			_0: "device-secret-mint",
			_1: outcome._1,
			_2: outcome._2
		}, started);
		return true;
	} else if (outcome.kind === "transient" || outcome.kind === "persistFailed") {
		return false;
	} else if (outcome.kind === "sessionEnded") {
		return true;
	} else {
		if (self.transitions === started) {
			await OxyCredentials$endSession(self.credentials);
			await OxySession$readBearer(self);
			OxySession$resolve(self, {
				kind: "signedOut" as const,
				_0: "no_session"
			}, started);
		}
		return true;
	}
}
export function OxySession$bootEpoch(self: OxySession): number {
	return self.transitions;
}
export async function OxySession$settleSignedOut(self: OxySession, reason: string, since: number): Promise<BootOutcome> {
	if (self.transitions === since) {
		await OxyCredentials$endSession(self.credentials);
		await OxySession$readBearer(self);
	}
	return OxySession$resolve(self, {
		kind: "signedOut" as const,
		_0: reason
	}, since);
}
export async function OxySession$signOut(self: OxySession): Promise<void> {
	self.$set("transitions", self.transitions + 1);
	await OxyCredentials$endSession(self.credentials);
	await OxySession$readBearer(self);
	self.$set("sessionId", undefined);
	self.$set("userId", undefined);
	self.$set("isAuthResolved", true);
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

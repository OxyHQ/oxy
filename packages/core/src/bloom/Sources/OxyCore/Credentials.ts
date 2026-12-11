// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import type { TokenClaims } from "./TokenClaims.js";
import { type Task, actorIsolated, actorIsolatedAsync, Task$$run, Task$value } from "../../std/Bloom/Concurrency.js";
import { type ClaimsDecoder } from "./TokenClaims.js";
import { type TokenLane, emptyTokenLane, preflight, TokenLane$beginRefresh, TokenLane$clear, TokenLane$completeRefresh, TokenLane$endSession, TokenLane$failRefresh, TokenLane$install, TokenLane$isAwaitingCurrentTokenExpiry, TokenLane$mayRefresh, TokenLane$noteRateLimited } from "./TokenLane.js";
export type AuthRefreshReason = string;
export type AuthRefreshHandler = (p0: string) => Promise<string | undefined>;
export class OxyCredentials {
	lane: TokenLane = emptyTokenLane();
	pending: Task<string | undefined> | undefined = undefined;
	handler: ((p0: string) => Promise<string | undefined>) | undefined = undefined;
	handlerCalls: number = 0;
	claims!: (p0: string) => TokenClaims | undefined;
	clock!: () => number;
}
export function OxyCredentials$$init(claims: (p0: string) => TokenClaims | undefined, clock: () => number): OxyCredentials {
	const self: OxyCredentials = new OxyCredentials();
	self.claims = claims;
	self.clock = clock;
	return self;
}
function OxyCredentials$setAuthRefreshHandler$isolated(self: OxyCredentials, handler: ((p0: string) => Promise<string | undefined>) | undefined): void {
	self.handler = handler;
}
function OxyCredentials$setTokens$isolated(self: OxyCredentials, token: string): void {
	const $t0 = TokenLane$install(self.lane, token, self.claims);
	self.lane = $t0;
}
function OxyCredentials$clearTokens$isolated(self: OxyCredentials): void {
	const $t1 = TokenLane$clear(self.lane);
	self.lane = $t1;
}
function OxyCredentials$endSession$isolated(self: OxyCredentials): void {
	const $t2 = TokenLane$endSession(self.lane);
	self.lane = $t2;
}
function OxyCredentials$noteRefreshRateLimited$isolated(self: OxyCredentials): void {
	const $t3 = TokenLane$noteRateLimited(self.lane);
	self.lane = $t3;
}
function OxyCredentials$accessToken$isolated(self: OxyCredentials): string | undefined {
	return self.lane.accessToken;
}
function OxyCredentials$epoch$isolated(self: OxyCredentials): number {
	return self.lane.epoch;
}
function OxyCredentials$refreshesStarted$isolated(self: OxyCredentials): number {
	return self.handlerCalls;
}
function OxyCredentials$isAwaitingCurrentTokenExpiry$isolated(self: OxyCredentials): boolean {
	return TokenLane$isAwaitingCurrentTokenExpiry(self.lane, self.clock(), self.claims);
}
async function OxyCredentials$authorization$isolated(self: OxyCredentials): Promise<string | undefined> {
	const $t4 = preflight(self.lane.accessToken, self.lane.noFresherThan, self.clock(), self.claims);
	if ($t4.kind === "anonymous" || $t4.kind === "unusable") {
		return undefined;
	} else if ($t4.kind === "send") {
		return `Bearer ${$t4._0}`;
	} else {
		const refreshed = await OxyCredentials$refreshAccessToken$isolated(self, "preflight");
		if (refreshed != null) {
			return `Bearer ${refreshed}`;
		}
		if ($t4._0 != null) {
			return `Bearer ${$t4._0}`;
		}
		return undefined;
	}
}
async function OxyCredentials$refreshAccessToken$isolated(self: OxyCredentials, reason: string): Promise<string | undefined> {
	const $t5 = self.handler;
	if (!($t5 != null)) {
		return undefined;
	}
	if (!TokenLane$mayRefresh(self.lane, self.clock(), self.claims)) {
		return undefined;
	}
	const $t6 = self.pending;
	if ($t6 != null) {
		return await settled($t6);
	}
	const $t7 = TokenLane$beginRefresh(self.lane);
	self.lane = $t7;
	const epochAtStart = self.lane.epoch;
	const tokenAtStart = self.lane.accessToken;
	self.handlerCalls = self.handlerCalls + 1;
	const running = Task$$run(async (_: AbortSignal) => await OxyCredentials$settle$isolated(self, $t5, reason, epochAtStart, tokenAtStart));
	self.pending = running;
	return await settled(running);
}
async function OxyCredentials$settle$isolated(self: OxyCredentials, refresh: (p0: string) => Promise<string | undefined>, reason: string, epochAtStart: number, tokenAtStart: string | undefined): Promise<string | undefined> {
	try {
		let result: string | undefined = undefined;
		try {
			const answer = await refresh(reason);
			const $t8 = TokenLane$completeRefresh(self.lane, answer, epochAtStart, tokenAtStart, self.clock(), self.claims);
			self.lane = $t8[1];
			const outcome = $t8[0];
			if (outcome.kind === "refreshed") {
				result = outcome._0;
			} else if (outcome.kind === "acknowledged") {
				result = outcome._0;
			} else if (outcome.kind === "superseded") {
				result = outcome._0;
			} else {
				result = undefined;
			}
		} catch ($error) {
			const error = $error as Error;
			{
				const $t9 = TokenLane$failRefresh(self.lane, self.clock());
				self.lane = $t9;
			}
		}
		return result;
	} finally {
		self.pending = undefined;
	}
}
export async function OxyCredentials$setAuthRefreshHandler(self: OxyCredentials, handler: ((p0: string) => Promise<string | undefined>) | undefined): Promise<void> {
	await actorIsolated(self, () => OxyCredentials$setAuthRefreshHandler$isolated(self, handler));
}
export async function OxyCredentials$setTokens(self: OxyCredentials, token: string): Promise<void> {
	await actorIsolated(self, () => OxyCredentials$setTokens$isolated(self, token));
}
export async function OxyCredentials$clearTokens(self: OxyCredentials): Promise<void> {
	await actorIsolated(self, () => OxyCredentials$clearTokens$isolated(self));
}
export async function OxyCredentials$endSession(self: OxyCredentials): Promise<void> {
	await actorIsolated(self, () => OxyCredentials$endSession$isolated(self));
}
export async function OxyCredentials$noteRefreshRateLimited(self: OxyCredentials): Promise<void> {
	await actorIsolated(self, () => OxyCredentials$noteRefreshRateLimited$isolated(self));
}
export async function OxyCredentials$accessToken(self: OxyCredentials): Promise<string | undefined> {
	return await actorIsolated(self, () => OxyCredentials$accessToken$isolated(self));
}
export async function OxyCredentials$epoch(self: OxyCredentials): Promise<number> {
	return await actorIsolated(self, () => OxyCredentials$epoch$isolated(self));
}
export async function OxyCredentials$refreshesStarted(self: OxyCredentials): Promise<number> {
	return await actorIsolated(self, () => OxyCredentials$refreshesStarted$isolated(self));
}
export async function OxyCredentials$isAwaitingCurrentTokenExpiry(self: OxyCredentials): Promise<boolean> {
	return await actorIsolated(self, () => OxyCredentials$isAwaitingCurrentTokenExpiry$isolated(self));
}
export async function OxyCredentials$authorization(self: OxyCredentials): Promise<string | undefined> {
	return await actorIsolatedAsync(self, async () => await OxyCredentials$authorization$isolated(self));
}
export async function OxyCredentials$refreshAccessToken(self: OxyCredentials, reason: string): Promise<string | undefined> {
	return await actorIsolatedAsync(self, async () => await OxyCredentials$refreshAccessToken$isolated(self, reason));
}
export async function OxyCredentials$settle(self: OxyCredentials, refresh: (p0: string) => Promise<string | undefined>, reason: string, epochAtStart: number, tokenAtStart: string | undefined): Promise<string | undefined> {
	return await actorIsolatedAsync(self, async () => await OxyCredentials$settle$isolated(self, refresh, reason, epochAtStart, tokenAtStart));
}
export async function settled(running: Task<string | undefined>): Promise<string | undefined> {
	try {
		return await Task$value(running);
	} catch ($error) {
		const error = $error as Error;
		{
			return undefined;
		}
	}
}

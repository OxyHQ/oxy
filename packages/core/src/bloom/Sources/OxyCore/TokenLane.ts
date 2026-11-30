// Generated from bloom/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import type { TokenClaims } from "./TokenClaims.js";
import { type SessionBinding, unknownBinding, type ClaimsDecoder, bindingOf, sameTokenSession, conflicts, isTokenExpired, isInsideRefreshLeadWindow, epochSeconds, TOKEN_REFRESH_LEAD_SECONDS, TokenClaims$expSeconds } from "./TokenClaims.js";
export const TOKEN_REFRESH_COOLDOWN_MS: number = 15e3;
export const EXPIRED_TOKEN_REFRESH_COOLDOWN_MS: number = 1e3;
export const RATE_LIMITED_REFRESH_COOLDOWN_MS: number = 6e4;
export interface TokenLane {
	readonly accessToken: string | undefined;
	readonly epoch: number;
	readonly sessionEnded: boolean;
	readonly binding: SessionBinding;
	readonly lastFailureAt: number;
	readonly rateLimited: boolean;
	readonly noFresherThan: string | undefined;
}
export type Preflight = {
	readonly kind: "anonymous";
} | {
	readonly kind: "unusable";
} | {
	readonly kind: "send";
	readonly _0: string;
} | {
	readonly kind: "refresh";
	readonly _0: string | undefined;
};
export type RefreshOutcome = {
	readonly kind: "refreshed";
	readonly _0: string;
	readonly _1: boolean;
} | {
	readonly kind: "acknowledged";
	readonly _0: string;
} | {
	readonly kind: "discarded";
} | {
	readonly kind: "superseded";
	readonly _0: string | undefined;
} | {
	readonly kind: "failed";
};
export function emptyTokenLane(): TokenLane {
	return {
		accessToken: undefined,
		epoch: 0,
		sessionEnded: false,
		binding: unknownBinding(),
		lastFailureAt: 0,
		rateLimited: false,
		noFresherThan: undefined
	};
}
export function newerOr(next: string | undefined, held: string | undefined): string | undefined {
	if (next != null) {
		return next;
	}
	return held;
}
export function nonEmpty(value: string | undefined): string | undefined {
	if (value != null) {
		return value.length === 0 ? undefined : value;
	}
	return undefined;
}
export function TokenLane$hasToken(self: TokenLane): boolean {
	return nonEmpty(self.accessToken) != null;
}
export function TokenLane$install(self: TokenLane, token: string, claims: (p0: string) => TokenClaims | undefined): TokenLane {
	const next = bindingOf(claims(token));
	let changed = false;
	const $t0 = self.accessToken;
	if ($t0 != null) {
		changed = !sameTokenSession($t0, token, claims) || conflicts(self.binding.device, next.device) || conflicts(self.binding.actor, next.actor) || conflicts(self.binding.context, next.context) || conflicts(self.binding.deviceSession, next.deviceSession);
	}
	if (changed) {
		self = {
			...self,
			epoch: self.epoch + 1
		};
	}
	if (!TokenLane$hasToken(self) || changed) {
		self = {
			...self,
			binding: next
		};
	} else {
		self = {
			...self,
			binding: {
				device: newerOr(next.device, self.binding.device),
				actor: newerOr(next.actor, self.binding.actor),
				context: newerOr(next.context, self.binding.context),
				deviceSession: newerOr(next.deviceSession, self.binding.deviceSession)
			}
		};
	}
	self = {
		...self,
		sessionEnded: false
	};
	self = {
		...self,
		accessToken: token
	};
	return self;
}
export function TokenLane$clear(self: TokenLane): TokenLane {
	if (TokenLane$hasToken(self)) {
		self = {
			...self,
			epoch: self.epoch + 1
		};
	}
	self = {
		...self,
		accessToken: undefined
	};
	self = {
		...self,
		binding: unknownBinding()
	};
	return self;
}
export function TokenLane$endSession(self: TokenLane): TokenLane {
	if (!TokenLane$hasToken(self)) {
		self = {
			...self,
			epoch: self.epoch + 1
		};
	}
	self = {
		...self,
		sessionEnded: true
	};
	const $t1 = TokenLane$clear(self);
	self = $t1;
	return self;
}
export function TokenLane$isAccessTokenExpired(self: TokenLane, nowMs: number, claims: (p0: string) => TokenClaims | undefined): boolean {
	const $t2 = nonEmpty(self.accessToken);
	if (!($t2 != null)) {
		return false;
	}
	return isTokenExpired(claims($t2), nowMs);
}
export function TokenLane$refreshCooldownMs(self: TokenLane, nowMs: number, claims: (p0: string) => TokenClaims | undefined): number {
	if (self.rateLimited) {
		return RATE_LIMITED_REFRESH_COOLDOWN_MS;
	}
	return TokenLane$isAccessTokenExpired(self, nowMs, claims) ? EXPIRED_TOKEN_REFRESH_COOLDOWN_MS : TOKEN_REFRESH_COOLDOWN_MS;
}
export function TokenLane$mayRefresh(self: TokenLane, nowMs: number, claims: (p0: string) => TokenClaims | undefined): boolean {
	return nowMs - self.lastFailureAt >= TokenLane$refreshCooldownMs(self, nowMs, claims);
}
export function TokenLane$beginRefresh(self: TokenLane): TokenLane {
	self = {
		...self,
		rateLimited: false
	};
	return self;
}
export function TokenLane$noteRateLimited(self: TokenLane): TokenLane {
	self = {
		...self,
		rateLimited: true
	};
	return self;
}
export function TokenLane$failRefresh(self: TokenLane, nowMs: number): TokenLane {
	self = {
		...self,
		lastFailureAt: nowMs
	};
	return self;
}
export function TokenLane$completeRefresh(self: TokenLane, newToken: string | undefined, epochAtStart: number, tokenAtStart: string | undefined, nowMs: number, claims: (p0: string) => TokenClaims | undefined): [RefreshOutcome, TokenLane] {
	if (epochAtStart !== self.epoch) {
		const $t3 = nonEmpty(newToken);
		if ($t3 != null) {
			if (!self.sessionEnded && self.accessToken === $t3) {
				return [{
					kind: "acknowledged" as const,
					_0: $t3
				}, self];
			}
		}
		return [{ kind: "discarded" as const }, self];
	}
	const installed = self.accessToken;
	if (installed != tokenAtStart && installed != newToken) {
		const $t4 = nonEmpty(installed);
		if ($t4 != null) {
			return [{
				kind: "superseded" as const,
				_0: sameTokenSession(tokenAtStart, $t4, claims) ? $t4 : undefined
			}, self];
		}
		return [{
			kind: "superseded" as const,
			_0: undefined
		}, self];
	}
	const $t5 = nonEmpty(newToken);
	if (!($t5 != null)) {
		self = {
			...self,
			lastFailureAt: nowMs
		};
		return [{ kind: "failed" as const }, self];
	}
	self = {
		...self,
		sessionEnded: false
	};
	let wrote = false;
	if (self.accessToken !== $t5) {
		const $t6 = TokenLane$install(self, $t5, claims);
		self = $t6;
		wrote = true;
	}
	self = {
		...self,
		noFresherThan: isInsideRefreshLeadWindow(claims($t5), nowMs) ? $t5 : undefined
	};
	self = {
		...self,
		lastFailureAt: 0
	};
	self = {
		...self,
		rateLimited: false
	};
	return [{
		kind: "refreshed" as const,
		_0: $t5,
		_1: wrote
	}, self];
}
export function TokenLane$isAwaitingCurrentTokenExpiry(self: TokenLane, nowMs: number, claims: (p0: string) => TokenClaims | undefined): boolean {
	if (!(self.accessToken != null)) {
		return false;
	}
	if (!(self.noFresherThan != null)) {
		return false;
	}
	return self.accessToken === self.noFresherThan && isInsideRefreshLeadWindow(claims(self.accessToken), nowMs);
}
export function preflight(token: string | undefined, noFresherThan: string | undefined, nowMs: number, claims: (p0: string) => TokenClaims | undefined): Preflight {
	const $t7 = nonEmpty(token);
	if (!($t7 != null)) {
		return { kind: "anonymous" as const };
	}
	const $t8 = claims($t7);
	if (!($t8 != null)) {
		return { kind: "unusable" as const };
	}
	const seconds = TokenClaims$expSeconds($t8);
	if (!(seconds != null)) {
		return {
			kind: "send" as const,
			_0: $t7
		};
	}
	const now = epochSeconds(nowMs);
	if (seconds === 0 || seconds - now >= TOKEN_REFRESH_LEAD_SECONDS) {
		return {
			kind: "send" as const,
			_0: $t7
		};
	}
	if (seconds > now && noFresherThan === $t7) {
		return {
			kind: "send" as const,
			_0: $t7
		};
	}
	return {
		kind: "refresh" as const,
		_0: seconds > now ? $t7 : undefined
	};
}

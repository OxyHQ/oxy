// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
export type Claim = {
	readonly kind: "absent";
} | {
	readonly kind: "text";
	readonly _0: string;
} | {
	readonly kind: "number";
	readonly _0: number;
} | {
	readonly kind: "flag";
	readonly _0: boolean;
} | {
	readonly kind: "empty";
} | {
	readonly kind: "composite";
};
export function Claim$same(self: Claim, other: Claim): boolean {
	if (self.kind === "absent") {
		const $t0 = { kind: "absent" as const } as Claim;
		return other === $t0 || (other.kind === "absent" && $t0.kind === "absent" ? true : other.kind === "text" && $t0.kind === "text" ? other._0 === $t0._0 : other.kind === "number" && $t0.kind === "number" ? other._0 === $t0._0 : other.kind === "flag" && $t0.kind === "flag" ? other._0 === $t0._0 : other.kind === "empty" && $t0.kind === "empty" ? true : other.kind === "composite" && $t0.kind === "composite" ? true : false);
	} else if (self.kind === "empty") {
		const $t1 = { kind: "empty" as const } as Claim;
		return other === $t1 || (other.kind === "absent" && $t1.kind === "absent" ? true : other.kind === "text" && $t1.kind === "text" ? other._0 === $t1._0 : other.kind === "number" && $t1.kind === "number" ? other._0 === $t1._0 : other.kind === "flag" && $t1.kind === "flag" ? other._0 === $t1._0 : other.kind === "empty" && $t1.kind === "empty" ? true : other.kind === "composite" && $t1.kind === "composite" ? true : false);
	} else if (self.kind === "text") {
		if (other.kind === "text") {
			return self._0 === other._0;
		}
		return false;
	} else if (self.kind === "number") {
		if (other.kind === "number") {
			return self._0 === other._0;
		}
		return false;
	} else if (self.kind === "flag") {
		if (other.kind === "flag") {
			return self._0 === other._0;
		}
		return false;
	} else {
		return false;
	}
}
export function Claim$truthy(self: Claim): boolean {
	if (self.kind === "absent" || self.kind === "empty") {
		return false;
	} else if (self.kind === "text") {
		return !(self._0.length === 0);
	} else if (self.kind === "number") {
		return self._0 !== 0 && self._0 === self._0;
	} else if (self.kind === "flag") {
		return self._0;
	} else {
		return true;
	}
}
export function Claim$known(self: Claim): string | undefined {
	if (self.kind === "text") {
		return self._0.length === 0 ? undefined : self._0;
	}
	return undefined;
}
export function Claim$isText(self: Claim): boolean {
	if (self.kind === "text") {
		return true;
	}
	return false;
}
export interface TokenClaims {
	readonly exp: Claim;
	readonly type: Claim;
	readonly userId: Claim;
	readonly id: Claim;
	readonly sub: Claim;
	readonly sessionId: Claim;
	readonly operatorId: Claim;
	readonly clientId: Claim;
	readonly appId: Claim;
	readonly authMethodId: Claim;
	readonly deviceId: Claim;
	readonly actorSub: Claim;
	readonly deviceContextId: Claim;
	readonly deviceSessionId: Claim;
	readonly credentialId: Claim;
	readonly ownerAccountId: Claim;
	readonly environment: Claim;
	readonly aud: Claim;
	readonly iss: Claim;
	readonly authority: Claim;
	readonly scopesJSON: string | undefined;
}
export type ClaimsDecoder = (p0: string) => TokenClaims | undefined;
export const TOKEN_REFRESH_LEAD_SECONDS: number = 60;
export function TokenClaims$isService(self: TokenClaims): boolean {
	return Claim$same(self.type, {
		kind: "text" as const,
		_0: "service"
	});
}
export function TokenClaims$expSeconds(self: TokenClaims): number | undefined {
	if (self.exp.kind === "number") {
		return self.exp._0;
	}
	return undefined;
}
export interface SessionBinding {
	readonly device: string | undefined;
	readonly actor: string | undefined;
	readonly context: string | undefined;
	readonly deviceSession: string | undefined;
}
export function unknownBinding(): SessionBinding {
	return {
		device: undefined,
		actor: undefined,
		context: undefined,
		deviceSession: undefined
	};
}
export function bindingOf(claims: TokenClaims | undefined): SessionBinding {
	if (!(claims != null)) {
		return unknownBinding();
	}
	if (TokenClaims$isService(claims)) {
		return unknownBinding();
	}
	return {
		device: Claim$known(claims.deviceId),
		actor: Claim$known(claims.actorSub),
		context: Claim$known(claims.deviceContextId),
		deviceSession: Claim$known(claims.deviceSessionId)
	};
}
export function conflicts(a: string | undefined, b: string | undefined): boolean {
	if (a != null && b != null) {
		return a !== b;
	}
	return false;
}
export function sameServiceClaim(a: Claim, b: Claim): boolean {
	const known = Claim$known(a);
	if (known != null) {
		return Claim$same(b, {
			kind: "text" as const,
			_0: known
		});
	}
	return false;
}
export function sameSessionClaim(a: Claim, b: Claim): boolean {
	const $t2 = { kind: "absent" as const } as Claim;
	return (a === $t2 || (a.kind === "absent" && $t2.kind === "absent" ? true : a.kind === "text" && $t2.kind === "text" ? a._0 === $t2._0 : a.kind === "number" && $t2.kind === "number" ? a._0 === $t2._0 : a.kind === "flag" && $t2.kind === "flag" ? a._0 === $t2._0 : a.kind === "empty" && $t2.kind === "empty" ? true : a.kind === "composite" && $t2.kind === "composite" ? true : false) || Claim$isText(a)) && Claim$same(a, b);
}
export function sameTokenSession(left: string | undefined, right: string | undefined, claims: (p0: string) => TokenClaims | undefined): boolean {
	if (left == right) {
		return true;
	}
	if (!(left != null && right != null)) {
		return false;
	}
	if (left.length === 0 || right.length === 0) {
		return false;
	}
	const $t3 = claims(left);
	let $t4: TokenClaims | undefined;
	if (!($t3 != null && ($t4 = claims(right)) != null)) {
		return false;
	}
	if (TokenClaims$isService($t3) || TokenClaims$isService($t4)) {
		if (!(TokenClaims$isService($t3) && TokenClaims$isService($t4))) {
			return false;
		}
		return sameServiceClaim($t3.appId, $t4.appId) && sameServiceClaim($t3.credentialId, $t4.credentialId) && sameServiceClaim($t3.ownerAccountId, $t4.ownerAccountId) && sameServiceClaim($t3.environment, $t4.environment) && sameServiceClaim($t3.aud, $t4.aud) && sameServiceClaim($t3.iss, $t4.iss) && Claim$same($t3.authority, $t4.authority) && $t3.scopesJSON == $t4.scopesJSON;
	}
	if (!(Claim$truthy($t3.userId) || Claim$truthy($t3.id) || Claim$truthy($t3.sub)) || !(Claim$truthy($t4.userId) || Claim$truthy($t4.id) || Claim$truthy($t4.sub))) {
		return false;
	}
	const lb = bindingOf($t3);
	const rb = bindingOf($t4);
	if (conflicts(lb.actor, rb.actor) || conflicts(lb.context, rb.context) || conflicts(lb.deviceSession, rb.deviceSession)) {
		return false;
	}
	if (conflicts(Claim$known($t3.deviceId), Claim$known($t4.deviceId))) {
		return false;
	}
	return sameSessionClaim($t3.userId, $t4.userId) && sameSessionClaim($t3.id, $t4.id) && sameSessionClaim($t3.sub, $t4.sub) && sameSessionClaim($t3.sessionId, $t4.sessionId) && sameSessionClaim($t3.operatorId, $t4.operatorId) && sameSessionClaim($t3.clientId, $t4.clientId) && sameSessionClaim($t3.appId, $t4.appId) && sameSessionClaim($t3.authMethodId, $t4.authMethodId);
}
export function epochSeconds(nowMs: number): number {
	return Math.trunc(nowMs / 1e3);
}
export function isInsideRefreshLeadWindow(claims: TokenClaims | undefined, nowMs: number): boolean {
	const seconds = claims == null ? undefined : TokenClaims$expSeconds(claims);
	if (!(seconds != null)) {
		return false;
	}
	const now = epochSeconds(nowMs);
	return seconds > now && seconds - now <= TOKEN_REFRESH_LEAD_SECONDS;
}
export function isTokenExpired(claims: TokenClaims | undefined, nowMs: number): boolean {
	const seconds = claims == null ? undefined : TokenClaims$expSeconds(claims);
	if (!(seconds != null)) {
		return false;
	}
	return seconds <= epochSeconds(nowMs);
}

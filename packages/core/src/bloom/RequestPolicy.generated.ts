// Generated from bloom/Sources/OxyCore/RequestPolicy.bloom by scripts/bloom.mjs; do not edit.

export const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set<string>(["GET", "PUT", "DELETE"]);

export const SAFE_METHODS: ReadonlySet<string> = new Set<string>(["GET"]);

export const GENERATION_METHODS: ReadonlySet<string> = new Set<string>(["POST", "PUT", "PATCH", "DELETE"]);

export const REQUESTER_PROOF_HEADERS: ReadonlySet<string> = new Set<string>(["x-oxy-requester-token", "x-oxy-task-id", "x-oxy-capability-ticket", "x-oxy-mcp-media-token", "x-oxy-requester-context", "x-oxy-presented-requester-context", "x-oxy-presented-service-token"]);

export function isRequesterProofHeader(name: string): boolean {
return REQUESTER_PROOF_HEADERS.has(name.toLowerCase());
}

export interface RequestAsk {
  readonly method: string;
  readonly headerNames: readonly string[];
  readonly skipAuth: boolean;
  readonly cache: boolean | undefined;
  readonly deduplicate: boolean | undefined;
  readonly retry: boolean | undefined;
  readonly pinsGeneration: boolean;
}

export interface RequestPlan {
  readonly sessionAuth: boolean;
  readonly carriesRequesterProof: boolean;
  readonly cache: boolean;
  readonly deduplicate: boolean;
  readonly retry: boolean;
}

export type RequestRefusal = "generationNeedsImplicitWrite";

export type RequestDecision = { readonly kind: "send"; readonly _0: RequestPlan } | { readonly kind: "refuse"; readonly _0: RequestRefusal };

export function plan(ask: RequestAsk, cacheDisabled: boolean, retryEnabled: boolean): RequestDecision {
const explicitAuthorization = ask.headerNames.some(($0: string) => $0.toLowerCase() === "authorization");
if (ask.pinsGeneration) {
if (((!GENERATION_METHODS.has(ask.method)) || ask.skipAuth) || explicitAuthorization) {
return { kind: "refuse" as const, _0: "generationNeedsImplicitWrite" };
}
}
const carriesRequesterProof = ask.headerNames.some(($0: string) => isRequesterProofHeader($0));
const perCallAuthority = carriesRequesterProof || ask.headerNames.some((name: string) => {
const lower = name.toLowerCase();
return (lower === "authorization") || (lower === "x-oxy-user-id");
});
const pinned = ask.pinsGeneration;
const cacheByDefault = ask.method === "GET";
const retryByDefault = retryEnabled && IDEMPOTENT_METHODS.has(ask.method);
const cacheAsked = (pinned || perCallAuthority) ? false : (ask.cache ?? cacheByDefault);
const deduplicateAsked = (pinned || perCallAuthority) ? false : (ask.deduplicate ?? SAFE_METHODS.has(ask.method));
const retry = pinned ? false : (ask.retry ?? retryByDefault);
return { kind: "send" as const, _0: { sessionAuth: (!ask.skipAuth) && (!explicitAuthorization), carriesRequesterProof: carriesRequesterProof, cache: cacheAsked && (!cacheDisabled), deduplicate: deduplicateAsked, retry: retry } };
}

export interface Unauthorized {
  readonly hadSessionToken: boolean;
  readonly sessionAuth: boolean;
  readonly pinsGeneration: boolean;
  readonly isAuthRetry: boolean;
  readonly sentBearer: boolean;
}

export function mayRetryWithNextAnonymousBearer(u: Unauthorized): boolean {
return ((((!u.hadSessionToken) && u.sessionAuth) && (!u.pinsGeneration)) && (!u.isAuthRetry)) && u.sentBearer;
}

export function mayRefreshAfter401(u: Unauthorized, isOriginalSession: boolean): boolean {
return (((!u.pinsGeneration) && (!u.isAuthRetry)) && u.sessionAuth) && isOriginalSession;
}

export const CORS_SAFELISTED_METHODS: ReadonlySet<string> = new Set<string>(["GET", "HEAD", "POST"]);

export const CORS_SAFELISTED_HEADERS: ReadonlySet<string> = new Set<string>(["accept", "accept-language", "content-language", "content-type"]);

export const CORS_SAFELISTED_CONTENT_TYPES: ReadonlySet<string> = new Set<string>(["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"]);

export function requiresCorsPreflight(method: string, headers: readonly (readonly [string, string])[]): boolean {
if (!CORS_SAFELISTED_METHODS.has(method.toUpperCase())) {
return true;
}
for (const [rawName, value] of headers) {
const name = rawName.toLowerCase();
if (!CORS_SAFELISTED_HEADERS.has(name)) {
return true;
}
if (name === "content-type") {
const parts = value.split(";");
const essence = (parts[0] ?? "").trim().toLowerCase();
if (!CORS_SAFELISTED_CONTENT_TYPES.has(essence)) {
return true;
}
}
}
return false;
}

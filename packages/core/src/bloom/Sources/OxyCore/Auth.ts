// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { characterCount as $characterCount, characters as $characters } from "../../std/Bloom/language/text.js";
import { type JSONValue, jsonObject, Array$$encode, JSONValue$array, JSONValue$bool, JSONValue$int, JSONValue$number, JSONValue$object, JSONValue$string, String$$encode } from "../../std/Bloom/JSON.js";
import { percentEncoded } from "../../std/Bloom/URL.js";
import { type OxySession, OxySession$commit, OxySession$deviceProof } from "./Session.js";
import { type SignInFailure, signInFailure, type EmailSignInStart, type SignInStep, type SessionGrant, type AccountOption, type SignInService, type EmailRequest, type SignUpRequest, type FirstFactor, AccountOption$$init$id$username$displayName$avatarUrl, EmailRequest$$init$identifier$requestId$requestSecret, EmailSignInStart$$init$requestId$requestSecret$retryLater, SessionGrant$$init$raw, SignInFailure$$init$code$status$retryAfterSeconds$field$detail, SignUpRequest$$init$username$email$emailTicket$dateOfBirth$languages } from "./SignIn.js";
const $jsRaw: unique symbol = Symbol("jsRaw");
type $Tail<F> = F extends (self: never, ...rest: infer R) => unknown ? R : never;
function $own<V>(map: Readonly<Record<string, V>> | null | undefined, key: string): V | undefined {
	return map != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}
function $put<V>(map: Record<string, V>, key: string, value: V): void {
	if (key === "__proto__") Object.defineProperty(map, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else map[key] = value;
}
export const OxyAuth$$SignInService: import("./SignIn.js").SignInService$Witness<OxyAuth> = {
	emailStart: OxyAuth$emailStart,
	emailConfirm: OxyAuth$emailConfirm,
	emailCollect: OxyAuth$emailCollect,
	emailChoose: OxyAuth$emailChoose,
	passwordSignIn: OxyAuth$passwordSignIn,
	completeSecondFactor: OxyAuth$completeSecondFactor,
	usernameAvailable: OxyAuth$usernameAvailable,
	startSignupVerification: OxyAuth$startSignupVerification,
	confirmVerification: OxyAuth$confirmVerification,
	signUp: OxyAuth$signUp,
	commit: OxyAuth$commit
};
export type AuthReply = {
	readonly kind: "answered";
	readonly status: number;
	readonly json: unknown | undefined;
	readonly retryAfterSeconds: number | undefined;
} | {
	readonly kind: "unreachable";
};
export interface AuthTransport$Witness<Self> {
	send(self: Self, method: string, path: string, json: unknown | undefined): Promise<AuthReply>;
}
export type AuthTransport = {
	readonly self: unknown;
	readonly w: AuthTransport$Witness<unknown>;
};
export const OXY_CLOUD_URL = "https://cloud.oxy.so";
export function errorCodeOfStatus(status: number): string {
	if (status === 400) {
		return "BAD_REQUEST";
	} else if (status === 401) {
		return "UNAUTHORIZED";
	} else if (status === 403) {
		return "FORBIDDEN";
	} else if (status === 404) {
		return "NOT_FOUND";
	} else if (status === 409) {
		return "CONFLICT";
	} else if (status === 422) {
		return "VALIDATION_ERROR";
	} else if (status === 503) {
		return "SERVICE_UNAVAILABLE";
	} else {
		return "INTERNAL_ERROR";
	}
}
export function apiText(value: unknown | undefined): string | undefined {
	const $t0 = value == null ? undefined : JSONValue$string(value);
	if (!($t0 != null)) {
		return undefined;
	}
	return $t0.trim().length === 0 ? undefined : $t0;
}
export function authFailure(status: number, json: unknown | undefined, header: number | undefined): SignInFailure {
	const top = (json == null ? undefined : JSONValue$object(json)) ?? {};
	const $t1 = $own(top, "error");
	const nested = $t1 == null ? undefined : JSONValue$object($t1);
	const errorText = apiText($own(top, "error"));
	const sibling = apiText($own(top, "message")) ?? apiText($own(top, "error_description"));
	let message: string | undefined = errorText;
	let code: string | undefined = apiText($own(top, "code"));
	if (nested != null) {
		message = apiText($own(nested, "message"));
		code = apiText($own(nested, "code")) ?? code;
	} else {
		if (sibling != null && code == null) {
			code = errorText;
		}
	}
	if (sibling != null) {
		message = sibling;
	}
	const $t2 = $own(top, "details");
	let details = $t2 == null ? undefined : JSONValue$object($t2);
	if (details == null) {
		const $t3 = $own(nested, "details");
		details = $t3 == null ? undefined : JSONValue$object($t3);
	}
	let wait: number | undefined = undefined;
	const $t4 = $own(details, "retryAfterSeconds");
	if ($t4 != null) {
		wait = JSONValue$number($t4);
	} else {
		wait = header;
	}
	const $t5 = wait;
	if ($t5 != null) {
		if ($t5 <= 0) {
			wait = undefined;
		}
	}
	const $t6 = $own(details, "field");
	return SignInFailure$$init$code$status$retryAfterSeconds$field$detail(code ?? errorCodeOfStatus(status), status, wait, $t6 == null ? undefined : JSONValue$string($t6), message?.trim());
}
export function unexpectedAnswer(): SignInFailure {
	return signInFailure(undefined, -1);
}
export function authPayload(reply: AuthReply): unknown | undefined {
	if (reply.kind === "unreachable") {
		throw signInFailure("NETWORK_ERROR", 0);
	} else {
		if (reply.status < 200 || reply.status > 299) {
			throw authFailure(reply.status, reply.json, reply.retryAfterSeconds);
		}
		const $t7 = reply.json == null ? undefined : JSONValue$object(reply.json);
		if (!($t7 != null)) {
			return reply.json;
		}
		if (Object.keys($t7).includes("data") && !Object.keys($t7).includes("pagination") && !Object.keys($t7).includes("nextCursor")) {
			return $own($t7, "data");
		}
		return reply.json;
	}
}
export function isPositiveInt(value: unknown | undefined): boolean {
	const $t8 = value == null ? undefined : JSONValue$int(value);
	if (!($t8 != null)) {
		return false;
	}
	return $t8 > 0;
}
export const TICKET_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
export function ticketOf(value: unknown | undefined): string | undefined {
	const $t9 = value == null ? undefined : JSONValue$string(value);
	if (!($t9 != null)) {
		return undefined;
	}
	const ticket = $t9.trim();
	if ($characterCount(ticket) !== 43) {
		return undefined;
	}
	for (const ch of $characters(ticket)) {
		if (!TICKET_ALPHABET.includes(`${ch}`)) {
			return undefined;
		}
	}
	return ticket;
}
export function boundedString(value: unknown | undefined, min: number, max: number): string | undefined {
	const $t10 = value == null ? undefined : JSONValue$string(value);
	if (!($t10 != null)) {
		return undefined;
	}
	if ($characterCount($t10) < min || $characterCount($t10) > max) {
		return undefined;
	}
	return $t10;
}
export function optionalString(value: unknown | undefined, min: number): boolean {
	if (!(value != null)) {
		return true;
	}
	const $t11 = JSONValue$string(value);
	if (!($t11 != null)) {
		return false;
	}
	return $characterCount($t11) >= min;
}
export function readEmailStart(payload: unknown | undefined): EmailSignInStart {
	const o = (payload == null ? undefined : JSONValue$object(payload)) ?? {};
	const $t12 = boundedString($own(o, "requestId"), 1, 64);
	let $t13: string | undefined;
	if (!($t12 != null && ($t13 = ticketOf($own(o, "requestSecret"))) != null)) {
		throw unexpectedAnswer();
	}
	if (!isPositiveInt($own(o, "expiresAt"))) {
		throw unexpectedAnswer();
	}
	let retryLater = false;
	const $t14 = $own(o, "retryLater");
	if ($t14 != null) {
		if (JSONValue$bool($t14) !== true) {
			throw unexpectedAnswer();
		}
		retryLater = true;
	}
	return EmailSignInStart$$init$requestId$requestSecret$retryLater($t12, $t13, retryLater);
}
export function readSession(payload: unknown | undefined): SignInStep {
	let $t15: Readonly<Record<string, unknown>> | undefined;
	if (!(payload != null && ($t15 = JSONValue$object(payload)) != null)) {
		throw unexpectedAnswer();
	}
	const $t16 = $own($t15, "sessionId");
	let $t18: boolean = ($t16 == null ? undefined : JSONValue$string($t16)) == null;
	if (!$t18) {
		const $t17 = $own($t15, "deviceId");
		$t18 = ($t17 == null ? undefined : JSONValue$string($t17)) == null;
	}
	let $t20: boolean = $t18;
	if (!$t20) {
		const $t19 = $own($t15, "expiresAt");
		$t20 = ($t19 == null ? undefined : JSONValue$string($t19)) == null;
	}
	if ($t20) {
		throw unexpectedAnswer();
	}
	if (!optionalString($own($t15, "accessToken"), 0) || !optionalString($own($t15, "deviceSecret"), 0)) {
		throw unexpectedAnswer();
	}
	const $t22 = $own($t15, "user");
	const $t21 = $t22 == null ? undefined : JSONValue$object($t22);
	if (!($t21 != null)) {
		throw unexpectedAnswer();
	}
	const $t23 = $own($t21, "id");
	if (($t23 == null ? undefined : JSONValue$string($t23)) == null || !optionalString($own($t21, "username"), 0) || !optionalString($own($t21, "avatar"), 0)) {
		throw unexpectedAnswer();
	}
	return {
		kind: "session" as const,
		_0: SessionGrant$$init$raw(payload)
	};
}
export function readSecondFactor(o: Readonly<Record<string, unknown>>): SignInStep | undefined {
	const $t24 = $own(o, "secondFactorRequired");
	if (($t24 == null ? undefined : JSONValue$bool($t24)) !== true || !isPositiveInt($own(o, "expiresAt"))) {
		return undefined;
	}
	const $t25 = ticketOf($own(o, "challengeId"));
	if (!($t25 != null)) {
		return undefined;
	}
	return {
		kind: "secondFactor" as const,
		challengeId: $t25
	};
}
export function readSignInStep(payload: unknown | undefined): SignInStep {
	const $t26 = readSecondFactor((payload == null ? undefined : JSONValue$object(payload)) ?? {});
	if ($t26 != null) {
		return $t26;
	}
	return readSession(payload);
}
export function readChoice(o: Readonly<Record<string, unknown>>, cloudURL: string): SignInStep | undefined {
	const $t27 = $own(o, "chooseAccount");
	if (($t27 == null ? undefined : JSONValue$bool($t27)) !== true || !isPositiveInt($own(o, "expiresAt"))) {
		return undefined;
	}
	const $t29 = $own(o, "accounts");
	const $t28 = $t29 == null ? undefined : JSONValue$array($t29);
	if (!($t28 != null)) {
		return undefined;
	}
	if ($t28.length < 2 || $t28.length > 20) {
		return undefined;
	}
	let options: AccountOption[] = [];
	for (const item of $t28) {
		const $t30 = JSONValue$object(item);
		let $t31: string | undefined;
		if (!($t30 != null && ($t31 = boundedString($own($t30, "id"), 1, 64)) != null)) {
			return undefined;
		}
		if (!optionalString($own($t30, "username"), 1) || !optionalString($own($t30, "displayName"), 1) || !optionalString($own($t30, "avatar"), 1)) {
			return undefined;
		}
		let avatarUrl: string | undefined = undefined;
		const $t33 = $own($t30, "avatar");
		const $t32 = $t33 == null ? undefined : JSONValue$string($t33);
		if ($t32 != null) {
			avatarUrl = `${cloudURL}/${percentEncoded($t32)}?variant=thumb`;
		}
		const $t34 = $own($t30, "username");
		const $t35 = $own($t30, "displayName");
		options.push(AccountOption$$init$id$username$displayName$avatarUrl($t31, $t34 == null ? undefined : JSONValue$string($t34), $t35 == null ? undefined : JSONValue$string($t35), avatarUrl));
	}
	return {
		kind: "chooseAccount" as const,
		_0: [...options]
	};
}
export function readEmailStep(payload: unknown | undefined, cloudURL: string): SignInStep {
	const $t36 = readChoice((payload == null ? undefined : JSONValue$object(payload)) ?? {}, cloudURL);
	if ($t36 != null) {
		return $t36;
	}
	return readSignInStep(payload);
}
export class OxyAuth {
	session!: OxySession;
	transport!: AuthTransport;
	cloudURL!: string;
	constructor(...args: any[]) {
		if (args[0] === $jsRaw) return;
		return OxyAuth$$init.call(this, ...args as Parameters<typeof OxyAuth$$init>);
	}
	get signInService(): ReturnType<typeof OxyAuth$signInService> {
		return OxyAuth$signInService(this);
	}
	emailStart(...args: $Tail<typeof OxyAuth$emailStart>): ReturnType<typeof OxyAuth$emailStart> {
		return OxyAuth$emailStart(this, ...args);
	}
	emailConfirm(...args: $Tail<typeof OxyAuth$emailConfirm>): ReturnType<typeof OxyAuth$emailConfirm> {
		return OxyAuth$emailConfirm(this, ...args);
	}
	emailCollect(...args: $Tail<typeof OxyAuth$emailCollect>): ReturnType<typeof OxyAuth$emailCollect> {
		return OxyAuth$emailCollect(this, ...args);
	}
	emailChoose(...args: $Tail<typeof OxyAuth$emailChoose>): ReturnType<typeof OxyAuth$emailChoose> {
		return OxyAuth$emailChoose(this, ...args);
	}
	passwordSignIn(...args: $Tail<typeof OxyAuth$passwordSignIn>): ReturnType<typeof OxyAuth$passwordSignIn> {
		return OxyAuth$passwordSignIn(this, ...args);
	}
	completeSecondFactor(...args: $Tail<typeof OxyAuth$completeSecondFactor>): ReturnType<typeof OxyAuth$completeSecondFactor> {
		return OxyAuth$completeSecondFactor(this, ...args);
	}
	usernameAvailable(...args: $Tail<typeof OxyAuth$usernameAvailable>): ReturnType<typeof OxyAuth$usernameAvailable> {
		return OxyAuth$usernameAvailable(this, ...args);
	}
	startSignupVerification(...args: $Tail<typeof OxyAuth$startSignupVerification>): ReturnType<typeof OxyAuth$startSignupVerification> {
		return OxyAuth$startSignupVerification(this, ...args);
	}
	confirmVerification(...args: $Tail<typeof OxyAuth$confirmVerification>): ReturnType<typeof OxyAuth$confirmVerification> {
		return OxyAuth$confirmVerification(this, ...args);
	}
	signUp(...args: $Tail<typeof OxyAuth$signUp>): ReturnType<typeof OxyAuth$signUp> {
		return OxyAuth$signUp(this, ...args);
	}
	commit(...args: $Tail<typeof OxyAuth$commit>): ReturnType<typeof OxyAuth$commit> {
		return OxyAuth$commit(this, ...args);
	}
}
export function OxyAuth$$init(this: unknown, session: OxySession, transport: AuthTransport, cloudURL: string = OXY_CLOUD_URL): OxyAuth {
	const self: OxyAuth = this instanceof OxyAuth ? this : new OxyAuth($jsRaw);
	self.session = session;
	self.transport = transport;
	self.cloudURL = cloudURL;
	return self;
}
export function OxyAuth$signInService(self: OxyAuth): SignInService {
	return {
		self,
		w: OxyAuth$$SignInService
	};
}
export async function OxyAuth$post(self: OxyAuth, path: string, fields: Readonly<Record<string, unknown>>): Promise<unknown | undefined> {
	const reply = await self.transport.w.send(self.transport.self, "POST", path, (jsonObject(fields) ?? undefined) satisfies unknown | undefined);
	return authPayload(reply);
}
export async function OxyAuth$proved(self: OxyAuth, fields: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>> {
	let out: Record<string, unknown> = { ...fields };
	const $t37 = await OxySession$deviceProof(self.session);
	if ($t37 != null) {
		const $t38 = "device";
		$put(out, $t38, jsonObject({
			"deviceId": String$$encode($t37.deviceId),
			"deviceSecret": String$$encode($t37.deviceSecret)
		}));
	}
	return out;
}
export function OxyAuth$requestFields(self: OxyAuth, request: EmailRequest): Readonly<Record<string, unknown>> {
	return {
		"requestId": String$$encode(request.requestId),
		"requestSecret": String$$encode(request.requestSecret)
	};
}
export async function OxyAuth$emailStart(self: OxyAuth, identifier: string): Promise<EmailSignInStart> {
	const sent = await OxyAuth$proved(self, { "identifier": String$$encode(identifier) });
	return readEmailStart(await OxyAuth$post(self, "/auth/signin/email/start", sent));
}
export async function OxyAuth$emailConfirm(self: OxyAuth, request: EmailRequest, code: string): Promise<SignInStep> {
	let fields: Record<string, unknown> = { ...OxyAuth$requestFields(self, request) };
	const $t39 = "code";
	$put(fields, $t39, String$$encode(code));
	const sent = await OxyAuth$proved(self, { ...fields });
	return readEmailStep(await OxyAuth$post(self, "/auth/signin/email/confirm", sent), self.cloudURL);
}
export async function OxyAuth$emailCollect(self: OxyAuth, request: EmailRequest): Promise<SignInStep | undefined> {
	const sent = await OxyAuth$proved(self, OxyAuth$requestFields(self, request));
	const payload = await OxyAuth$post(self, "/auth/signin/email/collect", sent);
	const $t40 = payload == null ? undefined : JSONValue$object(payload);
	if ($t40 != null) {
		const $t41 = $own($t40, "status");
		if (($t41 == null ? undefined : JSONValue$string($t41)) === "pending" && isPositiveInt($own($t40, "expiresAt"))) {
			return undefined;
		}
	}
	return readEmailStep(payload, self.cloudURL);
}
export async function OxyAuth$emailChoose(self: OxyAuth, request: EmailRequest, userId: string): Promise<SignInStep> {
	let fields: Record<string, unknown> = { ...OxyAuth$requestFields(self, request) };
	const $t42 = "userId";
	$put(fields, $t42, String$$encode(userId));
	const sent = await OxyAuth$proved(self, { ...fields });
	return readSignInStep(await OxyAuth$post(self, "/auth/signin/email/choose", sent));
}
export async function OxyAuth$passwordSignIn(self: OxyAuth, identifier: string, password: string): Promise<SignInStep> {
	const sent = await OxyAuth$proved(self, {
		"identifier": String$$encode(identifier),
		"password": String$$encode(password)
	});
	return readSignInStep(await OxyAuth$post(self, "/auth/signin/password", sent));
}
export async function OxyAuth$completeSecondFactor(self: OxyAuth, challengeId: string, code: string): Promise<SignInStep> {
	const sent = await OxyAuth$proved(self, {
		"challengeId": String$$encode(challengeId),
		"code": String$$encode(code)
	});
	return readSession(await OxyAuth$post(self, "/auth/signin/second-factor", sent));
}
export async function OxyAuth$usernameAvailable(self: OxyAuth, username: string): Promise<boolean> {
	const reply = await self.transport.w.send(self.transport.self, "GET", `/auth/check-username/${percentEncoded(username)}`, undefined);
	const payload = authPayload(reply);
	const $t44 = $own(payload == null ? undefined : JSONValue$object(payload), "available");
	const $t43 = $t44 == null ? undefined : JSONValue$bool($t44);
	if (!($t43 != null)) {
		throw unexpectedAnswer();
	}
	return $t43;
}
export async function OxyAuth$startSignupVerification(self: OxyAuth, email: string): Promise<string> {
	const payload = await OxyAuth$post(self, "/auth/email/verify/start", {
		"purpose": String$$encode("signup"),
		"email": String$$encode(email)
	});
	const o = (payload == null ? undefined : JSONValue$object(payload)) ?? {};
	const $t45 = boundedString($own(o, "verificationId"), 1, 64);
	if (!($t45 != null)) {
		throw unexpectedAnswer();
	}
	if (!isPositiveInt($own(o, "expiresAt"))) {
		throw unexpectedAnswer();
	}
	return $t45;
}
export async function OxyAuth$confirmVerification(self: OxyAuth, verificationId: string, code: string): Promise<string> {
	const payload = await OxyAuth$post(self, "/auth/email/verify/confirm", {
		"verificationId": String$$encode(verificationId),
		"code": String$$encode(code)
	});
	const o = (payload == null ? undefined : JSONValue$object(payload)) ?? {};
	const $t46 = ticketOf($own(o, "ticket"));
	if (!($t46 != null)) {
		throw unexpectedAnswer();
	}
	if (!isPositiveInt($own(o, "expiresAt"))) {
		throw unexpectedAnswer();
	}
	return $t46;
}
export async function OxyAuth$signUp(self: OxyAuth, request: SignUpRequest): Promise<SignInStep> {
	let fields: Record<string, unknown> = {
		"username": String$$encode(request.username),
		"email": String$$encode(request.email),
		"emailTicket": String$$encode(request.emailTicket),
		"languages": Array$$encode(request.languages, String$$encode)
	};
	if (!(request.dateOfBirth.length === 0)) {
		const $t47 = "dateOfBirth";
		$put(fields, $t47, String$$encode(request.dateOfBirth));
	}
	const sent = await OxyAuth$proved(self, { ...fields });
	return readSession(await OxyAuth$post(self, "/auth/signup", sent));
}
export async function OxyAuth$commit(self: OxyAuth, grant: SessionGrant, firstFactor: FirstFactor): Promise<void> {
	await OxySession$commit(self.session, grant, firstFactor);
	return;
}

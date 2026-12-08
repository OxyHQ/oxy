// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { type JSONValue } from "../../std/Bloom/JSON.js";
export interface EmailSignInStart {
	readonly requestId: string;
	readonly requestSecret: string;
	readonly retryLater: boolean;
}
export function EmailSignInStart$$init$requestId$requestSecret$retryLater(requestId: string, requestSecret: string, retryLater: boolean): EmailSignInStart {
	let self = {} as EmailSignInStart;
	self = {
		...self,
		requestId
	};
	self = {
		...self,
		requestSecret
	};
	self = {
		...self,
		retryLater
	};
	return self;
}
export interface EmailRequest {
	readonly identifier: string;
	readonly requestId: string;
	readonly requestSecret: string;
}
export function EmailRequest$$init$identifier$requestId$requestSecret(identifier: string, requestId: string, requestSecret: string): EmailRequest {
	let self = {} as EmailRequest;
	self = {
		...self,
		identifier
	};
	self = {
		...self,
		requestId
	};
	self = {
		...self,
		requestSecret
	};
	return self;
}
export interface AccountOption {
	readonly id: string;
	readonly username: string | undefined;
	readonly displayName: string | undefined;
	readonly avatarUrl: string | undefined;
}
export function AccountOption$$init$id$username$displayName$avatarUrl(id: string, username: string | undefined, displayName: string | undefined, avatarUrl: string | undefined): AccountOption {
	let self = {} as AccountOption;
	self = {
		...self,
		id
	};
	self = {
		...self,
		username
	};
	self = {
		...self,
		displayName
	};
	self = {
		...self,
		avatarUrl
	};
	return self;
}
export interface SessionGrant {
	readonly raw: unknown;
}
export function SessionGrant$$init$raw(raw: unknown): SessionGrant {
	let self = {} as SessionGrant;
	self = {
		...self,
		raw
	};
	return self;
}
export type SignInStep = {
	readonly kind: "session";
	readonly _0: SessionGrant;
} | {
	readonly kind: "chooseAccount";
	readonly _0: readonly AccountOption[];
} | {
	readonly kind: "secondFactor";
	readonly challengeId: string;
};
export type FirstFactor = "emailCode" | "password" | "signup" | "oxyIdentity";
export interface SignUpRequest {
	readonly username: string;
	readonly email: string;
	readonly emailTicket: string;
	readonly dateOfBirth: string;
	readonly languages: readonly string[];
}
export function SignUpRequest$$init$username$email$emailTicket$dateOfBirth$languages(username: string, email: string, emailTicket: string, dateOfBirth: string, languages: readonly string[]): SignUpRequest {
	let self = {} as SignUpRequest;
	self = {
		...self,
		username
	};
	self = {
		...self,
		email
	};
	self = {
		...self,
		emailTicket
	};
	self = {
		...self,
		dateOfBirth
	};
	self = {
		...self,
		languages
	};
	return self;
}
export interface SignInFailure {
	readonly code: string | undefined;
	readonly status: number;
	readonly retryAfterSeconds: number | undefined;
	readonly field: string | undefined;
	readonly detail: string | undefined;
}
export function SignInFailure$$init$code$status$retryAfterSeconds$field$detail(code: string | undefined, status: number, retryAfterSeconds: number | undefined, field: string | undefined, detail: string | undefined): SignInFailure {
	let self = {} as SignInFailure;
	self = {
		...self,
		code
	};
	self = {
		...self,
		status
	};
	self = {
		...self,
		retryAfterSeconds
	};
	self = {
		...self,
		field
	};
	self = {
		...self,
		detail
	};
	return self;
}
export function signInFailure(code: string | undefined, status: number): SignInFailure {
	return SignInFailure$$init$code$status$retryAfterSeconds$field$detail(code, status, undefined, undefined, undefined);
}
export interface SignInService$Witness<Self> {
	emailStart(self: Self, identifier: string): Promise<EmailSignInStart>;
	emailConfirm(self: Self, request: EmailRequest, code: string): Promise<SignInStep>;
	emailCollect(self: Self, request: EmailRequest): Promise<SignInStep | undefined>;
	emailChoose(self: Self, request: EmailRequest, userId: string): Promise<SignInStep>;
	passwordSignIn(self: Self, identifier: string, password: string): Promise<SignInStep>;
	completeSecondFactor(self: Self, challengeId: string, code: string): Promise<SignInStep>;
	usernameAvailable(self: Self, username: string): Promise<boolean>;
	startSignupVerification(self: Self, email: string): Promise<string>;
	confirmVerification(self: Self, verificationId: string, code: string): Promise<string>;
	signUp(self: Self, request: SignUpRequest): Promise<SignInStep>;
	commit(self: Self, grant: SessionGrant, firstFactor: FirstFactor): Promise<void>;
}
export type SignInService = {
	readonly self: unknown;
	readonly w: SignInService$Witness<unknown>;
};

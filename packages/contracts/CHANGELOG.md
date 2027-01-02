# Changelog: `@oxy.so/contracts`

## 7.35.0

Additive.

- **`deviceTokenSignedOutResponseSchema.reason` also says `invalid_device_secret`**: a caller that sent `acceptSignedOut` is told in the `200` when its secret is unknown or its device was revoked, instead of a `401`. Nothing is minted; the attempt counts toward the lockout as before.

## 7.34.0

Additive.

- **`POST /session/device/token` accepts `acceptSignedOut`** and answers a known device with no active session `200 { signedOut: true, reason: 'no_active_session' }` (`deviceTokenSignedOutResponseSchema`) instead of `401 no_active_session`. Without the field the 401 is unchanged, and an unknown or revoked secret is a 401 either way.

## 7.33.0

Additive.

- **`ACCOUNT_DELETION_ERROR_CODES`** (root and `/client`): why `DELETE /users/me` could not finish, when the person can act on it. `CHECKOUT_PAYMENT_SETTLING` (409) is a payment on its way, `CHECKOUT_STATUS_UNAVAILABLE` (503) a checkout whose payment could not be checked, `SUBSCRIPTION_ACTIVE` (409) a subscription to cancel first. The API answered all of them as `CONFLICT`.

## 7.32.0

Additive.

- **`userResponseSchema` accepts an optional `primaryLocation`**: the name of the first place the owner saved in `locations`. The API answers it only where it answers `locations`, to the account's owner.

## 7.31.1

Display text only.

- **Oxy One names its assistant subscription "Gemies".** `OXY_ONE_APP_SUBSCRIPTIONS.alia.name` is "Gemies" and the personal and creator/business benefit labels read "Gemies Go", "Gemies Pro", "Gemies Max" and "Gemies Ultra" instead of "Alia <tier>". The app id `alia`, the tiers, the capability keys, the `alia_credit` unit and the `monthly_credits` quota are unchanged.

## 7.30.0

Additive.

- **`safetySessionValidationSchema` accepts an optional `deviceId`**: the Oxy device a session belongs to (ADR 0029's shared DeviceSession), which the API answers to Oxy's own services on `POST /safety/service/session` once every consumer runs this version (the schema is strict, so an older verifier would refuse the field). Core 7.92.0's `getOxyDeviceId(req)` reads it.

## 7.29.0

Additive exports; one rule is looser (docs/moderation/legal-flows-design.md §2.4–2.5).

- **Authority orders can be held.** `AUTHORITY_ORDER_STATES` gains `pending_verification` (the sender is not verified) and `needs_information` (the order lacks an art. 9(2) / 10(2) element); `AUTHORITY_VERIFICATION_STATUSES`, `AUTHORITY_ORDER_ELEMENTS` (what an order must state, with the words of the reply), `AUTHORITY_CALLBACK_CONTACT_SOURCES`, and the error codes `AUTHORITY_ORDER_NOT_AWAITING_INFORMATION`, `AUTHORITY_NOT_REGISTERED_FOR_CALLBACK`, `AUTHORITY_ALREADY_REGISTERED`, `AUTHORITY_ORDER_NOT_PENDING`.
- `authorityOrderCreateSchema` takes every art. 9(2) element as optional (an order missing one is held and the sender told, not refused with a 400), no longer defaults the territorial scope, and gains `redress` and `issuingAuthority`. New: `authorityOrderSupplementSchema`, `authorityRegisterSchema`, `authorityCallbackSchema` (strict: it cannot name a contact), `authorityRejectSchema`; `AuthorityOrderView` gains `missing` and `verification`.

## 7.28.0

Additive exports only (docs/moderation/legal-flows-design.md §2).

- **Orders from public authorities (DSA art. 9 and 10).** `authorityOrderCreateSchema` (`POST /authority-orders`; the authority, its member state and the contact come from the operator's registered mailbox, never the body), `AuthorityOrderView`, `AuthorityOrderInformation`, and from `@oxy.so/contracts/client` `AUTHORITY_ORDER_KINDS`, `AUTHORITY_ORDER_STATES`, `AUTHORITY_ORDER_ACTIONS`, `AUTHORITY_ORDER_NOTICE_MODES`, `AUTHORITY_ORDER_ERROR_CODES`, `AUTHORITY_ORDER_LIMITS`, `GEO_RESTRICTION_WORLDWIDE`.

## 7.27.0

Additive exports only (docs/moderation/legal-flows-design.md §3).

- **DMCA notice-and-takedown without a reviewer.** `dmcaNoticeSchema` / `DmcaNoticeResponse` (`POST /content-claims/dmca-notices`: every element optional, the answer lists the `missing` ones), `proofOfSuitSchema` (`POST /content-claims/proof-of-suit`), the optional `statements.authorizedUnderPerjury` of a submission, `DMCA_NOTICE_ELEMENTS` (the § 512(c)(3)(A) elements the validator names), `DMCA_RESTORE_MIN_BUSINESS_DAYS` / `DMCA_RESTORE_MAX_BUSINESS_DAYS` (10 and 14), `PROOF_OF_SUIT_*` and `DMCA_ERROR_CODES`.
- `CONTENT_CLAIM_TARGET_RESOLUTIONS` gains `app_resource` (a page of a first-party application, restricted by a directive) and `CONTENT_CLAIM_EVENT_ACTIONS` gains `auto_validated`, `auto_rejected_incomplete`, `directive_issued`, `directive_acked`, `reinstatement_scheduled`, `proof_of_suit_received`, `reinstated_by_schedule`, `jury_dispute_opened` and `jury_decided`.

## 7.26.0

Additive exports only (docs/moderation/legal-flows-design.md).

- **Statements of reasons (DSA art. 17).** `statementOfReasonsCreateSchema` (`POST /moderation/statements`), `statementEventCreateSchema`, `statementAppealSchema`, the `StatementView` / `StatementCreatedResponse` / `StatementListResponse` shapes, and from `@oxy.so/contracts/client` the closed sets (`STATEMENT_RESTRICTION_TYPES`, `STATEMENT_TRIGGERS`, `STATEMENT_DECISION_BASES`, `STATEMENT_GROUND_KINDS`, `STATEMENT_CONTEST_KINDS`, `STATEMENT_CONTEST_HANDLERS`, …), `STATEMENT_LIMITS`, `STATEMENT_ERROR_CODES`, and the deep-link builders `statementAppealUrl` (`https://mention.org/moderation/appeal/<statementId>`) and `statementPageUrl`.
- **Directives.** `moderationDirectiveQuerySchema`, `moderationDirectiveAckSchema`, `ModerationDirectiveView` and the `MODERATION_DIRECTIVE_*` constants: what Oxy tells an application to do with content it hosts, read from `GET /moderation/directives` and acknowledged with `POST /moderation/directives/:id/ack`.

## 7.25.0

Additive only: no export removed.

- **Ethos standing and thresholds.** `EthosStanding` / `ethosStandingSchema` (`GET /ethos/:userId/standing`: the true signed balance, `tier`, `canPost`, `features`, `thresholds`, `appealUrl`), `EthosThresholds` / `ethosThresholdsSchema` (`GET /ethos/thresholds`: thresholds in force and pending, the published formula, `scoringEnabled`, `computedAt`), and the closed sets `ETHOS_THRESHOLD_FEATURES` and `ETHOS_STANDING_TIERS`. While scoring is off every feature is true and `canPost` is true; a consumer that cannot reach the endpoint treats the person as allowed.

## 7.24.0

Additive exports; one rule is stricter (oxy ADR 0074).

- **Every username is lowercase, and a capital is refused, never folded.** `usernameSchema`, `usernameSchemaForAccountKind`, `isValidUsername` and, from `@oxy.so/contracts/client`, `usernameCheck` / `usernameFormatCheck` (and their per-kind forms) accept `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`. A candidate with a capital fails first, with the new `USERNAME_LOWERCASE_MESSAGE`, and the API answers it with the error code `SIGN_IN_ERROR_CODES.usernameNotLowercase` (`USERNAME_NOT_LOWERCASE`). `USERNAME_PATTERN_SOURCE` is `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`.
- `stripDisallowedUsernameCharacters` keeps a capital in the field, so the person is told to remove it; it does not fold. A handle generator (Alia's `suggestAgentUsername`) lower-cases what it builds before it asks `isValidUsername`.
- The bot rule (`botUsernameSchema`) now tests the `bot` suffix as typed, and `applyBotUsernameSuffix` no longer treats `MyBot` as labelled.

## 7.23.0

Additive only: no export removed.

- **Oxy Reputation is now Ethos, by Oxy** — one feature across every Oxy app and service. Every `Reputation*` / `reputation*` / `REPUTATION_*` export has an `Ethos*` successor (`EthosBalance`, `ethosBalanceSchema`, `ETHOS_CATEGORIES`, `awardEthosSchema`, `isFullEthosBalance`, …). The old names remain as `@deprecated` aliases of the same objects.
- Signed records: `ethos_attestation` joins `oxySignedRecordTypeSchema`. `reputation_attestation` stays valid for records already signed with it.
- `applicationModerationTrustSchema` names its gate `globalEthosEffectsAllowed` (`globalReputationEffectsAllowed` optional, deprecated).

## 7.22.0

Additive only: no export removed.

- Per-application profiles (oxy ADR 0073, #2607): `@oxy.so/contracts` and `@oxy.so/contracts/client` export the wire types and schemas of `GET|PATCH /users/me/app-profiles` and `GET|PATCH /app-profiles/self/users/:userId` (`appProfilePatchSchema`, `resolvedAppProfileSchema`, `OwnerAppProfile`, `ResolvedAppProfile`, `APP_PROFILE_FIELDS`, `APP_PROFILE_ERROR_CODES`), the `profile.updated` account event, and the optional `fields` of the user-invalidation event.

## 7.21.0

Additive only: no export removed.

- `country` (`^[A-Z]{2}$`) on `personalPlanCheckoutRequestSchema` / `productPlanCheckoutRequestCheck` and the checkout request check: the billing country for a plan checkout, from oxy PR #2547.

## 7.20.0

Additive only: no export removed.

- Aid review (oxy ADR 0072): `requestAidReviewSchema`, `appealAidReviewSchema`, `aidReviewSchema`, `ownAidReviewSchema`, `staffAidReviewListSchema`, types and limits.

## 7.19.0

Additive only: no export removed.

- Aid decisions (oxy ADR 0071): `recordAidDecisionSchema`, `aidDecisionSchema`, `aidDecisionListSchema`, their staff variants, types and limits.

## 7.18.0

Additive only: no export removed.

- `civicEligibilitySchema` and `CivicEligibility`: the wire shape of `GET /civic/service/eligibility` (oxy ADR 0070).

## 7.11.0

Additive only: no export removed.

- `federationFollowChangesResponseSchema`, `federationFollowStatesRequestSchema` / `ResponseSchema`, `federationFollowEdgesResponseSchema`, `federationFollowTargetKindSchema`, their query schemas, limits and types: the wire shape of `GET /federation/follow-changes`, `POST /federation/follow-states` and `GET /federation/follow-edges`, the federation connector's follow feed (oxy ADR 0069).

## 7.12.0

Additive only: no export removed.

- `deriveTrustScore(total, restricted)` and `trustScoreSchema`: the continuous 0-100 sibling of `trustLevel`, `floor(total / 10)` capped at 100 (`TRUST_SCORE_POINTS_PER_PERCENT`), 0 for a restricted account. `trustScore` joins the user response next to `trustLevel`.

## 7.9.0

Additive only: no export removed.

- `trendEligibilityInputSchema`, `trendEligibilityResponseSchema` and their types: the wire shape of `POST /safety/service/trend-eligibility`.

## 7.8.1

No API change.

- `@oxy.so/contracts/client` is built as one module per format (`scripts/bundle-client-entry.mjs`,
  esbuild, names kept) instead of a barrel over ~35 modules. Metro compiles each re-export of a
  barrel into a property getter and each call between modules into `(0, _module.fn)(...)`, so the
  glue weighed about a quarter of the entry. Measured in Mention's production web export (Expo tree
  shaking on): startup JavaScript 6,807.8 → 6,786.4 KB minified (-21.4 KB; gzip -0.3 KB). The same
  exports and code: the build fails unless both flat files export exactly what
  `src/client/index.ts` does, value for value. The root entry and its per-module files are unchanged.


## 7.7.0

Additive only: no export removed.

- `topicObservationRequestSchema`, `topicObservationResponseSchema`, `relatedTopicsResponseSchema` and their types: the wire shape of `POST /topics/observations` and `GET /topics/:slug/related` (oxy ADR 0060).

## 7.5.0

Additive only: no export removed.

### Added — protective defaults by age band, and quiet hours (ADR 0068)

- `protectionsFor(ageBand)`, `AgeProtections`, `MINOR_QUIET_HOURS`: what an app applies to a minor's
  account (feed profile, autoplay, quiet hours); the standard profile for an adult or unknown age.
- `isWithinQuietHours`, `localTimeIn`: reading a quiet-hours window on a timezone's wall clock.
- `quietHoursInputSchema`, `quietHoursResponseSchema`: `POST /safety/service/quiet-hours`.

## 7.4.0

Additive, with one widened type: `ContentClaimSummaryView.relationship` is now `ClaimantRelationship | null`.

### Added — a service's referral to the claim review (ADR 0043 D14)

- `CONTENT_REFERRAL_REASONS` (`child_safety`), `ContentReferralReason`, `CONTENT_REFERRAL_LIMITS`,
  `contentReferralSchema`, `ContentReferral`, `ContentReferralResponse`: what an Oxy service sends
  to `POST /content-claims/referrals`.
- `ContentClaimSummaryView.referral` (`{ reason, applicationId } | null`); `relationship` is null
  for a referral, which has no claimant.
- `CONTENT_CLAIM_TARGET_SOURCES` gains `service`; `CONTENT_CLAIM_EVENT_ACTIONS` gains `referred`.

## 7.3.0

Additive only: no export removed.

### Added — age bands and a date of birth at sign-up (ADR 0067)

- `AGE_BANDS`, `AgeBand`, `ageBandOf`, `ageInYears`, `MINIMUM_UNSUPERVISED_AGE_YEARS`,
  `ADULT_AGE_YEARS`: the one derivation of an account's age band from its date of birth.
- `userResponseSchema` gains the derived `ageBand` (owner's own profile; Oxy services on the
  session they validate). `isAdult` is unchanged.
- `signUpRequestSchema` admits `dateOfBirth`.
- `isSelfServiceBandChange` and `DATE_OF_BIRTH_REFUSALS`: which edits to a date of birth a person
  may make themselves, and the error codes of the ones they may not.
- `dateOfBirthCorrectionInputSchema` and its client check: the staff correction on evidence.
- `MIN_BIRTH_YEAR`, `DATE_OF_BIRTH_PATTERN`, `DATE_OF_BIRTH_MESSAGES`: the date rules, for pickers and
  client checks.

## 7.2.0

Additive only: no export removed.

### Added — an Oxy service acting for a person in Safety (ADR 0066)

- `safetyRequesterSchema` admits `{ actingForAccountId }`: the account an Oxy service acts for on
  what its first-party registry entry declares (`oxy:safety`). The API refuses it from any other
  caller. The proof variants (`requesterContext`, `capabilityTicket`) are retiring.

## 7.1.0

Additive only: no export removed.

### Added — the `gemies` profile colour

- `USER_PROFILE_COLORS` and `USER_PROFILE_COLOR_PRESETS` gain `gemies`, the brand preset Bloom
  19.9.0 added (handle-gated: only the `gemies` account wears it). Regenerated from Bloom 21.0.0;
  the Oxy API admits it in `users_color_check` (migration 0259).

## 7.0.0

A bot's character has no paint: its colour is its account's (2026-11-13).

### Breaking

- `AvatarCharacter` loses `color` and `bodyColor`, and `avatarCharacterSchema` refuses them like
  any key a character does not have. A bot is painted in its account's `color` (`User.color`, a
  Bloom preset key), which Bloom 20 draws a bot account's character in, so the colour has one
  source. The Oxy API strips the paints it stored (migrations 0257 and 0258).
- `AVATAR_PICKABLE_COLORS` is removed, and `avatarCharacterFor` picks no paint.
## 6.27.0

Additive only: no export removed.

### Added — `oxyAccountIdCheck` in `@oxy.so/contracts/client`

- The Zod-free twin of `oxyAccountIdSchema` (1–64 characters, branded `OxyAccountId`), tied to it
  by the parity test. A client needs an `OxyAccountId` to start a product checkout
  (`expectedSubjectAccountId`), and the only way to get one was to parse through the root entry,
  which linked every schema and Zod into the app: in Gemies' and Alia's web bundles that one
  import was 984 KB (Zod 540 KB, the root's schemas 444 KB) of the JS every route loads first.
  `parseContract(oxyAccountIdCheck, id)` gives the same result from the client entry.

## 6.26.0

A bot's colour is its account's: its character needs no paint (2026-11-13).

### Changed

- `avatarCharacterSchema` accepts a character with a preset or a shape alone; it no longer
  requires a `color` or `bodyColor`. A bot is painted in its account's `color` (`User.color`,
  a Bloom preset key), which Bloom 20 draws a bot account's character in, so the colour has one
  source and Gemies stores and sends its gemies' characters without a paint. `color` and
  `bodyColor` are still accepted, so a writer that sends them keeps working; a renderer that
  knows the account's colour ignores them. Their removal, with the stored paints, is a later
  major once no writer sends them.

## 6.25.0

Additive only: no export removed.

### Added — inference contract set **4.1.0** (a closed enum gains a member)

- `USAGE_UNITS` gains `cache_write_input_tokens`, appended last: input tokens
  written to a prompt cache on the request (the first-request premium; the
  default five-minute TTL only). A sibling of `input_tokens` and
  `cached_input_tokens` under the partition rule, never a subset of either.
  Mirrors `@kaana.ai/contracts` 8.4.0, so Oxy's ledger can price and settle the
  unit Kaana will report.

## 6.24.0

The QR's redemption tells its window (ADR 0058 R9, 2026-11-09).

### Added

- `platformSession.ts`: `redemptionWindowSchema` (`{ expiresAt, expiresInSeconds }`, the server's count when it answers) and `devicePlatformWindowsSchema`: `POST /session/device/platform`'s 200 carries `redemptionWindow` (the claim's ten minutes) and, to a platform that confirms, `confirmWindow`; its account-budget 429 carries `redemptionWindow`. A refusal of a proof that is not redeemable carries neither. Their types `RedemptionWindow`, `DevicePlatformWindows`.

## 6.23.0

A platform confirms the credentials it receives (ADR 0058 R8, 2026-11-08).

### Added

- `platformSession.ts`: `platformClientSchema`'s optional `confirms: true`. A platform that sends it receives its credential pending: it proves nothing until `POST /session/device/platform/confirm` confirms it, and is gone ten minutes after the QR's claim or the sign-in; the credential the sign-in's device proof presented is retired only by the confirmation. Without it, nothing changes.
- `devicePlatformConfirmRequestSchema` (`{ deviceId, deviceSecret }`, strict), `devicePlatformConfirmResponseSchema` (`{ confirmed: true }`), their types, and `PLATFORM_CREDENTIAL_PENDING_MS` (ten minutes).

## 6.22.0

A QR redemption repeats with its key (ADR 0058 R7, 2026-11-08).

### Added

- `platformSession.ts`: `redemptionKeySchema` (base64url, 43 to 128 characters) and `devicePlatformRequestSchema`'s optional `redemptionKey`. Sent with the first redemption by the platform service alone, it lets the same proof and the same key be redeemed again within the claim's ten minutes, each repetition revoking the platform credential the previous one issued. Without it, or with another key, a spent proof is the same 401 `invalid_grant`.

## 6.21.0

A platform's credential from the QR approval (ADR 0058 R6, amended 2026-11-08).

### Added

- `platformSession.ts`: `devicePlatformRequestSchema` (`{ device: { deviceId, deviceSecret }, platformClient }`, strict) and `DevicePlatformRequest`, the body of `POST /session/device/platform`. The answer is the password sign-in's `LoginResult`, its `deviceSecret` the platform credential.

## 6.20.0

The Oxy Keychain's wire contract (ADR 0063, `docs/identity/keychain.md`).

### Added

- `keychain.ts`: the strict request schemas of every `/keychain` route (`keychainCreateRequestSchema`, `keychainRosterAppendRequestSchema`, `keychainEnrollmentCreateRequestSchema`, `keychainApproverNonceRequestSchema`, `keychainRevealRequestSchema`, `keychainApproveRequestSchema`, `keychainItemPutRequestSchema`, `keychainItemDeleteRequestSchema`, `keychainItemsQuerySchema`, `keychainResetRequestSchema`), the roster body (`keychainRosterBodySchema`, five operations, nothing rewritten), members, entries, wraps, and the response schemas.
- The `client` entry, without Zod: `KEYCHAIN_ERROR_CODES`, `KEYCHAIN_LIMITS`, `KEYCHAIN_DOMAINS`, `KEYCHAIN_PLATFORMS`, `KEYCHAIN_ROSTER_OPS`, `KEYCHAIN_ENROLLMENT_STATUSES`, `KEYCHAIN_RECOVERY`, the canonical base64url patterns, every `Keychain*` type, and the response checks (`keychainStateResponseCheck`, `keychainWrapResponseCheck`, `keychainEnrollmentResponseCheck`, `keychainEnrollmentsResponseCheck`, `keychainItemResponseCheck`, `keychainItemsResponseCheck`).
- Formats as the SDK fixes them (#2219): ids are lowercase uuids of any version, a member name is 1 to 256 bytes of well-formed UTF-8, a roster `createdAt` is `toISOString`'s spelling (`KEYCHAIN_TIMESTAMP_PATTERN`).
- `REAUTH_ACTIONS`: `reset_keychain`.
- `IDENTITY_PROOF_ACTIONS.keychainReset` (`keychain_reset`): the reset on an account whose root is linked, signed by the root over `{ vaultId }`.

## 6.18.0

A backup the person deleted stays deleted (owner's decision, 2026-11-07).

### Added

- `backupStatusResponseSchema.optedOut` (optional boolean): the person deleted their encrypted backup and has not created one since; `exists` is `false`. Told apart from "never had one" (absent) and from `superseded`.
- `backupUploadRequestSchema.optIn` (optional boolean): the person's explicit choice to have a backup. Over a deletion, an upload without it is refused.
- `IDENTITY_ERROR_CODES.backupOptedOut` (`IDENTITY_BACKUP_OPTED_OUT`, also in the `client` entry).

## 6.17.0

Round-7 security review (R7-2).

### Added

- `backupUploadRequestSchema.replacesLookupId` (optional, 64 hex): the raw locator of a superseded backup the upload replaces. Without it, or with another backup's locator, an upload over a superseded backup is refused.
- `backupStatusResponseSchema.superseded` (optional boolean): the stored backup is one a key rotation superseded (`exists` is `false`; `publicKeyHint` / `createdAt` describe it).
- `IDENTITY_ERROR_CODES.backupSuperseded` (`IDENTITY_BACKUP_SUPERSEDED`, also in the `client` entry).

## 6.16.0

Round-7 security review (R7-1).

### Added

- `IDENTITY_BACKUP_MAX_VERSION` (2): the highest identity-backup envelope version a client writes.

### Changed

- `backupUploadRequestSchema.version` is at most `IDENTITY_BACKUP_MAX_VERSION`. The server keeps the higher of two versions, so an upload with a version no client writes would refuse every later legitimate upload. `encryptedBackupEnvelopeSchema` (what the restore lookup serves) is unchanged.

## 6.15.0

Round-6 security review of Peable's FairCoin mainnet identity receive (R6-5, R6-8).

### Added

- `identityKeyHistoryClaimRequestSchema` / `IdentityKeyHistoryClaimRequest` for `POST /identity/key-history/claim`: `{ publicKey, signature, timestamp }` (strict; `publicKey` canonical `04` + 128 lowercase hex, `timestamp` Unix ms). The signature is `signMessage(JSON.stringify({ action: 'claim_retired_identity_key', userId, publicKey, timestamp }), privateKey)`; the action is `IDENTITY_KEY_HISTORY_CLAIM_ACTION` (also in the `client` entry). The answer is `identityKeyHistorySchema`.
- `IDENTITY_ERROR_CODES.keyNotProven` (`IDENTITY_KEY_NOT_PROVEN`): Oxy's records do not show the key was this account's root.
- `encryptedBackupEnvelopeSchema` gains optional `superseded: boolean`: the restore lookup marks a backup a key rotation replaced while it carried retired keys. `backupUploadRequestSchema` does not take it.

## 6.13.0

### Added

A platform that holds the Oxy session (ADR 0058): OxyOS's `oxyos-accountd` and Astro hold a PLATFORM credential and mint five-minute tokens named for the applications they run.

- `platformSession`: `PLATFORM_HOSTS` (`oxyos`, `astro`), `PlatformHost`; `platformClientSchema` / `PlatformClient` (`{ platform, clientId }`); `deviceAppTokenAttestationSchema` (`{ platform: 'oxyos', desktopEntryId }`, `{ platform, self: true }`, `{ platform: 'astro', origin, clientId }`); `deviceAppTokenRequestSchema` / `deviceAppTokenResponseSchema` for `POST /session/device/app-token` (`{ accessToken, expiresAt, applicationId, accountId }` inside the usual `data` envelope); `DEVICE_APP_TOKEN_TTL_SECONDS` (300), `DEVICE_APP_TOKEN_ERROR_CODES`, `APP_TOKEN_DEVICE_ACCESS_DENIED` (`app_token_device_access_denied`); `hostTokenClaimSchema` (the token's `host` claim, `{ platform, credential }`) and `hostTokenValidationSchema` (what `GET /session/validate-header/:id` adds for one, `host: { applicationId, platform }`); `OXYOS_DESKTOP_ENTRY_ID_PATTERN`. The `client` entry exports the vocabularies and the Zod-free `deviceAppTokenResponseCheck`.
- `passwordSignInRequestSchema` and `secondFactorSignInRequestSchema` take an optional `platformClient`.
- App assertions: `APP_ASSERTION_PLATFORMS` gains `oxyos` and `astro`; `appAssertionRequestSchema` takes `{ applicationId, platform: 'oxyos' | 'astro' }` with no proof (the application token is it); `APP_ASSERTION_ERROR_CODES` gains `app_token_mismatch`.
- Registry: `platformHostSchema`, `oxyosDesktopEntryIdSchema`; `applicationRecognitionWriteSchema` takes optional `platformHost` and `oxyosDesktopEntryIds` (an omitted one is left as stored), and `applicationRecognitionSchema` always carries both.

### Consumers

Additive. A consumer switching exhaustively over `AppAssertionPlatform` gains two cases.

## 6.12.0

### Added

- `identityKeyHistorySchema` / `IdentityKeyHistory` (`GET /identity/key-history`): `{ publicKey, retired: [{ publicKey, retiredAt }] }`, the person's current root and every root they rotated away from, oldest first, canonical keys. The `client` entry exports the zod-free `identityKeyHistoryCheck`.

## 6.11.0

### Added

- `PRONOUNS` and `Pronouns`: the closed list of pronouns an account can name: `unspecified`, `he_him`, `she_her`, `they_them`, `he_they`, `she_they`, `it_its`. Exported from the root and `client` entries.
- `userProfileUpdateSchema.pronouns` (`pronounsSchema`): the account's pronouns, from that list.

### Consumers

Bump to 6.11.0. Pronouns apply to person accounts only; the server refuses a change for any other kind.

## 6.11.0

### Added

- An organization's identity key (ADR 0061), its DID `#key-1` and the key Peable derives its FairCoin receive addresses from: `organizationKeyChallengeRequestSchema`, `organizationKeyChallengeSchema`, `organizationKeyApplyRequestSchema`, `organizationIdentityKeyStateSchema` (types `OrganizationKeyChallengeRequest`, `OrganizationKeyChallenge`, `OrganizationKeyApplyRequest`, `OrganizationIdentityKeyState`) and their client checks, for `GET /accounts/:id/identity-key`, `POST /accounts/:id/identity-key/challenge` and `POST /accounts/:id/identity-key`.
- `ORGANIZATION_KEY_OPERATIONS` (`create`, `replace`), `ORGANIZATION_KEY_PROOF_ACTIONS`, `ORGANIZATION_KEY_ERROR_CODES`, and `organizationKeyPayload` / `organizationKeyProofClaims`, which build the payload every signature binds and the claims one signer signs, for client and server alike.
- `IDENTITY_PROOF_ACTIONS.organizationKeyCreate` / `organizationKeyReplace` (`organization_key_create`, `organization_key_replace`). `POST /identity/proof-challenge` still mints only `link_identity`.

## 6.10.0

### Added

- `PROFILE_LINKS_MAX` (10) and `PROFILE_LINK_TITLE_MAX` (40): the most links a profile may show and the longest title an editor may give one. Exported from the root and `client` entries.

### Changed

- `userProfileUpdateSchema.linksMetadata` holds at most `PROFILE_LINKS_MAX` entries. The server enforces the same cap on every profile write that carries the list.

### Consumers

Bump to 6.10.0. A client that sends more than ten `linksMetadata` entries now gets a 400.


## 6.9.0

### Added

- `productSubscriptionPortalRequestSchema` / `productSubscriptionPortalResponseSchema` (types `ProductSubscriptionPortalRequest`, `ProductSubscriptionPortalResponse`) and their client checks: open the payment provider's customer portal for one named source (`POST /billing/product-subscriptions/portal`).
- `productSubscriptionSummarySchema.canManage`: whether the signed-in payer can open that portal for the source.

### Removed

- `productSubscriptionRenewalRequestSchema` (`ProductSubscriptionRenewalRequest`, `productSubscriptionRenewalRequestCheck`) and `canRenew`. They served only the manual FairCoin renewal of Peable's retired Stripe-Billing proxy, which never had a production subscription; a native subscription renews itself, and an open renewal invoice is paid in the portal. Released as a minor because no published consumer called them (only Oxy's own Accounts app, updated in the same change).

## 6.8.0

### Added

- `resolveExternalIdentityResponseSchema.sourceDocument`: the source document Oxy fetched and verified for this answer (the ActivityPub actor, or the atproto `getProfile` view), present only when the request fetched the source and required to name `externalIdentity.actorUri`. A caller reads banner, counts, profile fields, flags, inbox and keys from it instead of fetching the source a second time.

## 6.7.0

### Added

- `notificationAccessBatchInputSchema` / `notificationAccessBatchResponseSchema` (types `NotificationAccessInput`, `NotificationAccessBatchInput`): up to 100 unique `{ resourceId, actorAccountId, recipientAccountId }` items for `POST /safety/service/notification-access-batch`, one decision per resource.

## 6.6.0

### Added

- `applicationPermissionSchema.heldByAccountRoles`: the owning account's roles whose members hold a key (ADR 0056). Set on a first-party application's keys, which are declared in code; empty for a key held through per-person grants.
- `APPLICATION_ROLE_ERROR_CODES.firstPartyRolesInCode` (`FIRST_PARTY_ROLES_IN_CODE`, 409): a Console declaration or grant on one of Oxy's own applications.

## 6.5.0

### Added

- `normalizeDomainName` and `DOMAIN_NAME_MAX_LENGTH` (client entry): the one domain rule `POST /identity/domains` and the domains screen share. Written without lookbehind, so it runs on Hermes.
- `SIGN_IN_IDENTIFIER_MAX_LENGTH` (254) and `SECOND_FACTOR_CODE_MAX_LENGTH` (16), the bounds `signInIdentifierSchema` and `secondFactorCodeSchema` already enforced, named so a field can carry them as `maxLength`.

## 6.4.0

### Added

- Holder-context evidence contracts (`holderContextEvidenceV1RequestSchema`/`ResponseSchema` and the client checks) for `POST /session/device/context-evidence-v1` (ADR 0053): identifiers and expiry only, no bearer or holder secret.

## 6.3.0

### Added

- Registered-account aggregate contracts for a first-party deployment: the batched registration request/response and the total snapshot (`total`, `exact`, `computedAt`, `maxAgeSeconds`, `stale`), with their limits.

## 6.2.0

### Added

- Versioned holder-proven active-context token request and response, with Zod-free client checks.

## 6.0.0

### Breaking

- Root schemas and public schema types use patched Zod 4.6.7. Client checks remain Zod-free and match its validation and error codes. Explicit contract checks preserve existing UTF-16 limits, minute timestamps, URL values and integer bounds; oversized bounded collections fail before element validation.
- Distinguish first-party authority without scopes from external scoped service, inference and agent authority.

### Added

- Typed resource introspection preserves service, API-key and human-session identity, original requester, effective account and live account permissions.
- First-party task and operation context contracts preserve requester provenance without storing user bearer tokens.

## 5.8.0

### Added

- `SUPERVISION_CHANGED_EVENT` (`supervision_changed`), from the root and
  `@oxy.so/contracts/client`: the token-free Socket.IO signal the API emits to
  `user:<accountId>` when that account's supervision state changes. It carries
  no payload; a client refetches `GET /safety/supervision`.

## 5.7.0

### Changed

- `ContentClaimTargetView.file.status` admits `lost`: a file whose bytes are gone
  for good (OxyHQ/oxy ADR 0043 D13). The row is kept and never served.

## 5.6.0

### Added

- `@oxy.so/contracts/client` exports `USER_PROFILE_COLORS`,
  `USER_PROFILE_COLOR_PRESETS` and `FREE_USER_PROFILE_COLOR_PRESETS`, so a client
  can offer exactly the colours the API will store (and who may wear which gated
  one) without importing the Zod root.

## 5.5.0

Oxy hosts communities.

### Added

- `isMemberOperatedKind(kind)`: a `channel` or a `community`, the kinds operated
  by their members alone. Neither can be acted as, so active membership is the
  whole right over one (a community's members are its moderators).

### Changed

- `community` is a child kind: `CHILD_ACCOUNT_KINDS` and `ChildAccountKind`
  include it, so `POST /accounts` creates one under the caller's tree, owned by
  the caller. The app it lives in forwards its members' posts (Mention, FEP-1b12).

## 5.4.0

### Added

- `sessionRevocation.ts`: the session-revocation feed oxy-api serves to Oxy
  backends. `OXY_SERVICE_EVENTS_NAMESPACE` (`/service-events`),
  `OXY_SESSION_REVOKED_EVENT`, `OXY_SERVICE_EVENTS_HEARTBEAT_EVENT`,
  `OXY_SERVICE_EVENTS_HEARTBEAT_MS` (5 s), `OXY_SERVICE_EVENTS_STALE_AFTER_MS`
  (12 s), `OXY_SERVICE_EVENTS_FORBIDDEN`, `oxySessionRevocationEventSchema`
  (`{ sessionId?, userId, at }`; without `sessionId`, every session of the
  account) and `oxyServiceEventsHeartbeatSchema`. Ids only.

## 5.3.0

One account-name policy, chosen by account kind.

### Added

- `community` account kind: a forum its members post into and that
  re-broadcasts them (an ActivityPub `Group`, such as a Lemmy or Mbin
  community). Recorded for federated communities; it is not a child kind, so
  `POST /accounts` cannot create one. Its actor nature is `operated`, it is
  neither a delegated subject nor a switch target, and it may carry categories.
  `ChildAccountKind` excludes it.
- `ACCOUNT_NAME_POLICY_BY_KIND` / `accountNamePolicyForKind`: `personal` is
  named by the person policy (`@oxy.so/core` `isValidDisplayName`); every other
  kind by the title policy.
- The title policy, defined once: `accountTitleSchema` (root) and
  `accountTitleCheck` (client), `isPlainTextTitle`,
  `ACCOUNT_TITLE_DISALLOWED_SOURCE` and `ACCOUNT_TITLE_MAX_LENGTH`.

### Changed

- `organizationNameSchema` / `organizationNameCheck` ARE the title policy, and
  `ORGANIZATION_NAME_MAX_LENGTH` is its cap; their message is now
  `Name must be plain text`.
- `createAccountRequestSchema` holds every child kind's `name.displayName` to
  the title policy. A project, bot or channel title may now hold up to 300
  characters (was 100) and may not hold `<`, `>` or control characters.

## 5.2.0

Additive: capability catalogue tools declare which actor types may execute them.

### Added

- `catalogToolActorsSchema`, `catalogToolAllowsActor` and `catalogToolActors`.

## 5.1.0

The account's email and password can be changed and removed (ADR 0030 D9).

### Added

- `emailChangeStartRequestSchema` / `EmailChangeStartRequest`
  (`POST /users/me/email/verify/start`), `emailSetRequestSchema` /
  `EmailSetRequest` (`PUT /users/me/email`) and
  `signInMethodRemoveRequestSchema` / `SignInMethodRemoveRequest`
  (`DELETE /users/me/email`, `DELETE /users/me/password`).
- `EMAIL_VERIFICATION_PURPOSES` gains `email_change`; `REAUTH_ACTIONS` gains
  `change_email`.
- `SIGN_IN_ERROR_CODES.lastSignInMethod`, `.passwordRequired` and
  `.emailUnchanged`.

### Changed

- `identityLinkCompleteRequestSchema` takes any `reauthProofSchema`: an account
  without an email confirms with its password.

### Removed

- `emailReauthProofSchema` / `EmailReauthProof`, replaced by
  `reauthProofSchema` / `ReauthProof`. Nothing outside this repository imported
  them, so this ships as a minor rather than forcing a contracts major on every
  dependent.

## 5.0.0

Breaking: removes the retired decisions, scoped-execution and Private Auto
contracts. Decisions are a grant operation of `kaana.ai/v1` and their schemas
are `@kaana.ai/contracts` (Kaana ADR 0002); nothing in the Oxy ecosystem imports
these from `@oxy.so/contracts` any more. The inference contract set
(`INFERENCE_CONTRACT_VERSION`) moves to 4.0.0.

### Removed

- `inference/decisions`: `decisionEffortSchema`, `decisionQuestionSchema`,
  `decisionInputSchema`, `decisionRequestSchema`, `decisionAnswerSchema`,
  `decisionResultSchema`, `decisionSuccessSchema`, `decisionFailureSchema`,
  `decisionInputBudget`, `decisionFitsGateway`, `decisionAnswersMatch` and the
  `Decision*` types.
- `inference/scopedExecution`: `SCOPED_EXECUTION_CONTRACT_VERSION`,
  `SCOPED_REQUEST_ENVELOPE_VERSION`, `scopedExecutionAudienceSchema`,
  `scopedExecutionSchema`, `canonicalScopedExecutionJson`,
  `ScopedExecutionAudience`, `ScopedExecution`, and the v3 envelope
  `scopedInferenceRequestSchema` / `ScopedInferenceRequest`.
- `inference/privateAutoExecution`: `PRIVATE_AUTO_*`, `privateAutoPrincipalSchema`,
  `privateAutoSourceApprovalSchema`, `privateAutoExecutionSchema`,
  `privateAutoInputSchema`, `privateAutoOperationId`, their types, and the v4
  envelope `privateAutoInferenceRequestSchema` / `PrivateAutoInferenceRequest`.
- The v2 envelope's `decisions` input format and its optional `scopedExecution`
  member, and `modelDeploymentSchema`'s optional `scopedExecution`.

### Changed

- `inferenceRequestSchema` refuses `client.apiFormat: "decisions"`: decisions
  never ride the Oxy envelope.

## 4.24.0

Additive only: no export removed. ADR 0044 (an application may confine its own
agent to its own surfaces) and ADR 0045 (an Oxy app proves which app it is with
an Oxy-signed app assertion).

### Added

- `APPLICATION_AGENT_AVAILABILITIES` (`anywhere` | `own_application`),
  `applicationAgentAvailabilitySchema`, `applicationAgentWriteSchema` /
  `ApplicationAgentWrite` and `applicationAgentSchema` / `ApplicationAgent`
  (ADR 0044): one of an application's agents and where it opens, written only
  by Oxy staff.
- `agentAvailabilitySchema` / `AgentAvailability`: the answer of
  `GET /capabilities/agent-availability/:agentAccountId`, `{ anywhere: true }`
  or `{ anywhere: false, applicationIds }` (at least one), matched against the
  request's verified app assertion.
- App assertions (ADR 0045), in `appAssertions.ts`: the registry declaration
  (`applicationRecognitionWriteSchema` / `ApplicationRecognitionWrite`,
  `applicationRecognitionSchema`, `applicationWebOriginSchema`,
  `isExactHttpsOrigin`, `androidPackageNameSchema`, `signingCertSha256Schema`,
  `appleTeamIdSchema`, `appleBundleIdSchema`), the exchange
  (`appAssertionChallengeRequestSchema` / `...ResponseSchema`,
  `appAttestKeyRequestSchema` / `...ResponseSchema`, `appAssertionRequestSchema`
  / `...ResponseSchema`) and the vocabulary `APP_ASSERTION_PLATFORMS`,
  `APP_ASSERTION_CHALLENGE_PURPOSES`, `APP_ASSERTION_ERROR_CODES`,
  `OXY_APP_ASSERTION_TYPE` (`OXY-APP+JWT`), `OXY_APP_ASSERTION_AUDIENCE`
  (`oxy-apps`), `OXY_APP_ASSERTION_HEADER` (`X-Oxy-App-Assertion`) and
  `OXY_APP_ASSERTION_TTL_SECONDS` (300).
- `@oxy.so/contracts/client`: the same constants and
  `appAssertionChallengeResponseCheck`, `appAttestKeyResponseCheck`,
  `appAssertionResponseCheck`.

## 4.22.0

Additive only: no export removed or changed.

### Added

- **Content claims** (ADR 0043 D10, the Oxy API's `POST /content-claims`):
  `contentClaimSubmissionSchema` — the public "Report content / rights
  claim" body the API parses and the Oxy website's form validates with
  (strict; every message a stable key under `contentClaim.errors.*`, listed in
  `CONTENT_CLAIM_VALIDATION_KEYS`); `CONTENT_CLAIM_KINDS`,
  `CLAIMANT_RELATIONSHIPS`, `CONTENT_CLAIM_LIMITS`, `CONTENT_CLAIM_STATES`,
  `OPEN_CONTENT_CLAIM_STATES`, `CLOSED_CONTENT_CLAIM_STATES`,
  `ERASURE_REQUEST_DEADLINE_DAYS`, `CONTENT_CLAIM_ERROR_CODES`
  (`CONTENT_CLAIM_INVALID`, `CONTENT_BLOCKED`), `isRightsClaim`,
  `isErasureRequest`; the staff review's vocabularies
  (`CONTENT_CLAIM_TARGET_RESOLUTIONS`, `CONTENT_CLAIM_TARGET_SOURCES`,
  `CONTENT_CLAIM_EVENT_ACTIONS`) and views (`ContentClaimSummaryView`,
  `ContentClaimDetailView`, `ContentClaimTargetView`, `ContentClaimEventView`,
  `ContentClaimListResponse`, `ContentClaimSubmissionResponse`,
  `ContentClaimSubmissionError`). The constants and the two predicates are
  also on `@oxy.so/contracts/client`.
- **The owner's counter-notice** (ADR 0043 D10, the Oxy API's
  `POST /content-claims/counter-notices`; 17 U.S.C. § 512(g)(3)):
  `contentClaimCounterNoticeSchema` (strict; the claim by `reference`,
  `claimId` or `fileIds`; the subscriber's name, address, phone and email; the
  material and where it appeared; the owner's explanation; the four affirmed
  `statements`; the signature — every message a key under
  `contentClaim.counterNotice.errors.*`, listed in
  `CONTENT_CLAIM_COUNTER_NOTICE_VALIDATION_KEYS`), `ContentClaimCounterNotice`,
  `ContentClaimCounterNoticeResponse`, `ContentClaimCounterNoticeError`, and
  `ContentClaimCounterNoticeView` on `ContentClaimDetailView.counterNotices`.
  `COUNTER_NOTICE_STATEMENTS` (the exact wording the form shows) and
  `COUNTER_NOTICE_STATEMENT_VERSION`, `CONTENT_CLAIM_COUNTER_NOTICE_LIMITS`,
  `CONTENT_CLAIM_REFERENCE_PATTERN`, the event action
  `counter_notice_submitted` and three error codes
  (`CONTENT_CLAIM_COUNTER_NOTICE_INVALID`, `…_AMBIGUOUS`, `…_EXISTS`) — the
  constants also on `@oxy.so/contracts/client`.

## 4.21.0

Additive only: no export removed.

### Added

- Supervised personal policy (ADR 0041), in `safety.ts`: the supervision
  management contracts (`supervisionStateSchema`, `supervisionInvitationSchema`,
  `supervisionContactsResponseSchema`, the invite/accept/contact/review inputs),
  the consumer-service decision contracts (`safetyRequesterSchema`,
  `safetyDecisionSchema`, profile/message/delivery/contact/content access and
  their batches, `messagingSessions*`, `publicationPolic{y,ies}*`), purchase
  approvals (`purchaseEffectsSchema`, `purchaseApprovalSchema`,
  `purchaseApprovalListSchema`, `reservePurchaseSchema`, `confirmPurchaseSchema`,
  `cancelPurchaseSchema`, `purchaseReviewInputSchema`), the minimal selectors
  (`safetyPeople*`, `safetyOrganizations*`), `safetySession*`, and the
  vocabularies `SUPERVISED_ACTIONS`, `SAFETY_POLICY_VERSION`,
  `SUPERVISION_CONSENT_VERSION`, `SUPERVISION_STATUSES`,
  `SUPERVISION_INVITATION_STATUSES`, `PURCHASE_APPROVAL_STATUSES`,
  `SAFETY_DECISION_REASONS`, `CONTENT_CLASSIFICATIONS`, `SAFETY_ERROR_CODES`.
- `@oxy.so/contracts/client`: Zod-free checks for the browser half
  (`supervisionStateCheck`, `supervisionInvitationCheck`,
  `supervisionContactsResponseCheck`, `supervision{Invite,Accept,Contact,Review}InputCheck`,
  `safetyPeople{Input,Response}Check`, `safetyOrganizations{Input,Response}Check`,
  `purchaseApprovalCheck`, `purchaseApprovalListCheck`,
  `purchaseReviewInputCheck`), and `transform` in `check.ts`.
- `serviceTokenScopesSchema` / `serviceTokenOptionsSchema` /
  `ServiceTokenOptions`: an exact, normalized subset of a service grant.
- `REAUTH_ACTIONS` gains `supervision` and `supervision_purchase`.

## 4.20.0

Additive only: no export removed. ADR 0042 (agent requester ceilings) and Alia
ADR 0020 (every agent is the same agent).

### Added

- `agentRequesterCeilingWriteSchema` / `AgentRequesterCeilingWrite` and
  `agentRequesterCeilingSchema` / `AgentRequesterCeiling`: what an agent may do
  in one app for whoever uses it, published by an operator of its bot. Its
  autonomy is one of `AGENT_REQUESTER_CEILING_AUTONOMY` (`read_only` |
  `autonomous`, Alia's "Ver" / "Ver y actuar").
- `capabilityTicketClaimsSchema.ceilingId` and `policyDecisionSchema.ceilingId`.
  A ticket carries a grant or a ceiling, never both, and a ceiling only for an
  `agent` actor on the requester's own authority (`ownerAccountId ===
  requesterAccountId`) at an account root.
- `appCapabilityCatalogSchema.features` (`catalogFeatureSchema` /
  `CatalogFeature`): a feature an agent may gate on, answered by an
  internal-only read `checkTool` and optionally spent by an internal-only,
  idempotency-required `consumeTool`.
- `appCapabilityCatalogSchema.internalTransport` (`CATALOG_INTERNAL_TRANSPORTS`:
  `http` | `mcp`): how a coordinator reaches the catalogue's internal tools.
## 4.19.0

Additive only: no export removed or changed in the root entry.

### Added

- **Application roles** (`applicationRoles.ts`): the wire contract for the
  permissions an application declares about its own users and the grants of
  them to Oxy users. `APPLICATION_PERMISSION_KEY_PATTERN_SOURCE` /
  `APPLICATION_PERMISSION_KEY_PATTERN` / `isApplicationPermissionKey` (2-4
  dot-separated lowercase segments, at most 64 characters, never a colon, so a
  key cannot collide with an Oxy permission or scope), the request schemas
  (`declareApplicationPermissionsRequestSchema`,
  `createApplicationRoleGrantRequestSchema`,
  `revokeApplicationRoleGrantRequestSchema`,
  `listApplicationRoleGrantsQuerySchema`), the response schemas
  (`applicationPermissionSchema`, `applicationPermissionListSchema`,
  `declareApplicationPermissionsResponseSchema`, `applicationRoleGrantSchema`,
  `applicationRoleGrantListSchema`, `applicationRolesMeSchema`), their types,
  the limits, and `APPLICATION_ROLE_ERROR_CODES`. Root entry only; nothing is
  added to `@oxy.so/contracts/client`.

## 4.18.0

Additive only: no export removed.

### Added

- `accountAccess.ts`, the wire contract of
  `GET /internal/accounts/:accountId/access/:userId`:
  `accountAccessVerdictSchema` / `AccountAccessVerdict`
  (`{ accountId, kind, access }`), `accountAccessGrantSchema` /
  `AccountAccessGrant` (`{ role, permissions, status: 'active', source }`),
  `ACCOUNT_ACCESS_SOURCES` / `accountAccessSourceSchema` / `AccountAccessSource`
  (`self` | `direct` | `inherited`), and `ACCOUNTS_MEMBERSHIP_READ_SCOPE`
  (`accounts:membership:read`, privileged). `role` and `permissions` are open
  strings so an older consumer keeps reading new ones.

## 4.17.0

Additive only: no export removed or changed in the root entry.

### Added

- **`@oxy.so/contracts/client`** — the contracts without Zod, for client
  bundles. Structural checks (`*Check`) for the responses and requests the SDK
  validates, used through `checkContract(check, value)` (the twin of
  `safeParseContract`) and `parseContract(check, value)` (the twin of a schema's
  `.parse()`, throwing `ContractCheckError` whose `issues[0]` has Zod's
  `code`/`path`/`message`), plus the constants and pure helpers clients use
  (account kinds and categories, sign-in and username policy, identity proof
  and link formats, organization vocabularies, `isLoopbackOrigin`, …). Zod's
  runtime (~120 KB, evaluated at startup) is no longer needed to answer "does
  this response have its contract's shape".
- Every check is tied to its schema's type at compile time (`exact<T>()`) and
  to its behaviour by `clientChecks.parity.test.ts`: same verdict, same output
  (unknown keys stripped/kept/refused, strings trimmed) and the same first
  issue (path, code, message) as Zod over thousands of generated inputs.
  `clientEntryGraph.test.ts` keeps the entry free of any package import.
- Type aliases for schemas that had none: `AgentChallengeRequest`,
  `AgentVerifyRequest`, `ExecuteAgentKeyOperation`,
  `AgentKeyOperationChallenge`, `AgentKeyOperationResult`,
  `AgentKeyListResponse`, `OrganizationClaimList`,
  `OrganizationImportBatchResult`, `OrganizationExternal`,
  `OrganizationExternalResolution`, `OrganizationCurationResult`,
  `ProductSubscriptionsResponse`, `SubscriptionCreditGrantsResponse`,
  `CancelProductSubscription`.

### Changed (internal)

- The Zod-free constants and helpers of `accountEmail`, `accountGraph`,
  `agentKeys`, `deviceSession`, `identityLink`, `identityProof`,
  `organizations`, `reputation`, `signIn` and `username` live under
  `src/client/` and are re-exported from their old modules, so the root entry
  exports the same 843 names with the same values.

## 4.16.0

One email may hold several accounts (ADR 0040). Additive only: no export
removed. (4.15.0 is #1721's.)

### Added

- `EMAIL_ACCOUNTS_MAX` (20) and `EMAIL_SIGNIN_CHOICE_TTL_MS` (5 minutes).
- `EmailSignInChooseAccount` / `emailSignInChooseAccountSchema`: what
  `POST /auth/signin/email/confirm` and `/collect` answer when the email holds
  several accounts, with `EmailSignInAccountOption` /
  `emailSignInAccountOptionSchema` for each; `EmailSignInStepResult`;
  `isEmailSignInChooseAccount`.
- `emailSignInChooseRequestSchema` / `EmailSignInChooseRequest`:
  `POST /auth/signin/email/choose`.
- `SIGN_IN_ERROR_CODES.emailAccountsFull` (`EMAIL_ACCOUNTS_FULL`).

### Changed

- `isSecondFactorRequired` also accepts an `EmailSignInStepResult`.

### Added — inference contract set **3.9.0** (a closed enum gains a member)

- `USAGE_UNITS` gains `input_transcription_milliseconds`: milliseconds of a
  realtime session's input audio transcribed by the deployment's own
  transcription model, billed apart from the session model. Mirrors
  `@kaana.ai/contracts` 4.1.0 (Alia ADR 0017), so Oxy's ledger can price and
  settle the unit Kaana now reports.

## 4.13.0

Additive only: no export removed.

### Added

- `avatarCharacter.ts`: the 3D avatar character of a `bot` account, one
  definition for the API and every client. `AvatarCharacter`,
  `avatarCharacterSchema` (strict, shape-only: the vocabulary stays Bloom's),
  `parseAvatarCharacter`, `avatarCharacterFor(seed)` (the generator that picks a
  stable look from a handle, with `AVATAR_PICKABLE_SHAPES` and
  `AVATAR_PICKABLE_COLORS`) and `AVATAR_EYE_SPACING`.
- `createAccountRequestSchema`: an optional `character`, refused on any kind but
  `bot`. A bot created without one is given `avatarCharacterFor(username)`.
- `userResponseSchema` and `recommendationItemSchema`: an optional `character`,
  present only for `kind: 'bot'`.

## 4.12.0

Inference contract set **3.8.0** (from 3.5.0; 3.6.0 and 3.7.0 remain the
separately negotiated scoped and private Auto sets). Additive only: no export
removed, no `schemaVersion` moved (ADR 0038).

### Added

- `inferenceFundingTierSchema` (`free`, `credit`, `paid`) and its type
  `InferenceFundingTier`: the economic tier of provider capacity, in the order
  Kaana spends it.
- `authorizedRouteSchema`: an optional `maxFundingTier`, the dearest tier the
  data plane may spend on that route. Refused beside a
  `customerProviderCredential`.
- `normalizedUsageReportSchema`: an optional `fundingTier`, the tier of the
  platform key that served.

## 4.11.0

### Added

- Delivery of a sent message (`email/messages.ts`): `EMAIL_DELIVERY_STATES`
  (`sending`, `retrying`, `sent`, `failed`), `EMAIL_DELIVERY_ERROR_CODES`,
  `emailMessageDeliverySchema`, and an optional `delivery` on
  `emailMessageSchema` — absent on received mail. An unknown `errorCode` reads
  as `null` and an unreadable `delivery` as absent, so a newer server never
  makes an older client drop the message.

## Unreleased (MINOR — additive; release coordinated with #1519 I04/I07)

### Added

- Account subject contract (`accountSubject.ts`, #1520): `accountKindActorNature`
  / `accountKindActsAsItself` (a bot is its own actor, `'agent'`),
  `KIND_INDEPENDENT_ACCOUNT_DIMENSIONS`, `accountActorChainSchema` /
  `accountActorChainFromSession` (effective account, actor, `delegated`),
  `financialEffectAttributionSchema` / `attributeFinancialEffect` (a debit or
  credit belongs to the effective account, never the operator).
  `isOperatorSwitchTargetKind` and `isDelegatedActAsEligibleKind` are unchanged.

## 4.7.0

Inference contract set **3.5.0** (from 3.4.0): typed, non-streaming decisions.
Additive only: no export removed, no existing shape's `schemaVersion` moved. A
3.4 consumer refuses the new `decisions` members, which the MINOR announces.

### Added

- Decisions: `decisionRequestSchema` / `decisionInputSchema` /
  `decisionQuestionSchema` (choice 2..255 options, score 2..10 levels, noul),
  `decisionEffortSchema`, `decisionAnswerSchema` (Choice/Score carry the
  provider's actual `reply` and `confidence`; Noul has only `probability`),
  `decisionResultSchema` (signed hop, schemaVersion 1),
  `decisionSuccessSchema` (public, schemaVersion 1), `decisionFailureSchema`
  (schemaVersion 1; optional measured `usage`, never `completed`),
  `decisionAnswersMatch`, `decisionInputBudget` (serialized UTF-8 bound:
  total <= 64000, per-question context <= 32000) and `decisionFitsGateway`
  (gateway total <= 32000).
- The `decisions` API format (catalogue capabilities and the envelope's
  `client.apiFormat`) and the envelope input `{ format: 'decisions' }`, which
  must be non-streaming and bound to the signed decisions route.
- Catalogue invocation helpers from #1497: `matchCatalogInvocation`,
  `resolveCatalogInvocation`, `catalogInvocationPathParameters`,
  `catalogInvocationsOverlap`, `catalogInvocationTemplatesEquivalent`,
  `findOverlappingCatalogInvocations`.

## 4.6.0

Inference contract set **3.4.0** (from 3.3.0): power levels, per-app allowed
routing profiles, and same-model failover on by default. Every change is
additive or loosens a refinement; no shape's `schemaVersion` moved. A 3.3
consumer refuses the new members and fields, which is what the MINOR bump
announces.

### Added

- `powerLevelSchema` (`auto`, `instant`, `medium`, `high`, `xhigh`, `pro`,
  `ultra`) and `modelPowerClassSchema` (`instant`, `medium`, `high`, `pro`,
  `ultra`), with `PowerLevel` and `ModelPowerClass` types.
- `routingProfileSchema.powerLevel` and `.reasoningEffort` (both optional): a
  profile that is a power level, and the effort it requests when a request
  names none.
- `modelCatalogueEntrySchema.powerClass` (optional): the model's reviewed class.
- `routingPolicySchema.allowedRoutingProfileIds` (default `[]`, unrestricted),
  refined so the default profile must be on a non-empty list and no id repeats.
- `effectiveSameModelDeployment(fallback)`: the one reading of the fallback
  block's same-model switch.

### Changed

- `routingFallbackPolicySchema.sameModelDeployment` is now OPTIONAL; absent
  means on unless `disabled`. An explicit `false` still opts out, and an
  explicit `true` with `disabled` is still refused.

## 4.5.0

Inference contract set **3.3.0** (from 3.2.0): session wall-clock metering for
realtime providers that bill a session's duration (OxyHQ/Kaana#90). Additive; no
shape's `schemaVersion` moved. A 3.2 consumer refuses the new unit, which is what
the MINOR bump announces.

### Added

- `USAGE_UNITS` gains `session_milliseconds`: wall-clock milliseconds a realtime
  session was open with the upstream provider; reported only by a provider that
  bills session time, and never together with a per-audio reading of the same
  span. xAI's Voice Agent API bills a `server_vad` session for its whole
  duration ($0.08/min) rather than for the audio sent and received; that clock
  is not `audio_input_milliseconds`, and reporting it there would misdescribe the
  charge. `money.ts` states the rule. oxy-api migration
  `0127_session_milliseconds_unit` adds the ledger columns.

## 4.4.0

Inference contract set **3.2.0** (from 3.1.0): audio chat, audio-token metering,
capability-declared request shapes and realtime sessions (OxyHQ/Kaana#90). Every
change is additive; no shape's `schemaVersion` moved. A 3.1 consumer refuses the
new members and fields, which is what the MINOR bump announces.

### Added

- `USAGE_UNITS` gains `audio_input_tokens`, `cached_audio_input_tokens` and
  `audio_output_tokens` — siblings of the text-token units under the partition
  rule, never inside them. `money.ts` states the subtraction a data plane applies
  to an OpenAI-style report. oxy-api migration `0124_audio_token_units` adds the
  ledger columns.
- `inferenceApiFormatSchema`: the public dialects, named. `clientRequestMetadataSchema.apiFormat`
  now references it (same members, same wire bytes).
- `inferenceAudioOutputParametersSchema` and the envelope's optional
  `audioOutput` (`{ voice, format }`): spoken output from a conversational model
  (`gpt-audio-*`). Refined to `chat_completions`, `audio` modality and a
  messages input; a streamed request must ask for `pcm`.
- `inferenceStreamDeltaEventSchema.channel` gains `output_audio_transcript`.
- `modelCapabilitiesSchema.apiFormats` (optional; absent means undeclared, never
  "every format") and `.realtime` (`modelRealtimeCapabilitiesSchema`:
  `transports`, `sessionKinds`), with `realtimeSessionKindSchema`
  (`conversation` | `transcription` | `translation`) and
  `realtimeSessionTransportSchema` (`websocket`).
- `inference/realtime`: the realtime session family. `realtimeSessionRequestSchema`
  (the signed first frame: model, kind, transport, config, limits, authorized
  `same_model` routes), eleven client commands (`realtimeClientCommandSchema`),
  twenty-two server events (`realtimeServerEventSchema`), their embedded config,
  item and content shapes, and the bounds `MAX_REALTIME_AUDIO_FRAME_BASE64_LENGTH`,
  `MAX_REALTIME_SESSION_DURATION_MS`, `MAX_REALTIME_SESSION_AUDIO_BYTES`,
  `MAX_REALTIME_RESUME_WINDOW_MS`. The module header states the framing,
  at-most-once command, reconnect and settlement rules.

## 4.3.0

### Added

- `stickers`: the wire contract of Oxy's shared sticker catalogue (`/stickers`).
  `stickerSchema`, `stickerFileSchema`, `stickerPackSummarySchema`,
  `stickerPackSchema`, `installedStickerPackSchema`, `stickerRefSchema` (how an
  app stores or sends a sticker), the resolve, reorder and staff request
  schemas, and the limits every uploaded animation is held to
  (`STICKER_CANVAS_SIZES`, `STICKER_MAX_DURATION_MS`, …).

## 4.2.0

### Added

- `recommendationItemSchema.color`: the recommended account's accent colour,
  as every profile serializer already returns it. A client drawing a row of
  recommendations no longer has to fetch each person again to get it.

## 4.1.0

### Added

- `email/messages`: the wire contract of the Inbox read API — the JSON a client
  receives from `/email/*`. `emailMessageSchema`, `emailAttachmentSchema`,
  `emailMessageAddressSchema`, `emailMessageFlagsSchema`, `emailMessageCardSchema`,
  `emailMessageHighlightSchema`, `emailMailboxSchema`, `emailUserLabelSchema`,
  `emailSystemLabelSchema`, `emailLabelSchema`, `emailFilterConditionSchema`,
  `emailFilterActionSchema`, `emailFilterSchema`, `emailBundleSchema`,
  `emailBundledInboxSchema`, `emailContactSchema`, `emailOutboxSchema`, their
  `*Wire` types, and the vocabularies `MESSAGE_CARD_TYPES`,
  `EMAIL_FILTER_CONDITION_FIELDS`, `EMAIL_FILTER_CONDITION_OPERATORS`,
  `EMAIL_FILTER_ACTION_TYPES`, `EMAIL_OUTBOX_STATUSES`. oxy-api asserts its DTOs
  serialise to exactly these shapes. Nullable columns are `null`, never absent:
  an attachment without a Content-ID has `contentId: null`, a contact without a
  company has `company: null`. A client that parsed with its own stricter copy
  silently dropped such messages from the inbox.
- `rfcMessageIdSchema` / `RFC_MESSAGE_ID_PATTERN`: one RFC 5322 `<id@host>`.
  `In-Reply-To` and `References` of a sent reply must be these; a database row
  id is refused.

## 4.0.0

### Changed (breaking)

- The external-identity `protocol` enum admits `'instagram-graph'` (Meta Graph
  API Business Discovery, a fallback transport for Business/Creator Instagram
  accounts) in both `externalIdentityReferenceSchema` and
  `resolveExternalIdentityRequestSchema`. Breaking for parsers: a consumer on
  3.x that parses a resolve or lookup response carrying a Graph-backed source
  rejects it, so upgrade before oxy-api enables the Graph fallback.

### Added

- `externalIdentityProtocolSchema` and `ExternalIdentityProtocol`, the single
  source for that enum.

## 3.0.0

Passkeys are removed from Oxy (ADR 0030): an account signs in with an email
code or link, an optional password and an optional authenticator, or with
Commons.

Reputation without human control: rules are code, and no person — Oxy staff
included — can award, reverse, void, recalculate or re-price anyone's
reputation, or read more of it than its subject allows.

### Removed

- `webauthn.ts` and every export from it: `webauthnRegisterOptionsRequestSchema`,
  `webauthnLoginOptionsRequestSchema`, `webauthnRegisterVerifyRequestSchema`,
  `webauthnLoginVerifyRequestSchema`, `webauthnCredentialIdSchema`,
  `webauthnAssertionResponseSchema` and their types
  (`WebauthnRegisterOptionsRequest`, `WebauthnLoginOptionsRequest`,
  `WebauthnRegisterVerifyRequest`, `WebauthnLoginVerifyRequest`,
  `WebauthnAssertionResponse`).
- `identityLinkOptionsRequestSchema` / `IdentityLinkOptionsRequest` (the
  passkey assertion options of a Commons link).
- The email `recovery` purpose: `EMAIL_VERIFICATION_PURPOSES` is
  `['signup', 'signin', 'reauth']`; `emailVerificationStartRequestSchema` is
  the sign-up request `{ purpose: 'signup', email }` only. Getting back into an
  account is an email sign-in.
- `emailVerificationConfirmRequestSchema.totpCode` and
  `EmailVerificationConfirmResponse.username` (both recovery-only): the
  response is `{ ticket, expiresAt }`.
- `AuthMethodEntry` is the identity key only: `type` is `'identity'`, and
  `credentialId`/`name` are gone.
- **Breaking:** disputes — `REPUTATION_DISPUTE_STATUSES`,
  `reputationDisputeStatusSchema`, `ReputationDisputeStatus`,
  `ReputationDispute`/`reputationDisputeSchema`,
  `CreateReputationDisputeInput`/`createReputationDisputeSchema`,
  `ResolveReputationDisputeInput`/`resolveReputationDisputeSchema`.
- **Breaking:** the staff write bodies — `UpsertReputationRuleInput`,
  `UpsertReputationRuleRequest`, `upsertReputationRuleSchema`,
  `ReverseReputationTransactionInput`, `reverseReputationTransactionSchema`,
  `ReverseReputationTransactionResult`, `reverseReputationTransactionResultSchema`.
- **Breaking:** the `disputed` and `voided` transaction statuses
  (`REPUTATION_TRANSACTION_STATUSES` is `active`, `reversed`).
- **Breaking:** `ReputationRule.id` and `ReputationRule.isEnabled`: a rule is
  keyed by `actionType` and lives in Oxy's code.

### Added

- `ReputationRulesResponse`/`reputationRulesResponseSchema` —
  `GET /reputation/rules` is `{ version, rules }`.

## 2.4.0

Signing in without a passkey (email code or link, password, authenticator).

### Added

- `signIn.ts`: `emailSignInStartRequestSchema`/`ResponseSchema`,
  `emailSignInConfirmRequestSchema`, `emailSignInCollectRequestSchema`,
  `emailSignInLinkRequestSchema`/`ResponseSchema`, `emailSignInPendingSchema`,
  `passwordSignInRequestSchema`, `secondFactorSignInRequestSchema`,
  `secondFactorRequiredSchema`, `signUpRequestSchema`, `reauthProofSchema`,
  `emailReauthProofSchema`, `passwordSetRequestSchema`, `signInMethodsSchema`,
  `totpEnrollResponseSchema`, `totpConfirmRequestSchema`,
  `totpReauthRequestSchema`, `totpBackupCodesResponseSchema`,
  `isSecondFactorRequired`, `SIGN_IN_ERROR_CODES`, the constants
  (`EMAIL_SIGNIN_LINK_TTL_MS`, `SIGNIN_SECOND_FACTOR_TTL_MS`,
  `SIGNIN_SECOND_FACTOR_MAX_ATTEMPTS`, `PASSWORD_MIN_LENGTH`,
  `PASSWORD_MAX_LENGTH`, `TOTP_DIGITS`, `TOTP_PERIOD_SECONDS`,
  `TOTP_BACKUP_CODE_COUNT`) and their types.
- `EMAIL_VERIFICATION_PURPOSES` gains `signin` and `reauth`.
- `REAUTH_ACTIONS` and `reauthEmailStartRequestSchema` (`{ action }`): a
  re-verification code confirms only the change it was asked for.
- `emailVerificationConfirmRequestSchema.totpCode`: a recovery of an account
  with an authenticator needs its code too.

### Changed

- `identityLinkCompleteRequestSchema` is `{ reauth }` only (an emailed code,
  plus the authenticator's): a passkey assertion no longer confirms a link.
- `emailSignInCodeSchema` / `normalizeEmailSignInCode`,
  `EMAIL_SIGNIN_LONG_CODE_ALPHABET`, `EMAIL_SIGNIN_LONG_CODE_LENGTH`: a sign-in
  code is 6 digits, or — for an account whose codes were guessed at too often
  today — 10 characters of Crockford base32 without look-alikes
  (`XXXXX-XXXXX`). UIs must accept both in one field; the start response is the
  same either way.
- `emailSignInStartResponseSchema.retryLater`: set only for a request that
  proved a device the account is already on, when no email could be sent.

## 2.3.0

The browser bridge (ADR 0029 D2).

### Added

- `deviceProofSchema` (`{ deviceId, deviceSecret }`),
  `deviceRegisterResponseSchema`, `deviceJoinCodeRequestSchema` (PKCE S256
  only), `deviceJoinCodeResponseSchema`, `deviceJoinRequestSchema` (an RFC 7636
  verifier), `deviceJoinResponseSchema` and their types.
- `webauthnLoginVerifyRequestSchema.device` and
  `webauthnRegisterVerifyRequestSchema.device`: an optional proof of the device
  the new session joins.

## 2.2.0

Web accounts are a username, a passkey and a recovery email (ADR 0029 D3).

### Added

- `accountEmail`: the recovery email of a passkey account (ADR 0029 D3) —
  `emailVerificationStartRequestSchema` (`signup` with `email`, `recovery` with
  `identifier`), `emailVerificationConfirmRequestSchema` (6 digits),
  their response schemas, `emailAddressSchema` (trimmed, lowercase),
  `emailTicketSchema`, `EMAIL_CODE_LENGTH`, `EMAIL_CODE_TTL_MS`,
  `EMAIL_CODE_MAX_ATTEMPTS`, `EMAIL_TICKET_TTL_MS`,
  `EMAIL_VERIFICATION_PURPOSES` and `EMAIL_VERIFICATION_ERROR_CODES`.
- `webauthnRegisterOptionsRequestSchema.recoveryTicket`;
  `webauthnRegisterVerifyRequestSchema.email`, `.emailTicket` and
  `.recoveryTicket`.
- `webauthnCredentialIdSchema` and `webauthnAssertionResponseSchema` (with
  `WebauthnAssertionResponse`) now live in `webauthn`.
- `identityLink`: linking Commons to a passkey account from two devices —
  `IDENTITY_LINK_STATUSES`, `IDENTITY_LINK_QR_PREFIX`,
  `buildIdentityLinkQrPayload` / `parseIdentityLinkQrPayload`
  (`oxycommons://link?id=…&c=…`), `identityLinkIdSchema`,
  `identityLinkCreateResponseSchema`, `identityLinkStateSchema`,
  `identityLinkProofRequestSchema`, `identityLinkOptionsRequestSchema`,
  `identityLinkCompleteRequestSchema` and their types.

### Changed

- `IdentityRootStatus` is `{ rootLinked, recoveryEmail }`.
- `IDENTITY_PROOF_ACTIONS` is `{ link: 'link_identity' }`: the only root proof
  left is linking Commons to a passkey account.

### Removed

- The web identity carrier and its move: `webIdentityCarrier`
  (`WEB_IDENTITY_ENVELOPE_VERSION`, every `webIdentity*` schema and type),
  `identityRecovery` (`IDENTITY_RECOVERY_TTL_MS`, `identityRecovery*`) and
  `identityMove` (`IDENTITY_MOVE_*`, `identityMove*`, `buildMove*`).
- `webauthnRegisterVerifyRequestSchema.identity` (the sign-up enrollment).
- The proof actions `web_envelope_*`, `enroll_identity`,
  `recover_account_start`, `recover_account_complete`, `identity_move_seal`, and
  the error codes `IDENTITY_ENVELOPE_REVISION_CONFLICT`, `IDENTITY_NO_ROOT`,
  `IDENTITY_LAST_WEB_HOLDER`, `IDENTITY_ENROLLMENT_REQUIRED`,
  `IDENTITY_ENROLLMENT_INVALID`, `IDENTITY_RECOVERY_FAILED`.

## 2.1.0

### Added

- `federationInstanceFetch`: `instanceFetchSignRequestSchema` (`{ url }`,
  strict — no signing string, no method) and `instanceFetchSignResponseSchema`
  (`{ keyId, headers: { Host, Date, Signature } }`) for
  `POST /federation/instance-fetch/sign`, where Oxy's instance actor signs one
  ActivityPub GET for a service holding `federation:instance-fetch`.
  `INSTANCE_FETCH_MAX_URL_LENGTH` (2048).
- `linkedAccounts`: `LINKED_ACCOUNT_START_ERROR_REASONS` —
  `instance_invalid | instance_unreachable | handle_unresolvable |
  provider_rejected | provider_unavailable` — with
  `linkedAccountStartErrorReasonSchema` and
  `linkedAccountStartErrorDetailsSchema` (`{ reason }`): the `details` of a
  400 from `POST /linked-accounts/:network/start`, so a client can tell "check
  what you typed" from "the other network refused Oxy".

## 2.0.0

### Removed

- `browserHub`: `BROWSER_HUB_COOKIE_NAME`, `BROWSER_HUB_COOKIE_ATTRIBUTES`,
  `BROWSER_HUB_HANDLE_TTL_MS` and every `browserHub*` / `hub*` schema and type.
  The browser DeviceSession hub was never deployed and is deleted (ADR 0003
  superseded); no origin holds a cookie.

## 1.5.0

### Added

- `linkedAccounts`: the wire contract of `/linked-accounts` —
  `LINKED_ACCOUNT_NETWORKS` (`activitypub | atproto`),
  `startLinkedAccountRequestSchema` (`clientId` and `returnTo` required) /
  `startLinkedAccountResponseSchema`, `completeLinkedAccountRequestSchema`
  (`{ code }`) / `completeLinkedAccountResponseSchema`,
  `linkedAccountSchema`, `linkedAccountListResponseSchema`, the service read's
  `serviceLinkedAccountSchema` / `serviceLinkedAccountListResponseSchema`
  (adds `federatedUserId`), and `LINKED_ACCOUNT_CALLBACK_ERRORS`. Every
  response schema is strict and has no field a third-party token could occupy.
- `notifications`: `OXY_NOTIFICATION_TYPES` (gains `system`),
  `OXY_NOTIFICATION_ENTITY_TYPES` (gains `app`, valid only for `system`), and
  `createOxyNotificationRequestSchema`. A `system` notification requires
  `title` and `message`, may carry a `url`, and names the recipient as its
  actor; `url` and `entityType: 'app'` are refused on every other type.

## 1.4.0

### Added

- `inferenceReasoningSchema` (`{ effort }`, strict) and `reasoningEffortSchema`
  (`low | medium | high`). `inferenceRequestSchema` gains an optional
  `reasoning`; the envelope stays at wire `schemaVersion: 2` because the field
  is optional. Types `InferenceReasoning`, `ReasoningEffort`.
- `modelCapabilitiesSchema.reasoningEfforts` (defaults to `[]`) beside the
  existing `reasoning` boolean, which is kept for compatibility.
- `modelCatalogueEntrySchema.releasedAt` (optional ISO timestamp): the date the
  upstream provider reports it published the model.
- `INFERENCE_CONTRACT_VERSION` is `3.1.0`. MINOR, because the strict
  capabilities leaf now carries a key an older consumer refuses.

## 1.3.0

(These notes sat under "Unreleased"; no `src/` change landed between the 1.3.0
release commit and 1.4.0, so they shipped in 1.3.0.)

### Added

- `identityProof`: `buildIdentityProofMessage`, `canonicalJson`,
  `identityProofSchema`, proof-challenge request/response schemas,
  `IDENTITY_PROOF_ACTIONS` and the stable `IDENTITY_ERROR_CODES` (ADR 0024 D7).
- Web identity envelope (one scheme, `version: 2`): `WEB_IDENTITY_SECRET_KINDS`,
  required wrap `rpId`, `verifiedAt`, holder metadata and readiness facts on the
  envelope response, proof fields on every envelope write,
  `webauthnAssertionResponseSchema`, and the sign-up `identity` enrollment on
  `webauthnRegisterVerifyRequestSchema`.
- Identity move: commitment create request, reveal request, seal request with an
  `identity_move_seal` root proof, `initiatorCommitment`/`initiatorCommitmentNonce`
  on the state (initiator key `null` until revealed), `{ signature }` receipt,
  12–24-word ciphertext lengths, and the canonical commitment/SAS/digest/seal/
  receipt builders.

### Removed

- **Breaking:** `devicePairing` schemas; the version-1 web identity envelope and
  unscoped wraps; identity move `protocolVersion`, `receiptTimestamp` and the
  version-1 create/receipt shapes; `IDENTITY_ERROR_CODES.rootNotUnlinkable`.

## 0.41.0

### Changed

- Replaced the Alia-specific `internal_alia` availability member with
  `platform_internal`. The new name is an Oxy application audience: reviewed
  routes are visible to staff-classified `first_party`, `internal` and `system`
  applications, never to third-party applications or plain users.
- `modelDeploymentSchema` advances from wire `schemaVersion: 1` to `2`, and
  `modelCatalogueEntrySchema` from `2` to `3`. The contract-set handshake is
  `3.0.0`; older consumers fail on the version instead of silently assigning the
  new commercial boundary its retired Alia-only meaning.

## 0.40.0

### Added

- `routingProfileIdSchema` is the shared opaque-ID bound used by catalogue
  projections and Oxy's exact product-routing selector. It applies only length
  bounds and never trims, case-folds, parses, or otherwise substitutes an ID.
- Signed inference requests and canonical routing-policy snapshots now carry
  only `{ kind: "routing_profile_id", routingProfileId }`. The former slug arm
  is removed from the cross-service boundary. Consequently
  `inferenceRequestSchema` and `routingPolicySchema` advance to wire
  `schemaVersion: 2`; the contract-set version is `2.0.0`. Oxy may still accept
  the deprecated public `routingProfile` request field, but must resolve it to
  one exact profile PK before constructing either canonical shape.

## 0.36.0

### Added

- Canonical contracts for actors, resources, delegation grants,
  automations, capability tickets, app capability catalogs and correlated
  audit events.
- A typed email-agent context that carries the effective mailbox and account
  instead of relying on prompt conventions.

## 0.29.0

### `safeErrorTextSchema`: redacting against the old pattern could make a leak worse

**Read this if you produce inference error text.** The credential pattern was
bearer-shaped — it matched markers (`authorization:`, `api_key=`, `sk-…`) and
nothing about the value beside them. An upstream echoing a request header sends
`{x-api-key: <the key>}`; the pattern matched `api-key`, so a producer redacting
the SPAN it matched emitted `{x-[redacted] <the key>}`, which no longer matched
and was therefore **accepted**. The unredacted string was refused and the
redacted one was not, and both carried the key. Measured by the second outside
implementation of this contract (OxyHQ/Kaana#3), not theorised.

The refinement now checks four independent signals, so removing one does not
clear a string: a credential-bearing name (the whole `x-…`/`…-api-key` family,
not two literal spellings) assigned a value long enough to be a credential; a
bearer token; issued token grammars that are credentials wherever they appear
(`sk-…`, `sk_live_…`, JWTs, `AKIA…`, `ghp_…`, `AIza…`); and a redaction
placeholder standing next to a value that survived it.

**What this refuses that it did not:** a header-family marker with a live value,
an issued token with no marker in front of it, and a redaction that left the
value behind.

**What it now accepts that it did not:** a marker whose value has been replaced —
`Authorization: [redacted]`, `api_key=***`. That is deliberate. Refusing a
correct redaction is what made stripping the marker the only way to satisfy the
old pattern, which is the defect above.

**It is a last-resort refusal and not protection, and the doc comment now says
so.** A pattern reading the output cannot be the primary control; redacting the
known secret VALUE, at the point where the producer still holds the bytes it
sent, is. Do not redact by replacing the span this pattern matches, and do not
read acceptance here as evidence a string is clean. This package deliberately
ships no redaction helper: one keyed on these patterns would rebuild the same
defect a layer up.

### Added

- **`provider_billing_refused`** — an upstream declining to bill OXY (several
  answer `402`). Non-retryable, like `provider_credential_invalid`, and separate
  from `quota_exceeded`, which is right about retryability and points the
  customer at their own balance — an account that is not the one at fault.
- **`refusal`** as an `inferenceFinishReasonSchema` member, distinct from
  `content_filter`. The model declining to answer and an upstream filter removing
  an answer are separate events, and the delta channels already carried the
  distinction (`channel: 'refusal'`).

### Changed

- `INFERENCE_CONTRACT_VERSION` is `1.1.0`. The version rule now states that a
  closed enum gaining a member and a refinement changing which bytes parse are
  both MINOR: each lets a producer on the newer set emit something the older set
  refuses, with no per-message `schemaVersion` difference to explain it.

## 0.25.0

### Licence: AGPL-3.0-only becomes Apache-2.0

**Breaking for anyone who tracks the licence, and for nobody else.**
`@oxy.so/contracts` is now Apache-2.0. The code, the API surface and the behaviour are
unchanged in this release. It exists to carry the licence change.

This is a widening. Every right the AGPL granted you, Apache-2.0 grants too,
and Apache-2.0 additionally drops the network copyleft and adds an express
patent grant. Nobody has to do anything, and no existing use of this package
becomes non-compliant.

Versions published before this one keep the licence they were published under,
permanently. `0.24.0` stays AGPL-3.0-only for anyone who already has it. A licence
change binds future versions only.

`@oxy.so/contracts` is below 1.0.0, where semver puts the breaking position in the minor
and `^0.24.0` does not accept `0.25.0`. Bumping the minor is therefore the
same signal a major bump gives a 1.x package: no consumer picks this up
without editing their manifest, which is the whole point.

### Added

- A `NOTICE` file, which Apache-2.0 section 4(d) requires downstream
  redistributors to reproduce, and a verbatim `LICENSE`.

## 7.16.0

Additive only: no export removed.

- `OXY_TERMS_VERSION`, `OXY_TERMS_URL`, `OXY_PRIVACY_URL`, `OXY_TERMS_NOTICE_PERIOD_DAYS`, `termsNoticeSchema`, `termsNoticeStateSchema`, `dismissTermsNoticeInputSchema` and their types: the wire shape of `GET /users/me/terms-notice` and `POST /users/me/terms-notice/dismiss`, the advance notice of a Terms & Privacy Policy change.

## 7.17.0

Personal monthly credits return to Annex D2.2 (4,000, 10,000 and 50,000 for Go, Pro and Max). Otherwise additive: no export removed.

- `getOnePlanDefinitions`, `oneAnnualMinorUnits`, `oneOfferDefinitions` and their types: the single plan definition (Annex D of the Terms), with annual prices, included apps and the Creator and Business offers. `onePlanQuote` is unchanged.
- `businessBoostGrantMinorUnits`, `OXY_ONE_BUSINESS_BOOST_BASE_MINOR_UNITS`, `OXY_ONE_BUSINESS_BOOST_EQUIVALENTS`: the monthly Business Mention Boost allowance (Annex D6.3) from one base value and a fixed per-currency table.
- `mentionBoostCredit*Schema` and types: the wire shape of `/billing/mention-boost-credits` (read, consume, resolve).
- `personalPlanCatalogueSchema`: a plan's `audience` may be `creator` or `business`, its price `interval` may be `year`, and an unpurchasable plan carries `purchasable: false`.

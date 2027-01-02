/**
 * `@oxy.so/contracts/client` — the contracts without Zod, for client bundles.
 *
 * The root entry is the contract: Zod schemas the API parses with, and the
 * types inferred from them. Zod's runtime is ~120 KB of JavaScript, evaluated
 * at startup, that a client only needed to answer "does this response have
 * the shape its type promises". This entry answers that with small structural
 * checks (`*Check`, used through {@link checkContract} / {@link parseContract}),
 * and carries the constants and pure helpers clients use, so an app or SDK
 * that imports only from here ships no Zod at all.
 *
 * Every check is the twin of one schema in the root entry: it is tied to the
 * schema's type at compile time (`exact` in `./check.ts`) and to its runtime
 * behaviour by `__tests__/clientChecks.parity.test.ts`. Types are not repeated
 * here; import them from `@oxy.so/contracts` with `import type`.
 */

export {
  type Check,
  type CheckIssue,
  type CheckPath,
  type CheckResult,
  ContractCheckError,
  checkContract,
  formatCheckPath,
  parseContract,
} from './check';

export { ACCOUNT_DELETION_ERROR_CODES } from './accountDeletion';

export {
  ACCOUNT_CATEGORY_IDS,
  ACCOUNT_CATEGORY_KINDS,
  ACCOUNT_KINDS,
  CHILD_ACCOUNT_KINDS,
  MAX_ACCOUNT_CATEGORIES,
  RETIRED_ACCOUNT_CATEGORY_IDS,
  SELECTABLE_ACCOUNT_CATEGORY_IDS,
  isAccountKind,
  isDelegatedActAsEligibleKind,
  isMemberOperatedKind,
  isOperatorSwitchTargetKind,
  isSelectableAccountCategoryId,
  kindAcceptsAccountCategories,
  newlyAddedRetiredCategories,
} from './accountGraph';

export {
  ACCOUNT_NAME_POLICY_BY_KIND,
  ACCOUNT_TITLE_DISALLOWED_SOURCE,
  ACCOUNT_TITLE_MAX_LENGTH,
  accountNamePolicyForKind,
  accountTitleCheck,
  isPlainTextTitle,
} from './accountName';

export {
  EMAIL_CODE_LENGTH,
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_CODE_TTL_MS,
  EMAIL_TICKET_TTL_MS,
  EMAIL_VERIFICATION_ERROR_CODES,
  EMAIL_VERIFICATION_PURPOSES,
  emailAddressCheck,
  emailTicketCheck,
  emailVerificationConfirmResponseCheck,
  emailVerificationStartResponseCheck,
} from './accountEmail';

export {
  ACCOUNT_AUTH_METHODS,
  AGENT_PROOF_ACTIONS,
  AGENT_PROOF_AUDIENCE,
  AGENT_PROOF_TTL_MS,
  agentChallengeRequestCheck,
  agentKeyListResponseCheck,
  agentKeyOperationChallengeCheck,
  agentKeyOperationCheck,
  agentKeyOperationResultCheck,
  agentProofClaimsCheck,
  agentVerifyRequestCheck,
  executeAgentKeyOperationCheck,
} from './agentKeys';

export {
  ORGANIZATION_KEY_ERROR_CODES,
  ORGANIZATION_KEY_OPERATIONS,
  ORGANIZATION_KEY_PROOF_ACTIONS,
  ORGANIZATION_KEY_PROOF_ACTION_VALUES,
  organizationIdentityKeyStateCheck,
  organizationKeyApplyRequestCheck,
  organizationKeyChallengeCheck,
  organizationKeyChallengeRequestCheck,
  organizationKeyPayload,
  organizationKeyProofClaims,
} from './organizationIdentityKey';
export type {
  OrganizationKeyErrorCode,
  OrganizationKeyOperation,
  OrganizationKeyProofAction,
} from './organizationIdentityKey';

export { isLoopbackOrigin } from '../capabilityBindings';

export { isTrustedApplication } from './trustedApplication';

export { loginResultCheck } from './deviceBoot';

export {
  DEVICE_USER_CODE_ALPHABET,
  DEVICE_USER_CODE_LENGTH,
  formatDeviceUserCode,
  formatDeviceUserCodeInput,
  isDeviceUserCode,
  normalizeDeviceUserCode,
} from './deviceUserCode';

export { externalIdentityReferenceCheck } from './externalIdentity';

export { signedRecordEnvelopeCheck } from './identity';

export { DOMAIN_NAME_MAX_LENGTH, normalizeDomainName } from './domainName';

export {
  deviceActivateResponseCheck,
  deviceDirectoryCheck,
  deviceDirectorySyncCheck,
} from './deviceDirectory';

export {
  SESSION_ACCOUNTS_CHANGED_EVENT,
  activeTokenCheck,
  deviceBackgroundCredentialResponseCheck,
  deviceContextTokenV1RequestCheck,
  deviceContextTokenV1ResponseCheck,
  holderContextEvidenceV1RequestCheck,
  holderContextEvidenceV1ResponseCheck,
  deviceJoinCodeResponseCheck,
  deviceJoinResponseCheck,
  deviceRegisterResponseCheck,
  deviceSessionStateCheck,
  deviceSessionSyncCheck,
  deviceTokenMintResponseCheck,
  sessionAccountsChangedEventCheck,
} from './deviceSession';

export { IDENTITY_KEY_HISTORY_CLAIM_ACTION, identityKeyHistoryCheck } from './identityKeyHistory';
export type { IdentityKeyHistory, IdentityKeyHistoryClaimRequest } from '../identityKeyHistory';

export {
  IDENTITY_LINK_QR_PREFIX,
  IDENTITY_LINK_STATUSES,
  buildIdentityLinkQrPayload,
  identityLinkCreateResponseCheck,
  identityLinkStateCheck,
  parseIdentityLinkQrPayload,
} from './identityLink';

export {
  IDENTITY_ERROR_CODES,
  IDENTITY_PROOF_ACTIONS,
  IDENTITY_PROOF_ACTION_VALUES,
  IDENTITY_PROOF_AUDIENCE,
  IDENTITY_PROOF_CHALLENGE_TTL_MS,
  IDENTITY_PROOF_DOMAIN,
  IDENTITY_PROOF_VERSION,
  buildIdentityProofMessage,
  canonicalJson,
} from './identityProof';

export {
  ORGANIZATION_ALIAS_KINDS,
  ORGANIZATION_CLAIM_DECISIONS,
  ORGANIZATION_CLAIM_STATUSES,
  ORGANIZATION_ERROR_CODES,
  ORGANIZATION_NAME_MAX_LENGTH,
  ORGANIZATION_STATUSES,
  ORGANIZATION_TYPES,
  createOrganizationCheck,
  organizationBatchCheck,
  organizationCheck,
  organizationClaimCheck,
  organizationClaimDetailCheck,
  organizationClaimInputCheck,
  organizationClaimListCheck,
  organizationClaimReviewCheck,
  organizationCurationResultCheck,
  organizationExternalCheck,
  organizationExternalResolutionCheck,
  organizationImportBatchResultCheck,
  organizationListCheck,
  organizationNameCheck,
  updateOrganizationCheck,
} from './organizations';

export {
  cancelProductSubscriptionCheck,
  oxyAccountIdCheck,
  personalPlanCatalogueCheck,
  personalPlanCheckoutRequestCheck,
  personalPlanCheckoutResultCheck,
  productPlanCatalogueCheck,
  productPlanCheckoutRequestCheck,
  productSubscriptionCancellationResultCheck,
  productSubscriptionPortalRequestCheck,
  productSubscriptionPortalResponseCheck,
  productSubscriptionsResponseCheck,
  PRODUCT_ACCESS_CHANGED_EVENT,
  subjectProductAccessCheck,
  subjectProductAccessQueryCheck,
  subscriptionCreditGrantsResponseCheck,
} from './products';

export { recommendationRequestCheck } from './recommendations';

export { isFullEthosBalance } from './ethos';
export { isFullReputationBalance } from './reputation';

export {
  PURCHASE_APPROVAL_STATUSES,
  SAFETY_POLICY_VERSION,
  SUPERVISED_ACTIONS,
  SUPERVISION_CHANGED_EVENT,
  SUPERVISION_CONSENT_VERSION,
  SUPERVISION_INVITATION_STATUSES,
  SUPERVISION_STATUSES,
  profileAccessDecisionCheck,
  profileAccessInputCheck,
  purchaseApprovalCheck,
  purchaseApprovalListCheck,
  purchaseReviewInputCheck,
  safetyOrganizationsInputCheck,
  safetyOrganizationsResponseCheck,
  safetyPeopleInputCheck,
  safetyPeopleResponseCheck,
  supervisionAcceptInputCheck,
  supervisionContactInputCheck,
  supervisionContactsResponseCheck,
  supervisionInvitationCheck,
  supervisionInviteInputCheck,
  dateOfBirthCorrectionInputCheck,
  supervisionReviewInputCheck,
  supervisionStateCheck,
} from './safety';

export { publicApplicationCheck } from './sessionStatus';

export {
  CONSOLE_TERMS_VERSION,
  CONSOLE_USE_CASES,
  type ConsoleUseCaseId,
} from './consoleOnboarding';

export {
  OXY_PRIVACY_URL,
  OXY_TERMS_NOTICE_PERIOD_DAYS,
  OXY_TERMS_URL,
  OXY_TERMS_VERSION,
} from './termsNotice';

export {
  EMAIL_ACCOUNTS_MAX,
  EMAIL_SIGNIN_CHOICE_TTL_MS,
  EMAIL_SIGNIN_LINK_TTL_MS,
  EMAIL_SIGNIN_LONG_CODE_ALPHABET,
  EMAIL_SIGNIN_LONG_CODE_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  REAUTH_ACTIONS,
  SECOND_FACTOR_CODE_MAX_LENGTH,
  SIGN_IN_IDENTIFIER_MAX_LENGTH,
  SIGNIN_SECOND_FACTOR_MAX_ATTEMPTS,
  SIGNIN_SECOND_FACTOR_TTL_MS,
  SIGN_IN_ERROR_CODES,
  TOTP_BACKUP_CODE_COUNT,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  emailSignInChooseAccountCheck,
  emailSignInLinkResponseCheck,
  emailSignInPendingCheck,
  emailSignInStartResponseCheck,
  isEmailSignInChooseAccount,
  isSecondFactorRequired,
  normalizeEmailSignInCode,
  reauthProofCheck,
  secondFactorRequiredCheck,
  signInMethodsCheck,
  totpBackupCodesResponseCheck,
  totpEnrollResponseCheck,
} from './signIn';

export {
  BOT_USERNAME_INVALID_MESSAGE,
  BOT_USERNAME_SUFFIX,
  NUMERIC_USERNAME_MESSAGE,
  RESERVED_USERNAMES,
  RESERVED_USERNAME_MESSAGE,
  USERNAME_INVALID_MESSAGE,
  USERNAME_LOWERCASE_MESSAGE,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  USERNAME_PATTERN_SOURCE,
  applyBotUsernameSuffix,
  botUsernameCheck,
  botUsernameFormatCheck,
  stripDisallowedUsernameCharacters,
  usernameCheck,
  usernameCheckForAccountKind,
  usernameFormatCheck,
  usernameFormatCheckForAccountKind,
} from './username';

export { userNameCheck, PROFILE_LINKS_MAX, PROFILE_LINK_TITLE_MAX } from './userResponse';
export { PRONOUNS } from './userResponse';
export type { Pronouns } from './userResponse';

export {
  CLAIMANT_RELATIONSHIPS,
  CLOSED_CONTENT_CLAIM_STATES,
  CONTENT_CLAIM_COUNTER_NOTICE_LIMITS,
  CONTENT_CLAIM_ERROR_CODES,
  CONTENT_CLAIM_KINDS,
  CONTENT_CLAIM_LIMITS,
  CONTENT_CLAIM_REFERENCE_PATTERN,
  CONTENT_CLAIM_STATES,
  CONTENT_REFERRAL_LIMITS,
  CONTENT_REFERRAL_REASONS,
  COUNTER_NOTICE_STATEMENT_VERSION,
  COUNTER_NOTICE_STATEMENTS,
  DMCA_ERROR_CODES,
  DMCA_NOTICE_ELEMENTS,
  DMCA_RESTORE_MAX_BUSINESS_DAYS,
  DMCA_RESTORE_MIN_BUSINESS_DAYS,
  ERASURE_REQUEST_DEADLINE_DAYS,
  OPEN_CONTENT_CLAIM_STATES,
  PROOF_OF_SUIT_LIMITS,
  PROOF_OF_SUIT_PAGE_URL,
  PROOF_OF_SUIT_STATEMENT,
  isErasureRequest,
  isRightsClaim,
} from './contentClaims';
export type { DmcaNoticeElementCode } from './contentClaims';

export {
  ACCOUNT_LEVEL_RESTRICTION_TYPES,
  MODERATION_DIRECTIVE_ACCOUNT_ENTITY,
  MODERATION_DIRECTIVE_ACK_OUTCOMES,
  MODERATION_DIRECTIVE_ACTIONS,
  MODERATION_DIRECTIVE_LIMITS,
  STATEMENT_APPEAL_URL_BASE,
  STATEMENT_CONTEST_HANDLERS,
  STATEMENT_CONTEST_KINDS,
  STATEMENT_CONTEST_OUTCOMES,
  STATEMENT_DECISION_BASES,
  STATEMENT_ERROR_CODES,
  STATEMENT_EVENT_TYPES,
  STATEMENT_GROUND_KINDS,
  STATEMENT_LIMITS,
  STATEMENT_NOTICE_MODES,
  STATEMENT_PAGE_URL_BASE,
  STATEMENT_REDRESS_KINDS,
  STATEMENT_REFERENCE_PATTERN,
  STATEMENT_RESTRICTION_TYPES,
  STATEMENT_STANDARD_REDRESS,
  STATEMENT_TRIGGERS,
  statementAppealUrl,
  statementPageUrl,
} from './moderationStatements';
export type {
  ModerationDirectiveAckOutcome,
  ModerationDirectiveAction,
  StatementContestHandler,
  StatementContestKind,
  StatementContestOutcome,
  StatementDecisionBasis,
  StatementErrorCode,
  StatementEventType,
  StatementGroundKind,
  StatementNoticeMode,
  StatementRedressKind,
  StatementRestrictionType,
  StatementTrigger,
} from './moderationStatements';

export {
  ADULT_AGE_YEARS,
  AGE_BANDS,
  DATE_OF_BIRTH_MESSAGES,
  DATE_OF_BIRTH_PATTERN,
  DATE_OF_BIRTH_REFUSALS,
  MINIMUM_UNSUPERVISED_AGE_YEARS,
  MINOR_QUIET_HOURS,
  MIN_BIRTH_YEAR,
  ageBandOf,
  ageInYears,
  isSelfServiceBandChange,
  isWithinQuietHours,
  localTimeIn,
  protectionsFor,
} from './age';
export type { AgeBand, AgeProtections, DateOfBirthRefusal } from './age';

export {
  APP_ASSERTION_CHALLENGE_PURPOSES,
  APP_ASSERTION_ERROR_CODES,
  APP_ASSERTION_PLATFORMS,
  OXY_APP_ASSERTION_AUDIENCE,
  OXY_APP_ASSERTION_HEADER,
  OXY_APP_ASSERTION_TTL_SECONDS,
  OXY_APP_ASSERTION_TYPE,
  appAssertionChallengeResponseCheck,
  appAssertionResponseCheck,
  appAttestKeyResponseCheck,
} from './appAssertions';

export {
  APP_TOKEN_DEVICE_ACCESS_DENIED,
  DEVICE_APP_TOKEN_ERROR_CODES,
  DEVICE_APP_TOKEN_TTL_SECONDS,
  OXYOS_DESKTOP_ENTRY_ID_PATTERN,
  PLATFORM_HOSTS,
  deviceAppTokenResponseCheck,
} from './platformSession';
export type {
  DeviceAppTokenErrorCode,
  DeviceAppTokenResponse,
  PlatformClient,
  PlatformHost,
} from '../platformSession';

export {
  USER_PROFILE_COLORS,
  USER_PROFILE_COLOR_PRESETS,
  FREE_USER_PROFILE_COLOR_PRESETS,
} from '../profileColors.generated';
export * from '../products/one';

export {
  CAMPAIGN_LABEL_MAX_LENGTH,
  CAMPAIGN_CLICK_ID_MAX_LENGTH,
  hasCampaignControlCharacters,
} from './campaignAttribution';
export type { CampaignAttribution } from './campaignAttribution';

export { isLanguageTag } from './language';

export {
  KEYCHAIN_PLATFORMS,
  KEYCHAIN_ROSTER_OPS,
  KEYCHAIN_ENROLLMENT_STATUSES,
  KEYCHAIN_RECOVERY,
  KEYCHAIN_DOMAINS,
  KEYCHAIN_LIMITS,
  KEYCHAIN_ERROR_CODES,
  KEYCHAIN_ID_PATTERN,
  KEYCHAIN_BYTES32_PATTERN,
  KEYCHAIN_NONCE_PATTERN,
  KEYCHAIN_SIGNATURE_PATTERN,
  KEYCHAIN_BASE64URL_PATTERN,
  KEYCHAIN_HASH_PATTERN,
  KEYCHAIN_TIMESTAMP_PATTERN,
  keychainStateResponseCheck,
  keychainWrapResponseCheck,
  keychainEnrollmentResponseCheck,
  keychainEnrollmentsResponseCheck,
  keychainItemResponseCheck,
  keychainItemsResponseCheck,
} from './keychain';
export type {
  KeychainPlatform,
  KeychainRosterOp,
  KeychainEnrollmentStatus,
  KeychainErrorCode,
  KeychainMember,
  KeychainRecoveryKeys,
  KeychainRosterBody,
  KeychainSignature,
  KeychainEntry,
  KeychainWrap,
  KeychainVaultSummary,
  KeychainMemberStatus,
  KeychainStateResponse,
  KeychainWrapResponse,
  KeychainEnrollment,
  KeychainEnrollmentResponse,
  KeychainEnrollmentsResponse,
  KeychainItem,
  KeychainItemResponse,
  KeychainItemsResponse,
} from './keychain';

export {
  APP_PROFILE_ACCOUNT_TYPES,
  appProfileAccountType,
  APP_PROFILE_BIO_MAX_LENGTH,
  APP_PROFILE_DISPLAY_NAME_MAX_LENGTH,
  APP_PROFILE_ERROR_CODES,
  APP_PROFILE_FIELD_SOURCES,
  APP_PROFILE_FIELDS,
  APP_PROFILE_LINK_TITLE_MAX_LENGTH,
  APP_PROFILE_LINK_URL_MAX_LENGTH,
} from './appProfiles';
export type {
  AppProfileAccountType,
  AppProfileErrorCode,
  AppProfileField,
  AppProfileFieldSource,
  AppProfileLink,
} from './appProfiles';

export {
  AUTHORITY_CALLBACK_CONTACT_SOURCES,
  AUTHORITY_KINDS,
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_ELEMENTS,
  AUTHORITY_ORDER_ERROR_CODES,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_LIMITS,
  AUTHORITY_ORDER_NOTICE_MODES,
  AUTHORITY_ORDER_REFERENCE_PATTERN,
  AUTHORITY_ORDER_STATES,
  AUTHORITY_VERIFICATION_STATUSES,
  GEO_RESTRICTION_WORLDWIDE,
} from './authorityOrders';
export type {
  AuthorityKind,
  AuthorityOrderAction,
  AuthorityOrderElementCode,
  AuthorityOrderKind,
  AuthorityOrderNoticeMode,
  AuthorityOrderState,
  AuthorityVerificationStatus,
} from './authorityOrders';

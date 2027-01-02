/**
 * @oxy.so/contracts — single source of truth for API request/response contracts.
 *
 * Zod schemas plus their inferred types, shared by the backend (`@oxy.so/api`)
 * and the client SDKs (`@oxy.so/core`, `@oxy.so/services`). The
 * producer validates its output and every consumer validates its input against
 * exactly the same definitions, so the wire shape cannot drift.
 *
 * Platform-agnostic — zod is the only runtime dependency. No react/react-native/
 * expo, no `require()` in the ESM build.
 */

export {
  ACCOUNT_KINDS,
  accountKindSchema,
  CHILD_ACCOUNT_KINDS,
  childAccountKindSchema,
  isAccountKind,
  isDelegatedActAsEligibleKind,
  isOperatorSwitchTargetKind,
  isMemberOperatedKind,
  ACCOUNT_CATEGORY_IDS,
  ACCOUNT_CATEGORY_KINDS,
  accountCategoriesSchema,
  accountCategoryIdSchema,
  isSelectableAccountCategoryId,
  kindAcceptsAccountCategories,
  MAX_ACCOUNT_CATEGORIES,
  newlyAddedRetiredCategories,
  RETIRED_ACCOUNT_CATEGORY_IDS,
  SELECTABLE_ACCOUNT_CATEGORY_IDS,
  createAccountRequestSchema,
  accountNameSchema,
} from './accountGraph';

export type {
  AccountKind,
  AccountCategoryId,
  AccountCategoryKind,
  ChildAccountKind,
  CreateAccountRequest,
} from './accountGraph';

export {
  ACCOUNT_NAME_POLICY_BY_KIND,
  ACCOUNT_TITLE_DISALLOWED_SOURCE,
  ACCOUNT_TITLE_MAX_LENGTH,
  accountNamePolicyForKind,
  accountTitleSchema,
  isPlainTextTitle,
} from './accountName';
export type { AccountNamePolicy } from './accountName';

export {
  AVATAR_EYE_SPACING,
  AVATAR_PICKABLE_SHAPES,
  avatarCharacterFor,
  avatarCharacterSchema,
  parseAvatarCharacter,
} from './avatarCharacter';

export type { AvatarCharacter } from './avatarCharacter';

export {
  ACCOUNT_ACTOR_NATURES,
  ACCOUNT_SUBJECT_CONTRACT_VERSION,
  FINANCIAL_EFFECT_DIRECTIONS,
  KIND_INDEPENDENT_ACCOUNT_DIMENSIONS,
  accountActorChainFromSession,
  accountActorChainSchema,
  accountActorNatureSchema,
  accountKindActorNature,
  accountKindActsAsItself,
  attributeFinancialEffect,
  financialEffectAttributionSchema,
} from './accountSubject';

export type {
  AccountActorChain,
  AccountActorNature,
  FinancialEffectAttribution,
  FinancialEffectDirection,
  KindIndependentAccountDimension,
} from './accountSubject';

export {
  usernameSchema,
  usernameSchemaForAccountKind,
  isValidUsername,
  stripDisallowedUsernameCharacters,
  applyBotUsernameSuffix,
  USERNAME_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  USERNAME_INVALID_MESSAGE,
  USERNAME_LOWERCASE_MESSAGE,
  BOT_USERNAME_INVALID_MESSAGE,
  RESERVED_USERNAME_MESSAGE,
  NUMERIC_USERNAME_MESSAGE,
} from './username';

export { PRONOUNS, PROFILE_LINKS_MAX, PROFILE_LINK_TITLE_MAX } from './client/userResponse';
export type { Pronouns } from './client/userResponse';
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
} from './client/age';
export type { AgeBand, AgeProtections, DateOfBirthRefusal } from './client/age';

export {
  TOPIC_OBSERVATION_MAX_ITEMS,
  TOPIC_OBSERVATION_MAX_TOPICS_PER_ITEM,
  TOPIC_OBSERVATION_SOURCE_MAX_LENGTH,
  topicObservationItemSchema,
  topicObservationRequestSchema,
  topicObservationResponseSchema,
  relatedTopicSchema,
  relatedTopicsResponseSchema,
} from './topicObservations';

export type {
  TopicObservationItem,
  TopicObservationRequest,
  TopicObservationResponse,
  RelatedTopic,
  RelatedTopicsResponse,
} from './topicObservations';

export {
  // Schemas
  userNameSchema,
  userRelationshipSchema,
  themePreferenceSchema,
  dateOfBirthSchema,
  userResponseSchema,
  userProfileUpdateSchema,
  currentUserResponseSchema,
  deviceLinkedSessionSchema,
  deviceLinkedSessionsResponseSchema,
  // Helpers
  resolveUserId,
  safeParseContract,
} from './userResponse';

export type {
  UserNameResponse,
  UserRelationship,
  ThemePreference,
  UserResponse,
  UserProfileUpdate,
  CurrentUserResponseContract,
  DeviceLinkedSessionResponse,
  DeviceLinkedSessionsResponseContract,
} from './userResponse';

export {
  // Schemas
  applicationTypeSchema,
  publicApplicationSchema,
  sessionStatusSchema,
} from './sessionStatus';

export type {
  ApplicationTypeContract,
  PublicApplicationResponse,
  SessionStatusResponse,
} from './sessionStatus';

export {
  // Closed set of denial reasons for POST /auth/session/deny/:authorizeCode —
  // shared by the API request schema, the persisted `AuthSession.deniedReason`
  // enum, and the SDK's `denyCommonsSignIn`.
  COMMONS_DENY_REASONS,
  commonsDenyReasonSchema,
  IDENTITY_APPROVAL_PUSH_CHANNEL,
} from './commonsSignIn';

export type { CommonsDenyReason } from './commonsSignIn';

export {
  INBOX_EMAIL_PUSH_CHANNEL,
  INBOX_EMAIL_PUSH_TYPE,
  inboxEmailPushDataSchema,
} from './inboxPush';

export type { InboxEmailPushData } from './inboxPush';

export {
  OXY_USER_INVALIDATION_CHANNEL,
  OXY_USER_CHANGE_REASONS,
  OXY_PUBLISHED_USER_CHANGE_REASONS,
  isPublishedOxyUserChangeReason,
  oxyUserInvalidationEventSchema,
} from './userInvalidation';

export type {
  OxyUserChangeReason,
  PublishedOxyUserChangeReason,
  OxyUserInvalidationEvent,
} from './userInvalidation';

export {
  OXY_SERVICE_EVENTS_NAMESPACE,
  OXY_SESSION_REVOKED_EVENT,
  OXY_SERVICE_EVENTS_HEARTBEAT_EVENT,
  OXY_SERVICE_EVENTS_HEARTBEAT_MS,
  OXY_SERVICE_EVENTS_STALE_AFTER_MS,
  OXY_SERVICE_EVENTS_FORBIDDEN,
  oxySessionRevocationEventSchema,
  oxyServiceEventsHeartbeatSchema,
} from './sessionRevocation';

export type { OxySessionRevocationEvent, OxyServiceEventsHeartbeat } from './sessionRevocation';

export {
  // Schemas
  recommendationExcludeTypeSchema,
  recommendationBoostSchema,
  recommendationSignalWeightsSchema,
  recommendationRequestSchema,
  recommendationCountSchema,
  recommendationItemSchema,
  recommendationResponseSchema,
  appEndorsementInputSchema,
  appInterestInputSchema,
  appUserSignalIngestSchema,
  appAffinityEventTypeSchema,
  appAffinityEventSchema,
  appAffinityEventsIngestSchema,
} from './recommendations';

export type {
  RecommendationExcludeType,
  RecommendationBoost,
  RecommendationSignalWeights,
  RecommendationRequest,
  RecommendationCount,
  RecommendationItem,
  RecommendationResponse,
  AppEndorsementInput,
  AppInterestInput,
  AppUserSignalIngest,
  AppAffinityEventType,
  AppAffinityEvent,
  AppAffinityEventsIngest,
} from './recommendations';

export {
  // Schemas
  verificationMethodSchema,
  didServiceSchema,
  didDocumentSchema,
  signedRecordEnvelopeSchema,
  verifiedDomainSchema,
  domainVerificationRequestSchema,
  resourceDomainOwnershipRequestSchema,
  resourceDomainOwnershipResponseSchema,
  domainVerificationInstructionsSchema,
  authMethodEntrySchema,
  authMethodsResponseSchema,
  exportAttestationSchema,
  exportUsageReceiptSchema,
  exportLedgerEntrySchema,
  exportUsageReservationSchema,
  exportFinancialSectionSchema,
  exportBundleSchema,
} from './identity';

export type {
  VerificationMethod,
  Secp256k1VerificationMethod,
  MultikeyVerificationMethod,
  DidService,
  DidDocument,
  SignedRecordEnvelope,
  VerifiedDomain,
  DomainVerificationRequest,
  ResourceDomainOwnershipRequest,
  ResourceDomainOwnershipResponse,
  DomainVerificationInstructions,
  AuthMethodEntry,
  AuthMethodsResponse,
  ExportAttestation,
  ExportUsageReceipt,
  ExportLedgerEntry,
  ExportUsageReservation,
  ExportFinancialSection,
  ExportBundle,
} from './identity';

export {
  // Schemas
  oxySignedRecordTypeSchema,
} from './oxyRecordTypes';

export type { OxySignedRecordType } from './oxyRecordTypes';

export {
  // Schemas
  chainHeadResponseSchema,
  logPageResponseSchema,
} from './protocol';

export type { LexiconRecord, ChainHeadResponse, LogPageResponse } from './protocol';

export {
  // Schemas
  publicCardSchema,
  signedPublicCardSchema,
  realLifeAttestationRecordSchema,
  realLifeAttestationResultSchema,
  validationVerdictRecordSchema,
  validationOpenRequestSchema,
  validationOpenResultSchema,
  validationRequestSummarySchema,
  validationVoteResultSchema,
  personhoodVouchRecordSchema,
  personhoodBreakdownSchema,
  personhoodStatusResultSchema,
  civicEligibilitySchema,
  vouchResultSchema,
  // Verifiable Credentials (Fase 4 — NEW)
  credentialRecordSchema,
  verifiableCredentialResponseSchema,
  credentialIssueResultSchema,
  credentialListResultSchema,
  credentialVerifyResultSchema,
} from './civic';

export type {
  CivicEligibility,
  CardTrustTier,
  PersonhoodStatus,
  PublicCard,
  SignedPublicCard,
  RealLifeAttestationRecord,
  RealLifeAttestationResult,
  ValidationVerdict,
  ValidationRequestStatus,
  ValidationVerdictRecord,
  ValidationOpenRequest,
  ValidationOpenResult,
  ValidationRequestSummary,
  ValidationVoteResult,
  PersonhoodVouchRecord,
  PersonhoodBreakdown,
  PersonhoodStatusResult,
  VouchResult,
  // Verifiable Credentials (Fase 4 — NEW)
  CredentialStatus,
  CredentialRecord,
  VerifiableCredentialResponse,
  CredentialIssueResult,
  CredentialListResult,
  CredentialVerifyResult,
} from './civic';

export {
  // Closed value sets — shared by the API's column enums, the API's request
  // validation, and the SDK's unions, so a new category/tier/status cannot be
  // added on one side only.
  ETHOS_CATEGORIES,
  ETHOS_TRANSACTION_STATUSES,
  TRUST_TIERS,
  TRUST_LEVELS,
  TRUST_LEVEL_MIN_TOTALS,
  deriveTrustLevel,
  deriveTrustScore,
  TRUST_SCORE_POINTS_PER_PERCENT,
  trustLevelSchema,
  trustScoreSchema,
  ETHOS_TARGET_ENTITY_TYPES,
  ETHOS_INFLUENCE_CONTEXTS,
  // Schemas — closed value sets
  ethosCategorySchema,
  ethosTransactionStatusSchema,
  trustTierSchema,
  ethosTargetEntityTypeSchema,
  ethosInfluenceContextSchema,
  // Schemas — responses
  ethosTransactionSchema,
  ethosBalanceBreakdownSchema,
  ethosInfluenceSchema,
  ethosReliabilitySchema,
  ethosBalanceSummarySchema,
  ethosBalanceSchema,
  ethosRuleSchema,
  ethosRulesResponseSchema,
  ethosLeaderboardUserSchema,
  ethosLeaderboardEntrySchema,
  ethosInfluenceResultSchema,
  // Schemas — request bodies
  awardEthosSchema,
  // Narrows the two balance views apart at runtime.
  isFullEthosBalance,
  // Standing and dynamic thresholds
  ETHOS_THRESHOLD_FEATURES,
  ETHOS_STANDING_TIERS,
  ethosThresholdFeatureSchema,
  ethosStandingTierSchema,
  ethosStandingSchema,
  ethosThresholdsSchema,
} from './ethos';

export type {
  EthosCategory,
  EthosTransactionStatus,
  TrustTier,
  TrustLevel,
  EthosTargetEntityType,
  EthosInfluenceContext,
  EthosTransaction,
  EthosBalanceBreakdown,
  EthosInfluence,
  EthosReliability,
  EthosBalanceSummary,
  EthosBalance,
  EthosBalanceView,
  EthosRule,
  EthosRulesResponse,
  EthosLeaderboardUser,
  EthosLeaderboardEntry,
  EthosInfluenceResult,
  AwardEthosInput,
  EthosThresholdFeature,
  EthosStandingTier,
  EthosPendingThreshold,
  EthosThreshold,
  EthosThresholdsByFeature,
  EthosStanding,
  EthosThresholdFormula,
  EthosThresholds,
} from './ethos';

export {
  // Closed value sets — the moderation ethos bridge (CrowdSource → Oxy Trust).
  MODERATION_SEVERITIES,
  MODERATION_FINDING_SCOPES,
  MODERATION_ATTRIBUTIONS,
  MODERATION_DECISION_STATUSES,
  MODERATION_EFFECT_TYPES,
  MODERATION_EFFECT_STATUSES,
  MODERATION_EFFECT_SKIP_REASONS,
  CONDUCT_STRIKE_STATUSES,
  CONDUCT_STANDINGS,
  CONTRIBUTION_TIERS,
  PERSONHOOD_STATUSES,
  IDENTITY_BINDING_TYPES,
  IDENTITY_BINDING_STATUSES,
  APPLICATION_MODERATION_STANDINGS,
  // Schemas — closed value sets
  moderationSeveritySchema,
  moderationFindingScopeSchema,
  moderationAttributionSchema,
  moderationDecisionStatusSchema,
  moderationEffectTypeSchema,
  moderationEffectStatusSchema,
  moderationEffectSkipReasonSchema,
  conductStrikeStatusSchema,
  conductStandingSchema,
  contributionTierSchema,
  personhoodStatusSchema,
  identityBindingTypeSchema,
  identityBindingStatusSchema,
  applicationModerationStandingSchema,
  // Schemas — the event and its receipt
  moderationFindingSchema,
  moderationDecisionEventSubjectSchema,
  moderationPolicyVersionsSchema,
  moderationDecisionEventSchema,
  finalizeModerationDecisionSchema,
  reverseModerationEffectSchema,
  moderationEffectSchema,
  applyModerationDecisionResultSchema,
  reverseModerationEffectResultSchema,
  // Schemas — identity binding
  registerIdentityBindingSchema,
  identityBindingSchema,
  // Schemas — the derived V2 axes
  ethosPersonhoodSchema,
  ethosContributionSchema,
  ethosConductSchema,
  ethosReportingSchema,
  ethosReviewingSchema,
  ethosContextualInfluenceSchema,
  applicationModerationTrustSchema,
} from './moderationEthos';

export type {
  ModerationSeverity,
  ModerationFindingScope,
  ModerationAttribution,
  ModerationDecisionStatus,
  ModerationEffectType,
  ModerationEffectStatus,
  ModerationEffectSkipReason,
  ConductStrikeStatus,
  ConductStanding,
  ContributionTier,
  PersonhoodStatusValue,
  IdentityBindingType,
  IdentityBindingStatus,
  ApplicationModerationStanding,
  ModerationFinding,
  ModerationDecisionEventSubject,
  ModerationPolicyVersions,
  ModerationDecisionEvent,
  FinalizeModerationDecisionInput,
  ReverseModerationEffectInput,
  ModerationEffect,
  ApplyModerationDecisionResult,
  ReverseModerationEffectResult,
  RegisterIdentityBindingInput,
  IdentityBinding,
  EthosPersonhood,
  EthosContribution,
  EthosConduct,
  EthosReporting,
  EthosReviewing,
  EthosContextualInfluence,
  ApplicationModerationTrust,
} from './moderationEthos';

// Deprecated `Reputation*` names of the Ethos contracts above.
export {
  REPUTATION_CATEGORIES,
  REPUTATION_TRANSACTION_STATUSES,
  REPUTATION_TARGET_ENTITY_TYPES,
  REPUTATION_INFLUENCE_CONTEXTS,
  reputationCategorySchema,
  reputationTransactionStatusSchema,
  reputationTargetEntityTypeSchema,
  reputationInfluenceContextSchema,
  reputationTransactionSchema,
  reputationBalanceBreakdownSchema,
  reputationInfluenceSchema,
  reputationReliabilitySchema,
  reputationBalanceSummarySchema,
  reputationBalanceSchema,
  reputationRuleSchema,
  reputationRulesResponseSchema,
  reputationLeaderboardUserSchema,
  reputationLeaderboardEntrySchema,
  reputationInfluenceResultSchema,
  awardReputationSchema,
  isFullReputationBalance,
  reputationPersonhoodSchema,
  reputationContributionSchema,
  reputationConductSchema,
  reputationReportingSchema,
  reputationReviewingSchema,
  reputationContextualInfluenceSchema,
} from './reputation';

export type {
  ReputationCategory,
  ReputationTransactionStatus,
  ReputationTargetEntityType,
  ReputationInfluenceContext,
  ReputationTransaction,
  ReputationBalanceBreakdown,
  ReputationInfluence,
  ReputationReliability,
  ReputationBalanceSummary,
  ReputationBalance,
  ReputationBalanceView,
  ReputationRule,
  ReputationRulesResponse,
  ReputationLeaderboardUser,
  ReputationLeaderboardEntry,
  ReputationInfluenceResult,
  AwardReputationInput,
  ReputationPersonhood,
  ReputationContribution,
  ReputationConduct,
  ReputationReporting,
  ReputationReviewing,
  ReputationContextualInfluence,
} from './reputation';

export type {
  FollowTargetKind,
  FollowState,
  FollowEffectiveState,
  FollowApplicationMode,
  FollowTarget,
  FollowRecord,
  FollowStatus,
  FollowMutation,
  UnfollowMutation,
  FollowListPage,
  FollowOptions,
} from './followGraph';

export {
  sessionAccountSchema,
  deviceSessionStateSchema,
  activeTokenSchema,
  deviceSessionSyncSchema,
  deviceTokenMintRequestSchema,
  deviceTokenMintResponseSchema,
  deviceTokenSignedOutResponseSchema,
  deviceContextTokenV1RequestSchema,
  deviceContextTokenV1ResponseSchema,
  holderContextEvidenceV1RequestSchema,
  holderContextEvidenceV1ResponseSchema,
  deviceBackgroundCredentialResponseSchema,
  deviceBackgroundTokenRequestSchema,
  deviceBackgroundTokenResponseSchema,
  deviceProofSchema,
  deviceRegisterResponseSchema,
  deviceJoinCodeRequestSchema,
  deviceJoinCodeResponseSchema,
  deviceJoinRequestSchema,
  deviceJoinResponseSchema,
  SESSION_ACCOUNTS_CHANGED_EVENT,
  sessionAccountsChangedReasonSchema,
  sessionAccountsChangedEventSchema,
} from './deviceSession';

export type {
  SessionAccount,
  DeviceSessionState,
  ActiveToken,
  DeviceSessionSync,
  DeviceTokenMintRequest,
  DeviceTokenMintResponse,
  DeviceTokenSignedOutResponse,
  DeviceContextTokenV1Request,
  DeviceContextTokenV1Response,
  HolderContextEvidenceV1Request,
  HolderContextEvidenceV1Response,
  DeviceBackgroundCredentialResponse,
  DeviceBackgroundTokenRequest,
  DeviceBackgroundTokenResponse,
  DeviceProof,
  DeviceRegisterResponse,
  DeviceJoinCodeRequest,
  DeviceJoinCodeResponse,
  DeviceJoinRequest,
  DeviceJoinResponse,
  SessionAccountsChangedReason,
  SessionAccountsChangedEvent,
} from './deviceSession';

export {
  deviceContextRelationshipSchema,
  deviceDirectoryProfileSchema,
  deviceAccountContextSchema,
  devicePrincipalSchema,
  deviceDirectorySchema,
  deviceActivateRequestSchema,
  deviceActivateResponseSchema,
  deviceDirectorySyncSchema,
} from './deviceDirectory';

export type {
  DeviceContextRelationship,
  DeviceDirectoryProfile,
  DeviceAccountContext,
  DevicePrincipal,
  DeviceDirectory,
  DeviceActivateRequest,
  DeviceActivateResponse,
  DeviceDirectorySync,
} from './deviceDirectory';

export {
  oauthConsentDecisionSchema,
  oauthAuthorizeCodeResponseSchema,
  mcpOAuthClientApplicationSchema,
  mcpOAuthWriteActionSchema,
  mcpOAuthConsentContextSchema,
  mcpOAuthClientInfoResponseSchema,
  mcpOAuthConsentResponseSchema,
} from './oauth';

export type {
  OauthConsentDecision,
  OauthAuthorizeCodeResponse,
  McpOAuthClientApplication,
  McpOAuthWriteAction,
  McpOAuthConsentContext,
  McpOAuthClientInfoResponse,
  McpOAuthConsentResponse,
} from './oauth';

export {
  // Schemas
  loginResultSchema,
} from './deviceBoot';

export type {
  LoginSessionResult,
  LoginResult,
  SecurityAlert,
  SecurityAlertAnomaly,
} from './deviceBoot';

export {
  // Schemas
  rotateKeyChallengeResponseSchema,
  rotateKeyCompleteRequestSchema,
  rotateKeyCompleteResponseSchema,
} from './keyRotation';

export type {
  RotateKeyChallengeResponse,
  RotateKeyCompleteRequest,
  RotateKeyCompleteResponse,
} from './keyRotation';

// A personal account's current root and the roots rotation replaced
export {
  IDENTITY_KEY_HISTORY_CLAIM_ACTION,
  identityKeyHistoryClaimRequestSchema,
  identityKeyHistorySchema,
} from './identityKeyHistory';
export type { IdentityKeyHistory, IdentityKeyHistoryClaimRequest } from './identityKeyHistory';

export {
  // Schemas — encrypted off-device identity backup (b3 Feature 1)
  IDENTITY_BACKUP_MAX_VERSION,
  backupLookupIdSchema,
  encryptedBackupEnvelopeSchema,
  backupUploadRequestSchema,
  backupStatusResponseSchema,
} from './keyRecovery';

export type {
  EncryptedBackupEnvelope,
  BackupUploadRequest,
  BackupStatusResponse,
} from './keyRecovery';

export {
  // Identity proofs (ADR 0024 D7) — the one signed format for root operations
  IDENTITY_PROOF_VERSION,
  IDENTITY_PROOF_DOMAIN,
  IDENTITY_PROOF_AUDIENCE,
  IDENTITY_PROOF_CHALLENGE_TTL_MS,
  IDENTITY_PROOF_ACTIONS,
  IDENTITY_PROOF_ACTION_VALUES,
  IDENTITY_ERROR_CODES,
  canonicalJson,
  buildIdentityProofMessage,
  identityProofSchema,
  identityProofChallengeRequestSchema,
  identityProofChallengeResponseSchema,
  identityRootStatusSchema,
} from './identityProof';
export type {
  IdentityProofAction,
  IdentityErrorCode,
  IdentityProofClaims,
  IdentityProof,
  IdentityProofChallengeRequest,
  IdentityProofChallengeResponse,
  IdentityRootStatus,
} from './identityProof';

export {
  // Shared primitives
  updatePlatformSchema,
  updateStatusSchema,
  updateAssetStatusSchema,
  sha256HexSchema,
  channelNameSchema,
  runtimeVersionSchema,
  rolloutPercentSchema,
  // Assets: init + complete
  assetInitItemSchema,
  assetInitRequestSchema,
  assetUploadTicketSchema,
  assetInitResponseSchema,
  assetCompleteRequestSchema,
  assetCompleteResultItemSchema,
  assetCompleteResponseSchema,
  // Create update
  updateAssetRefSchema,
  createUpdateRequestSchema,
  // Read models
  updateSchema,
  createUpdateResponseSchema,
  rollbackToEmbeddedEntrySchema,
  channelSchema,
  channelListResponseSchema,
  updateListResponseSchema,
  // Rollback / promote / rollout
  rollbackRequestSchema,
  rollbackToEmbeddedRequestSchema,
  promoteRequestSchema,
  updateRolloutPatchSchema,
} from './updates';

export type {
  UpdatePlatform,
  UpdateStatus,
  UpdateAssetStatus,
  AssetInitItem,
  AssetInitRequest,
  AssetUploadTicket,
  AssetInitResponse,
  AssetCompleteRequest,
  AssetCompleteResultItem,
  AssetCompleteResponse,
  UpdateAssetRef,
  CreateUpdateRequest,
  Update,
  CreateUpdateResponse,
  RollbackToEmbeddedEntry,
  Channel,
  ChannelListResponse,
  UpdateListResponse,
  RollbackRequest,
  RollbackToEmbeddedRequest,
  PromoteRequest,
  UpdateRolloutPatch,
} from './updates';

export {
  // Email codes and tickets for sign-up and re-verification
  EMAIL_VERIFICATION_PURPOSES,
  EMAIL_CODE_LENGTH,
  EMAIL_CODE_TTL_MS,
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_TICKET_TTL_MS,
  EMAIL_VERIFICATION_ERROR_CODES,
  emailAddressSchema,
  emailTicketSchema,
  emailVerificationStartRequestSchema,
  emailVerificationStartResponseSchema,
  emailVerificationConfirmRequestSchema,
  emailVerificationConfirmResponseSchema,
} from './accountEmail';

export {
  // Email code/link, password and authenticator sign-in
  EMAIL_SIGNIN_LINK_TTL_MS,
  SIGNIN_SECOND_FACTOR_TTL_MS,
  SIGNIN_SECOND_FACTOR_MAX_ATTEMPTS,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  SECOND_FACTOR_CODE_MAX_LENGTH,
  SIGN_IN_IDENTIFIER_MAX_LENGTH,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  TOTP_BACKUP_CODE_COUNT,
  SIGN_IN_ERROR_CODES,
  signInIdentifierSchema,
  passwordInputSchema,
  newPasswordSchema,
  secondFactorCodeSchema,
  emailSignInStartRequestSchema,
  emailSignInStartResponseSchema,
  emailSignInConfirmRequestSchema,
  emailSignInCodeSchema,
  normalizeEmailSignInCode,
  EMAIL_SIGNIN_LONG_CODE_ALPHABET,
  EMAIL_SIGNIN_LONG_CODE_LENGTH,
  emailSignInCollectRequestSchema,
  emailSignInLinkRequestSchema,
  emailSignInLinkResponseSchema,
  emailSignInPendingSchema,
  EMAIL_SIGNIN_CHOICE_TTL_MS,
  EMAIL_ACCOUNTS_MAX,
  emailSignInAccountOptionSchema,
  emailSignInChooseAccountSchema,
  emailSignInChooseRequestSchema,
  isEmailSignInChooseAccount,
  passwordSignInRequestSchema,
  secondFactorSignInRequestSchema,
  secondFactorRequiredSchema,
  signUpRequestSchema,
  isSecondFactorRequired,
  reauthProofSchema,
  REAUTH_ACTIONS,
  reauthEmailStartRequestSchema,
  passwordSetRequestSchema,
  signInMethodRemoveRequestSchema,
  emailChangeStartRequestSchema,
  emailSetRequestSchema,
  signInMethodsSchema,
  totpEnrollResponseSchema,
  totpConfirmRequestSchema,
  totpReauthRequestSchema,
  totpBackupCodesResponseSchema,
} from './signIn';

export type {
  EmailSignInStartRequest,
  EmailSignInStartResponse,
  EmailSignInConfirmRequest,
  EmailSignInCollectRequest,
  EmailSignInLinkRequest,
  EmailSignInLinkResponse,
  EmailSignInPending,
  EmailSignInAccountOption,
  EmailSignInChooseAccount,
  EmailSignInChooseRequest,
  EmailSignInStepResult,
  PasswordSignInRequest,
  SecondFactorSignInRequest,
  SecondFactorRequired,
  SignInStepResult,
  SignUpRequest,
  ReauthProof,
  ReauthAction,
  ReauthEmailStartRequest,
  PasswordSetRequest,
  SignInMethodRemoveRequest,
  EmailChangeStartRequest,
  EmailSetRequest,
  SignInMethods,
  TotpEnrollResponse,
  TotpConfirmRequest,
  TotpReauthRequest,
  TotpBackupCodesResponse,
  SignInErrorCode,
} from './signIn';

export {
  // Linking Commons to an account without a key (ADR 0029 D3)
  IDENTITY_LINK_STATUSES,
  IDENTITY_LINK_QR_PREFIX,
  identityLinkIdSchema,
  buildIdentityLinkQrPayload,
  parseIdentityLinkQrPayload,
  identityLinkCreateResponseSchema,
  identityLinkStateSchema,
  identityLinkProofRequestSchema,
  identityLinkCompleteRequestSchema,
} from './identityLink';

export type {
  IdentityLinkStatus,
  IdentityLinkCreateResponse,
  IdentityLinkState,
  IdentityLinkProofRequest,
  IdentityLinkCompleteRequest,
} from './identityLink';

export type {
  EmailVerificationPurpose,
  EmailVerificationStartRequest,
  EmailVerificationStartResponse,
  EmailVerificationConfirmRequest,
  EmailVerificationConfirmResponse,
  EmailVerificationErrorCode,
} from './accountEmail';

export {
  // Schemas — transparency log (checkpoints + inclusion proofs)
  transparencyCheckpointSignatureSchema,
  transparencyAnchorSchema,
  transparencyCheckpointSchema,
  transparencyInclusionProofSchema,
  transparencyCheckpointListSchema,
} from './transparency';

export type {
  TransparencyCheckpointSignature,
  TransparencyAnchor,
  TransparencyCheckpoint,
  TransparencyInclusionProof,
  TransparencyCheckpointList,
} from './transparency';

/* -------------------------------------------------------------------------- */
/*  Inference (Oxy↔data-plane) — issue #972                                        */
/* -------------------------------------------------------------------------- */

export {
  // The version of the contract SET; per-shape versions live in the data.
  INFERENCE_CONTRACT_VERSION,
} from './inference/version';

export {
  // Principal identifiers. `oxyAccountIdSchema` and `delegatedUserIdSchema`
  // are branded apart so a delegated end user can never become the payer.
  oxyAccountIdSchema,
  delegatedUserIdSchema,
  oxyApplicationIdSchema,
  oxyCredentialIdSchema,
  requestIdSchema,
  generationIdSchema,
  idempotencyKeySchema,
  inferenceEnvironmentSchema,
  // Wire primitives
  inferenceTimestampSchema,
  inferenceDateSchema,
  inferenceHttpsUrlSchema,
  sha256DigestSchema,
  // Catalogue references
  publisherSlugSchema,
  modelSlugSchema,
  modelIdSchema,
  modelRevisionLabelSchema,
  modelReferenceSchema,
  routingProfileIdSchema,
  routingProfileSlugSchema,
  inferenceProviderSlugSchema,
  deploymentIdSchema,
  inferenceRegionSchema,
  // The economic tier Oxy bounds a route by and Kaana reports (ADR 0038)
  inferenceFundingTierSchema,
  RESERVED_ALIA_PUBLISHER,
} from './inference/identifiers';

export type {
  OxyAccountId,
  DelegatedUserId,
  InferenceEnvironment,
  InferenceFundingTier,
  ModelReference,
  ModelId,
} from './inference/identifiers';

export {
  // Exact money and metered units — never floats, units never money.
  currencyCodeSchema,
  INFERENCE_MONEY_SCALE,
  exactDecimalSchema,
  moneySchema,
  USAGE_UNITS,
  usageUnitSchema,
  USAGE_SOURCES,
  usageSourceSchema,
  usageQuantitySchema,
  unitPriceSchema,
} from './inference/money';

export type {
  CurrencyCode,
  ExactDecimal,
  Money,
  UsageUnit,
  UsageSource,
  UsageQuantity,
  UnitPrice,
} from './inference/money';

export {
  // Canonical attribution: who pays, which app, which credential, which user.
  INFERENCE_SCOPES,
  inferenceScopeSchema,
  billingPrincipalSchema,
  authenticatedPrincipalSchema,
  inferenceAttributionSchema,
} from './inference/attribution';

export type {
  InferenceScope,
  BillingPrincipal,
  AuthenticatedPrincipal,
  InferenceAttribution,
} from './inference/attribution';

export {
  // Closed error vocabulary + retryability + a leak-proof provider passthrough.
  INFERENCE_ERROR_CODES,
  NON_RETRYABLE_INFERENCE_ERROR_CODES,
  inferenceErrorCodeSchema,
  upstreamErrorCategorySchema,
  safeErrorTextSchema,
  providerErrorPassthroughSchema,
  inferenceErrorSchema,
} from './inference/errors';

export type {
  InferenceErrorCode,
  UpstreamErrorCategory,
  ProviderErrorPassthrough,
  InferenceError,
} from './inference/errors';

export {
  embeddingVectorSchema,
  embeddingUsageSchema,
  embeddingSuccessSchema,
  embeddingFailureSchema,
  embeddingResponseSchema,
} from './inference/embeddings';

export type {
  EmbeddingVector,
  EmbeddingUsage,
  EmbeddingSuccess,
  EmbeddingFailure,
  EmbeddingResponse,
} from './inference/embeddings';

export {
  // Price versions and the snapshot a settled receipt keeps.
  priceVersionStatusSchema,
  priceVersionSchema,
  priceSnapshotSchema,
} from './inference/priceVersion';

export type { PriceVersionStatus, PriceVersion, PriceSnapshot } from './inference/priceVersion';

export {
  // The six distinct catalogue objects + the customer-safe projection.
  inferenceModalitySchema,
  inferenceOutputModalitySchema,
  reasoningEffortSchema,
  powerLevelSchema,
  modelPowerClassSchema,
  inferenceApiFormatSchema,
  realtimeSessionKindSchema,
  realtimeSessionTransportSchema,
  modelRealtimeCapabilitiesSchema,
  modelCapabilitiesSchema,
  modelLicenseSchema,
  modelProvenanceSchema,
  inferenceDataPolicySchema,
  availabilityScopeSchema,
  commercialPermissionSchema,
  modelDeprecationSchema,
  modelEvaluationResultSchema,
  modelSafetyMetadataSchema,
  modelPublisherSchema,
  catalogueModelSchema,
  modelRevisionSchema,
  inferenceProviderSchema,
  modelDeploymentSchema,
  routingProfileCandidateSchema,
  routingProfileSchema,
  cataloguePublisherSummarySchema,
  catalogueServingProviderSummarySchema,
  modelCatalogueEntrySchema,
} from './inference/catalogue';

export type {
  InferenceModality,
  InferenceOutputModality,
  ReasoningEffort,
  PowerLevel,
  ModelPowerClass,
  InferenceApiFormat,
  RealtimeSessionKind,
  RealtimeSessionTransport,
  ModelRealtimeCapabilities,
  ModelCapabilities,
  ModelLicense,
  ModelProvenance,
  InferenceDataPolicy,
  AvailabilityScope,
  CommercialPermission,
  ModelDeprecation,
  ModelEvaluationResult,
  ModelSafetyMetadata,
  ModelPublisher,
  CatalogueModel,
  ModelRevision,
  InferenceProvider,
  ModelDeployment,
  RoutingProfileCandidate,
  RoutingProfile,
  CataloguePublisherSummary,
  CatalogueServingProviderSummary,
  ModelCatalogueEntry,
} from './inference/catalogue';

export {
  // Routing policy: every control, plus the refinement that rejects a policy
  // no route could ever satisfy.
  routingTargetSchema,
  routingPolicyScopeSchema,
  routingFallbackPolicySchema,
  routingPolicySchema,
  routingPolicyReferenceSchema,
  effectiveSameModelDeployment,
  // What the data plane actually receives: the routes the policy authorized.
  authorizedRouteSchema,
} from './inference/routingPolicy';

export type {
  RoutingTarget,
  RoutingPolicyScope,
  RoutingFallbackPolicy,
  RoutingPolicy,
  RoutingPolicyReference,
  AuthorizedRoute,
} from './inference/routingPolicy';

export {
  // The signed Alia model release manifest (ingestion contract; no endpoint).
  aliaReleaseArtifactSchema,
  aliaReleaseSignatureSchema,
  aliaModelReleaseManifestSchema,
} from './inference/aliaModelRelease';

export type {
  AliaReleaseArtifact,
  AliaReleaseSignature,
  AliaModelReleaseManifest,
} from './inference/aliaModelRelease';

export {
  // Model documentation: the GPAI/EU AI Act record, the ingestion request that
  // accepts it beside a signed manifest, and the revision-scoped documentation
  // view a downstream developer reads.
  modelDistributionMethodSchema,
  modelSystemicRiskTierSchema,
  trainingComputeFlopsSchema,
  SYSTEMIC_RISK_COMPUTE_THRESHOLD_FLOPS,
  modelDownstreamDocumentationSchema,
  modelGpaiDocumentationSchema,
  modelLineDeclarationSchema,
  modelReleaseIngestionRequestSchema,
  modelReleaseIngestionResultSchema,
  modelDocumentationSchema,
} from './inference/modelDocumentation';

export type {
  ModelDistributionMethod,
  ModelSystemicRiskTier,
  ModelDownstreamDocumentation,
  ModelGpaiDocumentation,
  ModelLineDeclaration,
  ModelReleaseIngestionRequest,
  ModelReleaseIngestionResult,
  ModelDocumentation,
} from './inference/modelDocumentation';

export {
  // The normalized Oxy→data-plane request envelope.
  inferenceContentSourceSchema,
  inferenceContentPartSchema,
  inferenceToolCallSchema,
  inferenceMessageRoleSchema,
  inferenceMessageSchema,
  inferenceInputSchema,
  samplingParametersSchema,
  inferenceReasoningSchema,
  toolDefinitionSchema,
  toolChoiceSchema,
  responseFormatSchema,
  clientRequestMetadataSchema,
  inferenceRequestSchema,
  inferenceSpeechParametersSchema,
  inferenceAudioOutputParametersSchema,
} from './inference/request';

export type {
  InferenceContentSource,
  InferenceContentPart,
  InferenceToolCall,
  InferenceMessageRole,
  InferenceMessage,
  InferenceInput,
  SamplingParameters,
  InferenceReasoning,
  ToolDefinition,
  ToolChoice,
  ResponseFormat,
  ClientRequestMetadata,
  InferenceRequest,
  InferenceSpeechParameters,
  InferenceAudioOutputParameters,
} from './inference/request';

export {
  // Normalized SSE events.
  inferenceStreamStartEventSchema,
  inferenceStreamDeltaEventSchema,
  inferenceAudioMediaTypeSchema,
  MAX_INFERENCE_AUDIO_BYTES,
  inferenceStreamAudioEventSchema,
  inferenceStreamToolCallEventSchema,
  inferenceStreamUsageEventSchema,
  inferenceRouteSwitchDetailSchema,
  inferenceRouteSwitchReasonSchema,
  inferenceStreamRouteSwitchEventSchema,
  inferenceStreamErrorEventSchema,
  inferenceFinishReasonSchema,
  inferenceStreamDoneEventSchema,
  inferenceStreamEventSchema,
} from './inference/streamEvents';

export type {
  InferenceStreamStartEvent,
  InferenceStreamDeltaEvent,
  InferenceAudioMediaType,
  InferenceStreamAudioEvent,
  InferenceStreamToolCallEvent,
  InferenceStreamUsageEvent,
  InferenceRouteSwitchDetail,
  InferenceRouteSwitchReason,
  InferenceStreamRouteSwitchEvent,
  InferenceStreamErrorEvent,
  InferenceFinishReason,
  InferenceStreamDoneEvent,
  InferenceStreamEvent,
} from './inference/streamEvents';

export {
  // Realtime sessions: the signed session request, client commands, server events.
  MAX_REALTIME_AUDIO_FRAME_BASE64_LENGTH,
  MAX_REALTIME_SESSION_DURATION_MS,
  MAX_REALTIME_SESSION_AUDIO_BYTES,
  MAX_REALTIME_RESUME_WINDOW_MS,
  realtimeCommandIdSchema,
  realtimeItemIdSchema,
  realtimeResponseIdSchema,
  realtimeAudioFormatSchema,
  realtimeOutputModalitySchema,
  realtimeTurnDetectionSchema,
  realtimeInputTranscriptionSchema,
  realtimeTranslationSchema,
  realtimeSessionConfigSchema,
  realtimeSessionConfigUpdateSchema,
  realtimeSessionLimitsSchema,
  realtimeClientMetadataSchema,
  realtimeSessionRequestSchema,
  realtimeContentPartSchema,
  realtimeConversationItemSchema,
  realtimeResponseParametersSchema,
  realtimeSessionUpdateCommandSchema,
  realtimeItemCreateCommandSchema,
  realtimeItemDeleteCommandSchema,
  realtimeItemTruncateCommandSchema,
  realtimeInputAudioAppendCommandSchema,
  realtimeInputAudioCommitCommandSchema,
  realtimeInputAudioClearCommandSchema,
  realtimeResponseCreateCommandSchema,
  realtimeResponseCancelCommandSchema,
  realtimeSessionResumeCommandSchema,
  realtimeSessionCloseCommandSchema,
  realtimeClientCommandSchema,
  realtimeSessionCreatedEventSchema,
  realtimeSessionUpdatedEventSchema,
  realtimeSessionResumedEventSchema,
  realtimeCommandAcceptedEventSchema,
  realtimeItemAddedEventSchema,
  realtimeItemDoneEventSchema,
  realtimeItemDeletedEventSchema,
  realtimeItemTruncatedEventSchema,
  realtimeSpeechStartedEventSchema,
  realtimeSpeechStoppedEventSchema,
  realtimeInputAudioCommittedEventSchema,
  realtimeInputAudioClearedEventSchema,
  realtimeResponseCreatedEventSchema,
  realtimeOutputAudioDeltaEventSchema,
  realtimeOutputAudioDoneEventSchema,
  realtimeTranscriptSourceSchema,
  realtimeTranscriptDeltaEventSchema,
  realtimeTranscriptDoneEventSchema,
  realtimeTextDeltaEventSchema,
  realtimeToolCallEventSchema,
  realtimeResponseStatusSchema,
  realtimeResponseDoneEventSchema,
  realtimeErrorEventSchema,
  realtimeSessionCloseReasonSchema,
  realtimeSessionClosedEventSchema,
  realtimeServerEventSchema,
} from './inference/realtime';

export type {
  RealtimeAudioFormat,
  RealtimeOutputModality,
  RealtimeTurnDetection,
  RealtimeInputTranscription,
  RealtimeTranslation,
  RealtimeSessionConfig,
  RealtimeSessionConfigUpdate,
  RealtimeSessionLimits,
  RealtimeClientMetadata,
  RealtimeSessionRequest,
  RealtimeContentPart,
  RealtimeConversationItem,
  RealtimeResponseParameters,
  RealtimeClientCommand,
  RealtimeTranscriptSource,
  RealtimeResponseStatus,
  RealtimeSessionCloseReason,
  RealtimeServerEvent,
} from './inference/realtime';

export {
  // Reserve → settle → refund.
  usageReservationRequestSchema,
  usageReservationStatusSchema,
  usageReservationSchema,
  inferenceRequestOutcomeSchema,
  normalizedUsageReportSchema,
  usageReceiptSchema,
  usageRefundSubjectSchema,
  usageRefundReasonSchema,
  usageRefundSchema,
} from './inference/usage';

export type {
  UsageReservationRequest,
  UsageReservationStatus,
  UsageReservation,
  InferenceRequestOutcome,
  NormalizedUsageReport,
  UsageReceipt,
  UsageRefundSubject,
  UsageRefundReason,
  UsageRefund,
} from './inference/usage';

export {
  // BYOK connection metadata that structurally cannot carry a secret.
  providerConnectionScopeSchema,
  kaanaCredentialHandleSchema,
  kaanaCredentialOperationIdSchema,
  kaanaCredentialOperationActionSchema,
  kaanaCredentialIdentitySchema,
  kaanaCredentialCreateMutationSchema,
  kaanaCredentialRotateMutationSchema,
  kaanaCredentialRevokeMutationSchema,
  kaanaCredentialMutationSchema,
  kaanaCredentialCreateOutcomeRequestSchema,
  kaanaCredentialRotateOutcomeRequestSchema,
  kaanaCredentialRevokeOutcomeRequestSchema,
  kaanaCredentialOutcomeRequestSchema,
  kaanaCredentialAppliedOutcomeSchema,
  kaanaCredentialConflictOutcomeSchema,
  kaanaCredentialOutcomeSchema,
  kaanaCredentialValidationTaskSchema,
  kaanaCredentialValidationOutcomeStateSchema,
  kaanaCredentialValidationFailureCodeSchema,
  kaanaCredentialValidationOutcomeSchema,
  providerCredentialValidationOperationSchema,
  providerCredentialValidationDeploymentSchema,
  providerCredentialCustodyStateSchema,
  providerConnectionValidationSchema,
  providerConnectionStatusSchema,
  providerConnectionSchema,
} from './inference/providerConnection';

export type {
  ProviderConnectionScope,
  KaanaCredentialOperationAction,
  KaanaCredentialIdentity,
  KaanaCredentialMutation,
  KaanaCredentialOutcomeRequest,
  KaanaCredentialOutcome,
  KaanaCredentialValidationTask,
  KaanaCredentialValidationOutcome,
  ProviderCredentialValidationOperation,
  ProviderCredentialValidationDeployment,
  ProviderConnectionValidation,
  ProviderConnectionStatus,
  ProviderCredentialCustodyState,
  ProviderConnection,
} from './inference/providerConnection';

export {
  // Account-scoped billing: who pays, what they hold, what bounds them, and
  // how it reconciles against the payment processor. A grant and a purchase
  // are never one number — there is deliberately no total.
  BILLING_MODES,
  billingModeSchema,
  BILLING_PROFILE_STATUSES,
  billingProfileStatusSchema,
  autoRechargeSchema,
  billingProfileSchema,
  accountBillingStateSchema,
  BILLING_INVOICE_STATUSES,
  billingInvoiceStatusSchema,
  billingInvoiceSchema,
  EXTERNAL_PAYMENT_PROVIDERS,
  externalPaymentProviderSchema,
  EXTERNAL_PAYMENT_KINDS,
  externalPaymentKindSchema,
  externalPaymentSchema,
  AUTO_RECHARGE_STATUSES,
  autoRechargeStatusSchema,
  autoRechargeAttemptSchema,
  RECONCILIATION_DISCREPANCY_KINDS,
  reconciliationDiscrepancyKindSchema,
  RECONCILIATION_RUN_STATUSES,
  reconciliationRunStatusSchema,
  reconciliationDiscrepancySchema,
  reconciliationRunSchema,
  reconciliationReportSchema,
} from './inference/accountBilling';

export type {
  BillingMode,
  BillingProfileStatus,
  AutoRecharge,
  BillingProfile,
  AccountBillingState,
  BillingInvoiceStatus,
  BillingInvoice,
  ExternalPaymentProvider,
  ExternalPaymentKind,
  ExternalPayment,
  AutoRechargeStatus,
  AutoRechargeAttempt,
  ReconciliationDiscrepancyKind,
  ReconciliationRunStatus,
  ReconciliationDiscrepancy,
  ReconciliationRun,
  ReconciliationReport,
} from './inference/accountBilling';

export {
  // Product entitlements. Allowances are integer counts and money is an exact
  // decimal, so a plan allowance cannot be added to a balance.
  PRODUCT_PLAN_STATUSES,
  productPlanStatusSchema,
  LIVE_PRODUCT_PLAN_STATUSES,
  planAllowanceSchema,
  productPlanSchema,
  payAsYouGoEntitlementSchema,
  COST_CENTER_STATUSES,
  costCenterStatusSchema,
  costCenterSchema,
  costCenterSpendSchema,
  productEntitlementSchema,
} from './inference/entitlement';

export type {
  ProductPlanStatus,
  PlanAllowance,
  ProductPlan,
  PayAsYouGoEntitlement,
  CostCenterStatus,
  CostCenter,
  CostCenterSpend,
  ProductEntitlement,
} from './inference/entitlement';

export {
  // Economic treatment (I09): derived by the server, never sent by a caller.
  INFERENCE_ECONOMIC_TREATMENTS,
  inferenceEconomicTreatmentSchema,
  PROVIDER_COST_SOURCES,
  providerCostSourceSchema,
  costCenterUsageSchema,
} from './inference/economics';

export type {
  InferenceEconomicTreatment,
  ProviderCostSource,
  CostCenterUsage,
} from './inference/economics';

export {
  AUTONOMY_LEVELS,
  CAPABILITY_PACKAGES,
  autonomyLevelSchema,
  capabilityPackageSchema,
  actorRefSchema,
  executionActorRefSchema,
  foregroundExecutionAuthorizationInputSchema,
  firstPartyExecutionAuthorizationInputSchema,
  firstPartyTaskInputSchema,
  resourceRefSchema,
  toolGrantOverrideSchema,
  grantLimitSchema,
  capabilityCatalogBindingSchema,
  executionAuthorizationRefSchema,
  capabilityCoordinatorSchema,
  capabilityTicketRequestSchema,
  delegationGrantSchema,
  AGENT_REQUESTER_CEILING_AUTONOMY,
  agentRequesterCeilingWriteSchema,
  agentRequesterCeilingSchema,
  APPLICATION_AGENT_AVAILABILITIES,
  applicationAgentAvailabilitySchema,
  applicationAgentWriteSchema,
  applicationAgentSchema,
  agentAvailabilitySchema,
  automationTriggerSchema,
  automationActorSelectionSchema,
  automationDataFlowSchema,
  automationDefinitionSchema,
  capabilityTicketClaimsSchema,
  invocationPrincipalSchema,
  policyDecisionSchema,
  auditResultSchema,
  auditEventSchema,
  CATALOG_TOOL_ACTOR_TYPES,
  CATALOG_TOOL_DEFAULT_ACTORS,
  catalogToolActorTypeSchema,
  catalogToolActors,
  catalogToolAllowsActor,
  catalogToolSchema,
  catalogEventSchema,
  catalogFeatureSchema,
  CATALOG_INTERNAL_TRANSPORTS,
  appCapabilityCatalogSchema,
  catalogRegistrationSchema,
  normalizedAppEventSchema,
} from './agency';

export type {
  AutonomyLevel,
  CapabilityPackage,
  ActorRef,
  ExecutionActorRef,
  ForegroundExecutionAuthorizationInput,
  FirstPartyExecutionAuthorizationInput,
  FirstPartyTaskInput,
  ResourceRef,
  ToolGrantOverride,
  GrantLimit,
  CapabilityCatalogBinding,
  ExecutionAuthorizationRef,
  CapabilityCoordinator,
  CapabilityTicketRequest,
  DelegationGrant,
  AutomationTrigger,
  AutomationActorSelection,
  AutomationDefinition,
  CapabilityTicketClaims,
  InvocationPrincipal,
  PolicyDecision,
  AuditEvent,
  CatalogTool,
  CatalogToolActorType,
  CatalogEvent,
  AppCapabilityCatalog,
  CatalogFeature,
  CatalogInternalTransport,
  AgentRequesterCeilingWrite,
  AgentRequesterCeiling,
  AgentRequesterCeilingAutonomy,
  ApplicationAgentAvailability,
  ApplicationAgentWrite,
  ApplicationAgent,
  AgentAvailability,
  CatalogRegistration,
  NormalizedAppEvent,
} from './agency';

export {
  catalogInvocationPathParameters,
  catalogInvocationsOverlap,
  catalogInvocationTemplatesEquivalent,
  findOverlappingCatalogInvocations,
  matchCatalogInvocation,
  resolveCatalogInvocation,
} from './capabilityInvocation';

export type {
  CatalogInvocationMatch,
  CatalogInvocationTemplate,
  ResolvedCatalogInvocation,
} from './capabilityInvocation';

export {
  emailContextAddressSchema,
  emailContextMailboxSchema,
  emailContextMessageSchema,
  emailAgentContextSchema,
} from './emailAgentContext';

export type {
  EmailContextAddress,
  EmailContextMailbox,
  EmailContextMessage,
  EmailAgentContext,
} from './emailAgentContext';

export {
  inboxComposeRequestSchema,
  inboxDailyBriefRequestSchema,
  inboxDailyBriefResponseSchema,
  INBOX_DAILY_BRIEF_SECTIONS,
  inboxNaturalSearchRequestSchema,
  inboxMessageInferenceParamsSchema,
  inboxInferenceTextResponseSchema,
  inboxNaturalSearchResponseSchema,
  inboxSmartRepliesResponseSchema,
  inboxThreadSummaryResponseSchema,
  inboxInferenceStreamEventSchema,
} from './inference/inbox';

export type {
  InboxComposeRequest,
  InboxDailyBriefRequest,
  InboxDailyBriefResponse,
  InboxDailyBriefSection,
  InboxInferenceTextResponse,
  InboxNaturalSearchResponse,
  InboxSmartRepliesResponse,
  InboxThreadSummaryResponse,
  InboxInferenceStreamEvent,
} from './inference/inbox';
export * from './externalIdentity';
export * from './linkedAccounts';
export * from './federationInstanceFetch';
export * from './federationFollow';
export * from './accountAccess';
export * from './notifications';
export * from './email/messages';
export * from './stickers';
export * from './consoleOnboarding';
export * from './termsNotice';

export {
  productDefinitionSchema,
  subjectProductAccessQuerySchema,
  productBenefitSchema,
  productOfferSchema,
  productSubscriptionSourceSchema,
  productAccessGrantSchema,
  subjectProductGrantSnapshotSchema,
  productOfferSegmentSchema,
  subjectProductAccessSchema,
} from './products/access';
export type {
  ProductDefinition,
  SubjectProductAccessQuery,
  SubjectProductGrantSnapshot,
  ProductBenefit,
  ProductOffer,
  ProductSubscriptionSource,
  ProductAccessGrant,
  ProductOfferSegment,
  SubjectProductAccess,
} from './products/access';
export { PRODUCT_ACCESS_CHANGED_EVENT } from './client/products';
export { meteredGenerationSchema, type MeteredGeneration } from './inference/economics';

export {
  canonicalCapabilityJson,
  inputSatisfiesCapabilityLimits,
  isLoopbackOrigin,
} from './capabilityBindings';

export { isTrustedApplication } from './client/trustedApplication';

// The short code a device sign-in shows for a person to type (`BCDF-2345`).
export {
  DEVICE_USER_CODE_ALPHABET,
  DEVICE_USER_CODE_LENGTH,
  formatDeviceUserCode,
  formatDeviceUserCodeInput,
  isDeviceUserCode,
  normalizeDeviceUserCode,
} from './client/deviceUserCode';

export * from './agentKeys';
export * from './organizationIdentityKey';
export {
  productSubscriptionSummarySchema,
  productSubscriptionsResponseSchema,
  subscriptionCreditGrantSchema,
  subscriptionCreditGrantsResponseSchema,
  cancelProductSubscriptionSchema,
  productSubscriptionCancellationResultSchema,
  type ProductSubscriptionSummary,
  type SubscriptionCreditGrant,
  type ProductSubscriptionCancellationResult,
} from './products/billing';

export {
  personalPlanDisplayPriceSchema,
  personalPlanCatalogueSchema,
  productPlanCatalogueSchema,
  type ProductPlanCatalogue,
  type PersonalPlanCatalogue,
} from './products/plans';
export * from './products/checkout';
export * from './organizations';

export * from './safety';

export * from './serviceToken';

export * from './applicationRoles';
export * from './contentClaims';
export * from './moderationStatements';
export * from './authorityOrders';

export * from './appAssertions';
export * from './platformSession';

export * from './products/one';
export * from './products/plus';
export * from './products/creditPricing';
export * from './mentionBoostCredit';

export {
  USER_PROFILE_COLORS,
  USER_PROFILE_COLOR_PRESETS,
  FREE_USER_PROFILE_COLOR_PRESETS,
} from './profileColors.generated';

export {
  utf16MinLength,
  utf16MaxLength,
  utf16Length,
  isoDateTime,
  urlCheck,
} from './stringChecks';

export { integerCheck, safeNumberCheck } from './numberChecks';

export { campaignAttributionSchema } from './campaignAttribution';
export type { CampaignAttribution } from './client/campaignAttribution';

export {
  APPLICATION_ACCOUNT_REGISTRATION_BATCH_MAX,
  APPLICATION_ACCOUNT_TOTAL_MAX_AGE_SECONDS,
  applicationAccountRegistrationRequestSchema,
  applicationAccountRegistrationResponseSchema,
  applicationAccountTotalSchema,
} from './applicationAccounts';
export type {
  ApplicationAccountRegistrationRequest,
  ApplicationAccountRegistrationResponse,
  ApplicationAccountTotal,
} from './applicationAccounts';

export * from './postalAddresses';

export * from './keychain';

// Aid decisions (ADR 0071). No field of any of these carries ethos.
export {
  AID_LANGUAGE_PATTERN,
  AID_OUTCOMES,
  AID_REASON_MAX_LENGTH,
  AID_RULE_ID_PATTERN,
  AID_RULE_TEXT_MAX_LENGTH,
  AID_RULES_MAX,
  aidDecisionListSchema,
  aidDecisionSchema,
  aidProgramSchema,
  aidRuleSchema,
  recordAidDecisionSchema,
  staffAidDecisionListSchema,
  staffAidDecisionSchema,
} from './aid';
export type {
  AidDecision,
  AidDecisionList,
  AidOutcome,
  AidProgram,
  AidRule,
  RecordAidDecisionInput,
  StaffAidDecision,
  StaffAidDecisionList,
} from './aid';

// Applicant-requested aid review (ADR 0072).
export {
  AID_ACTIVITY_MAX,
  AID_ACTIVITY_TEXT_MAX_LENGTH,
  AID_APPEAL_TEXT_MAX_LENGTH,
  AID_CASE_DATA_RETENTION_DAYS,
  AID_CRITERION_FINDINGS,
  AID_JURY_OUTCOMES,
  AID_REVIEW_CONSENT_VERSION,
  AID_REVIEW_STATUSES,
  aidJuryDecisionSchema,
  aidReviewSchema,
  appealAidReviewSchema,
  ownAidReviewSchema,
  requestAidReviewSchema,
  staffAidReviewListSchema,
} from './aidReview';
export type {
  AidCriterionFinding,
  AidJuryDecision,
  AidJuryOutcome,
  AidReview,
  AidReviewStatus,
  AppealAidReviewInput,
  OwnAidReview,
  RequestAidReviewInput,
  StaffAidReviewList,
} from './aidReview';
export * from './appProfiles';
export * from './accountDeletionOrganizations';
export { ACCOUNT_DELETION_ERROR_CODES } from './client/accountDeletion';
export type { AccountDeletionErrorCode } from './client/accountDeletion';

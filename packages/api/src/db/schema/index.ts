/**
 * Drizzle Schema Barrel
 *
 * One module per table under `src/db/schema/`, each re-exported from here.
 * This file is the single entry point that `drizzle.config.ts` generates
 * migrations from AND the object `config/postgres.ts` hands to `drizzle()` for
 * the relational query API — a table that is not re-exported here is invisible
 * to both, so it gets neither a migration nor a typed query.
 *
 * Only TABLE modules belong here. `deferredForeignKeys.ts` and
 * `protectedColumns.ts` are schema support, imported directly by the code that
 * needs them; the shared column builders they and every table use
 * (`createdAt`, `generatedId`, `timestamptz`, ...) live in `@oxy.so/db`.
 *
 * The conventions every table follows — naming, ids, enums, timestamps, foreign
 * keys, expiry, protected columns — are in `CONVENTIONS.md`. Read it before
 * adding a table.
 */
export * from './accountBalances';
export * from './accountClosureFences';
export * from './agency';
export * from './accountMembers';
export * from './apiKeyUsageEvents';
export * from './appAffinityEdges';
export * from './applicationAccountRegistrations';
export * from './appAffinitySeenEvents';
export * from './appCategories';
export * from './appEndorsementEdges';
export * from './appGrants';
export * from './appListingScreenshots';
export * from './appListings';
export * from './appReviewReplies';
export * from './appReviews';
export * from './appUpdateAssets';
export * from './appUpdates';
export * from './appUserSignals';
export * from './applicationAgents';
export * from './applicationRecognition';
export * from './appAssertionChallenges';
export * from './appAttestKeys';
export * from './applicationCredentialAuditEvents';
export * from './applicationCredentials';
export * from './applicationRoles';
export * from './applicationWorkloadIdentities';
export * from './applicationModerationTrust';
export * from './applications';
export * from './applicationInferenceLimits';
export * from './authChallenges';
export * from './authCodes';
export * from './authSessions';
export * from './billingAutoRechargeAttempts';
export * from './billingExternalPayments';
export * from './billingInvoices';
export * from './billingLedgerEntries';
export * from './billingProfiles';
export * from './billingReconciliation';
export * from './billingStripeEvents';
export * from './billingSubscriptions';
export * from './billingTransactions';
export * from './blocks';
export * from './bookmarks';
export * from './bundles';
export * from './civicNonces';
export * from './conductStrikes';
export * from './consoleOnboarding';
export * from './contacts';
export * from './contentClaims';
export * from './deviceAccountContexts';
export * from './deviceCredentials';
export * from './deviceJoinCodes';
export * from './devicePrincipalBackfillConflicts';
export * from './devicePrincipals';
export * from './deviceSessionAccounts';
export * from './deviceSessions';
export * from './domainVerifications';
export * from './emailFilterActions';
export * from './emailFilterConditions';
export * from './emailFilters';
export * from './emailTemplates';
export * from './emailOutbox';
export * from './emailSuppressions';
export * from './emailSavedSearches';
export * from './emailUnsubscribedSenders';
export * from './federationKeyPairs';
export * from './fileAccessGrants';
export * from './fileEventDeliveries';
export * from './fileIngests';
export * from './fileLifecycleSweeps';
export * from './filePlaySessions';
export * from './fileReferenceReconciliations';
export * from './fileReferences';
export * from './fileRenditionRequests';
export * from './fileSources';
export * from './fileUploadSessions';
export * from './fileVariants';
export * from './files';
export * from './followNamespaces';
export * from './followTargetKinds';
export * from './followTargets';
export * from './followRelationships';
export * from './followApplicationOverrides';
export * from './followEvents';
export * from './githubTrustedPublishers';
export * from './identityBackups';
export * from './identityBackupOptOuts';
export * from './keychain';
export * from './identityProofChallenges';
export * from './emailVerifications';
export * from './emailSignInRequests';
export * from './userPasswords';
export * from './userTotp';
export * from './signInChallenges';
export * from './identityLinkRequests';
export * from './identityBindings';
export * from './inferenceCatalogueSync';
export * from './inferenceDeployments';
export * from './inferenceDeploymentRoutingScores';
export * from './inferenceModelEvaluations';
export * from './inferenceModelGpaiDocumentation';
export * from './inferenceModelReleaseArtifacts';
export * from './inferenceModelReleaseSignatures';
export * from './inferenceModelReleases';
export * from './inferenceModelRevisions';
export * from './inferenceModels';
export * from './inferenceMeteredUsage';
export * from './kaanaGrants';
export * from './inferenceModelPowerClasses';
export * from './inferenceProviderConnectionAuditEvents';
export * from './inferenceProviderCostAttempts';
export * from './inferenceProviderConnections';
export * from './inferenceProviderCredentialOperations';
export * from './inferenceProviderCredentialValidations';
export * from './inferenceProviders';
export * from './inferencePublishers';
export * from './inferenceRouteSwitchEvents';
export * from './inferenceRoutingPolicies';
export * from './inferenceRoutingPolicyFallbacks';
export * from './inferenceRoutingPolicyPriceCaps';
export * from './inferenceRoutingPolicyVersions';
export * from './inferenceRoutingProfileCandidates';
export * from './inferenceRoutingProfiles';
export * from './inferenceSlug';
export * from './inferenceSpendAnomalies';
export * from './inferenceTokenAnomalies';
export * from './inferenceUsageDailyRollups';
export * from './inferenceUsageEvents';
export * from './internalCostCenters';
export * from './labels';
export * from './mailboxes';
export * from './peopleSearch';
export * from './messageAttachments';
export * from './messageRecipients';
export * from './messages';
export * from './mcpOAuth';
export * from './moderationEffects';
export * from './moderationPolicies';
export * from './moderationPolicySeverityRules';
export * from './moderationPolicyStandingThresholds';
export * from './nodeIngestWitnesses';
export * from './normalizedAppEventOutbox';
export * from './notifications';
export * from './personhoodStatuses';
export * from './personhoodVouches';
export * from './priceVersions';
export * from './pushTokens';
export * from './reminders';
export * from './repoHeads';
export * from './reporterReputationProfiles';
export * from './reputationBalances';
export * from './reputationTransactions';
export * from './restrictions';
export * from './reviewerReputationProfiles';
export * from './securityActivities';
export * from './senderAvatars';
export * from './serviceActingAsRevocations';
export * from './sessions';
export * from './signedRecords';
export * from './spendingLimits';
export * from './subscriptions';
export * from './topicRelations';
export * from './topics';
export * from './transactions';
export * from './transparencyCheckpoints';
export * from './updateAssets';
export * from './updateChannelRollbacks';
export * from './updateChannels';
export * from './usageReceipts';
export * from './usageRefunds';
export * from './usageReservations';
export * from './userAnalytics';
export * from './userAncestors';
export * from './userAppData';
export * from './userAuthMethods';
export * from './userCredits';
export * from './userFollows';
export * from './userLinkMetadata';
export * from './userLocations';
export * from './userNodes';
export * from './userVerifiedDomains';
export * from './users';
export * from './validationRequests';
export * from './validationVotes';
export * from './validatorAffinities';
export * from './verifiableCredentials';
export * from './wallets';
export * from './externalIdentities';
export * from './userLinkedAccounts';
export * from './federatedAccountMoves';

export * from './externalIdentityMetaProofs';
export * from './families';
export * from './accountEvents';
export * from './storageObjectDeletions';
export * from './stickers';

export * from './productAccess';
export * from './productProviderEvidence';

export * from './serviceActingAsAuthorityEpochs';
export * from './firstPartyDelegationActivity';
export * from './billingCreditGrants';
export * from './personalPlanCheckoutIntents';

export * from './storageByteReservations';
export * from './productProviderRefunds';
export * from './organizationProfiles';
export * from './organizationIdentityKeys';
export * from './personalIdentityKeyRetirements';
export * from './supervision';
export * from './accountInvitations';
export * from './applicationInvitationEmails';

export * from './accountAcquisition';
export * from './managedApplicationDeployments';

export * from './postalAddresses';

export * from './inferenceAuthorityFences';

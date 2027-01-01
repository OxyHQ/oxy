# Organization directory: SDK and UI integration

See [ADR 0039](../adr/0039-canonical-organization-directory.md). Every ID below is the actual Oxy account ID. Types and runtime schemas are exported from `@oxy.so/contracts` (`Organization`, `CreateOrganization`, `OrganizationType`, `ORGANIZATION_TYPES`, `createOrganizationSchema`, `organizationSchema`).

## Public discovery

`oxy.organizations.search({query,organizationType?,limit?,cursor?})` returns `{items,nextCursor}`; search matches case-insensitive prefixes of the canonical public name, handle, legal name and aliases through an indexed derived projection. Limit is 1–50. Cursors are bound to query and classification.

`get(accountId)` returns an organization or typed `not_found` (404). `batch({ids})` accepts 1–100 IDs and returns `{items:[{requestedAccountId,organization}],missingIds}`; each organization carries its canonical `accountId`. These methods support anonymous callers, validate responses and do not cache privacy/lifecycle decisions. A nullable `username` supports profile links. An avatar is an Oxy file reference, not an arbitrary external URL.

Use query-cache keys scoped under `['oxy','organizations']`; invalidate the directory prefix after create/update/curation/claim review. There is no SDK-owned React hook or second organization cache. Render `claimStatus:'unclaimed'` visibly. Never use it as permission to edit.

## Existing shared account UI

`oxy.accounts.create({kind:'organization',username,name:{displayName},organizationType:'business',...})` creates a genuinely managed account under the existing permission rules. `oxy.accounts.update(accountId,{organizationType})` changes classification through existing `account:update` authority. Other account kinds reject organizationType. Account-node responses retain their existing identity shape; fetch `organizations.get(accountId)` to show the subtype rather than adding a second subtype column.

Organization titles use `organizationNameSchema` and `ORGANIZATION_NAME_MAX_LENGTH` (300) for directory writes, managed account creation/update and generic profile edits. Use those exports in form validation and input limits; human-name normalization must not strip company punctuation or digits. Other account kinds retain their existing name policy.

CreateAccountScreen should search/select an existing organization before offering a new managed account. Choosing an unclaimed existing result starts a claim; it never creates a duplicate or assigns ownership by name. A separate directory-add action calls `organizations.create({name,organizationType,...})`, which creates an unclaimed entry and grants no capabilities. Existing organization managers use `organizations.update(accountId,changes)` for the canonical legal/name/alias/website fields.

## Claim and staff review UI

The shared Create Account screen searches the directory before offering a new managed organization account. Its separate directory-add action explicitly grants no ownership. Manage Account links organization details to the existing account settings permission check; canonical names, classification and website edits go through `organizations.update`.

Personal accounts can track their access requests in Manage Account. The review entry loads the private staff queue only after an explicit action; Oxy rechecks authority on every request. Selecting a pending request reads its private evidence, and approve/reject requires a review evidence reference. Self-review is disabled and refused by the API. A conflict requires refreshing the queue. Revoked access hides cached private evidence and review actions, including after a previously successful read. `packages/services/__tests__/screens/OrganizationDirectory.test.tsx` covers these flows.


- `claim(accountId,{evidenceReference})` creates or returns the caller's pending request. It changes no permissions.
- `myClaims({status?,limit?,cursor?})` and `myClaim(claimId)` expose only the authenticated personal user's requests.
- Staff use `reviewClaims(...)` and `reviewClaimDetail(claimId)` to read the private evidence queue.
- `reviewClaim(claimId,{decision:'approved'|'rejected',evidenceReference})` requires fresh staff authority and independent review. Approval grants owner membership on the existing account ID atomically.
- `curate(accountId,{changes?,status?:'active'|'inactive'|'suppressed',evidenceReference})` lets staff correct neutral facts or moderate visibility. It does not claim the account. Claimed factual edits remain with its managers.
- `merge(sourceId,{targetAccountId,evidenceReference})` is staff-only and rejects a source with ownership/operating history or pending claims.
- Without a staff session, an operator merges duplicates with `packages/api/src/scripts/merge-directory-organizations.ts --operator <user> --reason <text> <source>=<target>... [--confirm]`: the same `mergeOrganizations`, so every refusal above applies, with the operator (who must hold `accounts.moderate` on Oxy Accounts, ADR 0056) recorded as the reviewer and `--reason` as the evidence reference. Dry run by default: each pair runs through the service in a transaction that is rolled back. An account cannot be both a source and a target in one run.

Evidence references must point to the private reviewed case or immutable source archive. They are absent from public organization responses. User-facing errors use the shared closed lower-snake-code schema. A missing entity is indistinguishable from a suppressed/private entity to public clients.

## Service ingestion and migration

`OxyServer.organizations.importBatch({namespace,items:[{externalId,organization,evidenceReference,avatarFileId?}]})` requires service auth, the privileged `organizations:import` scope and exact application capability `organizations:import:<namespace>`. The SDK uses its canonical service lane. Result: `{items:[{externalId,accountId,created}]}`. Maximum 100 items/512 KiB; repeated external IDs in one batch are rejected. The transaction is all-or-nothing, and retries reuse mappings without changing existing identity fields. Attach a source image only after verifying it is a public Oxy asset owned by the importing app's owner account.

Only staff can call `importExternal({namespace,externalId,accountId?,organization,evidenceReference,avatarFileId?})` to link a reviewed pre-existing account, or `resolveExternal({namespace,externalId})` for a read-only migration probe. An existing external mapping cannot be reassigned to a conflicting canonical account. Never infer a merge from matching names or automatically turn imported domains into verified domains.

## Deployment handoff

Homiio imports into namespace `homiio`. The application grant is reviewed source: Homiio's spec in `packages/api/src/scripts/seedOxyApplicationsSpecs.ts` declares the `organizations:import` scope and the exact namespace capability `organizations:import:homiio` (`organizationImportApplicationCapability`). The import itself runs only on Homiio's attested ECS WORKER role (`oxy-homiio-worker-task`), whose workload binding names `organizations:import` (`scripts/bind-workload-identity.ts`); the API role does not. The route checks both the scope and the capability on the live principal. No service secret is created. This provisioning must precede enabling Homiio ingestion/backfill.

The Clarity Backend application's spec in the same seed declares `https://api.clarity.surf/webhooks/oxy/account-events`. The seed sets a declared webhook and rotates its secret when it changes. Deploy the receiving signed-SET handler before changing the endpoint.

Kids settings will be a separate supervised-personal policy namespace. UI must not infer guardianship from account membership or family organizer status; central enrollment/approval contracts are required before exposing supervision controls.

## Sensitive personal profile detail

`oxy.safety.profileAccess({subjectAccountId},{accessToken})` is the central access decision for cross-product profile detail such as Clarity Experience. An `OxyServer` caller must explicitly pass the original incoming user bearer, or `null` for an anonymous visitor. The SDK never substitutes a backend service identity, refreshes this explicit credential into another account, or accepts a viewer ID. A browser client can omit options to use its current user context.

Response: `{allowed,reason,policyVersion:'1'}`. Reasons are `public`, `owner`, `private`, `blocked`, `unavailable`. Private or profile-hidden details are owner-only; current Oxy follows are unilateral and do not grant consent. Either direction of a block denies access. Missing, archived and restricted accounts deny access. Errors must fail closed; response caching is disabled. The API exposes neither date of birth nor guardian IDs. This primitive does not enable supervised mode by itself.

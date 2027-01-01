# Services UI: migration to Bloom

`@oxy.so/services`' React UI (`src/ui/`) moved into the package's Bloom modules (`ui/`, `bloom.json`), ported from the React code.
**Done in 17.0.0:** `packages/services` has no React, Expo or React Native left. The pieces below still marked **twin**, **partial**
or **none** were deleted with the rest: no consumer of 16.x needed them, and the React apps that use them (oxy's `accounts`,
`auth`, `commons`, Gemies' React SDK and the other Expo apps) keep them from the 15.x they pin until they are on Bloom. Their Bloom
port comes with the app that needs it. The tables are the record of what was ported.

Who uses a piece on `main` today: **M** Mention (`packages/frontend`), **G** Gemies (`packages/app`, `packages/sdk`), **O** oxy's
own apps (`accounts`, `commons`, `console`, `auth`). Status: **done** (Bloom twin with tests, React deleted), **twin** (Bloom twin,
React not deleted yet), **partial**, **web** (the center opens its page of `accounts.oxy.so` until it is ported), **none**.

## Count

| | total | done or twin | left |
| --- | --- | --- | --- |
| Screens (`screens/`, routes) | 46 | 46 | 0 |
| Components (`components/`, top level and folders) | 57 | 24 | 33 |
| Navigation (sheet router, routes, surfaces) | 1 | partial | the React router holds only the React `AccountDialog` surface now; it goes with the React provider |

## Bloom modules

| Module | What |
| --- | --- |
| `ui/OxyAccountUI` | sign-in and sign-up screens and models, `DialogScreen` (every Oxy dialog and account screen under Bloom's header: the top toolbar the dialog or sheet ends with its close, Back, the screen's action and the large title that collapses into the bar) |
| `ui/OxyAccountSheet` | the app's one root (`OxyAccountSheet`): the sign-in dialog and the account center; `ProfileButton`, `OxyAccountMenu` (with `StorageCard`), `OxySignInButton`, `TermsNoticeBanner`, `OxyFilePicker` (an app's route that picks the person's files: `await present(Route.x)`, completed with `[OxyFile]`) |
| `ui/OxyAccountCenter` | the account center: its router (`OxyAccountCenter` over core's `OxyAccount.screens`), its screens, the profile editor (`ProfileFieldEditor`), sign-in & security (`AccountSecurity`, `ReauthStep`: the proof a sensitive change carries), supervision (`Supervision`, `SupervisionStore`) and the person's files (`OxyFiles`: the library, trash, picks, uploads and apps with access, with no view) |
| `ui/OxyAccountData` | the account's data reads that are not screens (Accounts' pages): `SecurityActivity` (paged), `Devices` (and remove), `Billing` (subscription, payments, wallet and its transactions, Oxy One's personal plans and the price each shows; the paid sources are the center's `productPlusSubscriptions`, now with every offer and `canManage`), `Agency` (catalogues, grants, policies, authorizations, audit, and their writes), `Connections` (connected apps and MCP clients with revoke, first-party activity), `AccountRecords` (root status, the data export saved as a file, privacy counts, storage, managed accounts). Each is a public model, its decoder, its address and its call over `OxyAccount.send`; `AccountData.test.bloom` holds the decoders |
| `ui/OxyFollow` | the people follow buttons and the app's one follow store (`OxyFollows`: batched status reads, optimistic writes); the target button (`OxyFollowTargetButton`) and its store (`OxyFollowTargets`) |

Core (`packages/core`, `OxyHost/OxyAccount`) holds the center's stack (`showScreen`, `pushScreen`, `popScreen`, `closeScreens`), whether the account menu is open (`openMenu`, `closeMenu`), the
account's calls the screens make (`send`, `updateProfile`, `reloadUser`) and the device's accounts (`OxyClient/DeviceDirectory`:
`refreshDirectory`, `activateContext`, `signOutContext`, `signOutPrincipal`, and `registerAndActivate` after a deliberate sign-in), over
`SessionClient`'s endpoints (`/session/device/directory`, `activate`, `state`, `add`, `switch`, `signout`) and session model. Strings come from core's dictionaries
(`scripts/bloom-strings.mjs` → `Resources/Localizable`).

## Screens

| React screen | Users | Status | Bloom |
| --- | --- | --- | --- |
| ManageAccount | M O | done | `ManageAccountScreen`, Billing for a premium account or an active subscription (with the organization access requests and the staff review, `OrganizationClaims`; Switch account opens the account menu through core's `account.openMenu()`, which the app's `ProfileButton` presents; Download your data opens `accounts.oxy.so/data`: Bloom saves no file yet) |
| Preferences | M | done | `PreferencesScreen` (with the display currency select, `DisplayCurrencySelector`) |
| Notifications | M O | done | `NotificationsScreen` |
| LanguageSelector | M G | done | `LanguageSelectorScreen` |
| ConnectedApps | | done | `ConnectedAppsScreen` (a list on the page's background, `AccountScreenFrame`'s `surface`, as `TrustLeaderboardScreen`) |
| HelpSupport | | done | `HelpSupportScreen` (Ask Gemies when the app passes it) |
| ReportBug | | done | `ReportBugScreen` |
| LegalDocuments | | done | `LegalDocumentsScreen` |
| SearchSettings | | done | `SearchSettingsScreen` |
| AppInfo | M | done | `AppInfoScreen` (no npm entry rows, no window size: Bloom reads none) |
| AccountDialog (`OxyAccountDialogScreen`) | M G O | twin | `OxyAccountDialog`, `OxyAccountMenu` |
| SignIn/SignUp panels | M G O | twin | `OxyAccountUI` |
| EditProfile, EditProfileField, ProfileLinksEditor, ProfileLinkForm, `useProfileEditing`, `linkFormat` | M O | done | `EditProfileScreen`, `EditProfileFieldScreen` over `ProfileFieldEditor` (the phone is Bloom's `PhoneInput`, the links' chips move by drag, arrow keys or a screen reader's actions in Bloom's `SortableChipRow`; a person's name admits Bloom's letters of any script, the server holds the scripts' allowlist) |
| FileManagement, FileTrash (+ `screens/fileManagement`, `components/fileManagement`, photogrid) | M | done | `FileManagementScreen` (its title in the bar with the count under it, the file type as glyphs, Bloom's `Option(…).leadingView(…).iconOnly()`, the sort, trash and upload in one row, the rows' round actions, 12 in from the sides; the library a page at a time, its tiles in one batch, the file type, sort, search, count and size; rows, or the photos by day three to a row; the system's document picker, the review and the multipart upload; in a picker a press picks, or several are chosen and confirmed, given the picker's visibility and link; an image-only picker's square grid on black), `FileTrashScreen` (restore, delete permanently, asked again while an app uses the file), `FileViewerScreen` (an image, a text, else its download; the details, the apps with access and their revoke; Download, Move to trash) over `OxyFiles`; `OxyFilePicker` for an app's route (Mention's media pickers when it wires them). The photos' rows are not justified by their shapes (Bloom's `.flex` takes no weight); a download opens the file's URL (Bloom saves no file); the search is a field with the search glyph, as the Trust FAQ's (Compose's `Search` draws no label or placeholder yet); the React browse selection (bulk trash and visibility) had no way to start and is not drawn |
| ChangeAvatar, AvatarCrop | O | done | `ChangeAvatarScreen` (the device's photos through `PhotoPicker`, the Oxy files through `FileManagementScreen`'s image-only picker, a pick going on to the crop, Remove) and `AvatarCropScreen` (the circle, Zoom out/in, Reset to center, Use photo: `ImageManipulator` crops and writes the 512 JPEG, `POST /assets/upload`, the picture written for the account or an operated account from its settings) over `AvatarCrop`. Not yet: dragging and pinching the image (Bloom's `.drag`/`.pinch` are not drawn by the DOM or Android) and Take a picture (Bloom opens no system camera). The React screens, `useAvatarPicker` and the providers' `openAvatarPicker` are deleted |
| Profile, FollowersList, FollowingList, UserList | M O | done | `ProfileScreen`, `UserListScreen` (`ProfileReads`, which also holds the profile search apps call, `searchProfiles`: core's `users.search`, `GET /profiles/search`), with `OxyFollowButton` on another's profile and each row; the avatar, name and bio over BloomUI's `CoverHeader` band (the package depends on BloomUI by path, resolved through an app's link to oxy) |
| SignInSecurity, SignInEmail, SignInPassword, SignInAuthenticator, LinkCommons, AccountSecurityPanel | O | done | `SignInSecurityScreen` with `SessionsSection` (each session row's account joins the one held, `OxyAccount.hold`, as the React SDK's one `User` record: the row names the Commons key `/users/me` leaves out, so a keyed account sees Commons), `SignInEmailScreen`, `SignInPasswordScreen`, `SignInAuthenticatorScreen`, `LinkCommonsScreen` (core's `identityLinkCode`), each confirmed with `ReauthStep`; the panels under a bar with no title (`ACCOUNT_PANEL_SCREENS`). The TS has no passkeys |
| DeleteAccount (+ `DeleteAccountModal`, `accountDeletionHandoff`) | O | done | `DeleteAccountScreen`; a keyed account is told to delete in Commons (the native key handoff and its modal had no user left) |
| PrivacySettings | O | done | `PrivacySettingsScreen` (the four sections of switches, saved at once and put back on a refusal; the blocked and restricted people with Unblock and Unrestrict). It is drawn in the center; no row of the center leads to it yet, as none did in the React hub |
| HistoryView | | done | `HistoryViewScreen` (the device's own list, `history_<id>` in its key-value store: Delete Last 15 Minutes, Clear All History) |
| Domains | | done | `DomainsScreen` (a domain held to the domain rule, its DNS record or `.well-known` file, Verify, the verified ones listed and removed) |
| AccountVerification | | removed by decision, not ported | Verification is based on reputation (owner, 2026-12-09): it cannot be requested, applied for or bought, so the "get verified" screen, its Manage row, its strings and `oxy.users.requestVerification` are gone |
| AccountSettings (+ `components/accountSettings`, `organizations/OrganizationSettings`) | M O | done | `AccountSettingsScreen` (`ManagedAccounts`: the node, the profile write, the archive), `AccountCategoriesSection` over core's `AccountCategories`, `OrganizationSettings` with `OrganizationTypePicker`. An app embeds the body in its own page (`AccountSettings`, as Mention's operated-account settings embedded the React one): its sections after the members (`extraSections`), `AccountArchiveOptions` (the row's words and footer, its own confirmation, `beforeArchive`, `onArchived`, the success toast) and `onUpdated` with the fields a write emptied |
| CreateAccount, AccountMembers (+ `organizations/OrganizationDirectorySearch`, `OrganizationTypePicker`, `data/organizations`, `data/account`'s roster, invitations and member changes) | M O | done | `CreateAccountScreen` (a personal account offered its own supervision; the kind, an organization found first in the directory, `OrganizationDirectorySearch`: searched once the typing settles, a page at a time, claimed with evidence, added with its type; the categories, the username held to the kind's policy and looked up, a bot's handle labelled; the details' labels float in their fields (Bloom's `.floatingLabel()`); `POST /accounts`, then the app switches into it through the device directory), `AccountMembersScreen` (gated by the caller's membership: invite by email and role, the invitations resent or cancelled, each member's role, removal and ownership transfer, confirmed; an inherited row is changed on its ancestor, the last direct owner stays) |
| `organizations/OrganizationClaims`, `OrganizationClaimReview` | O | done | `OrganizationClaims`, `OrganizationClaimReview` in `ManageAccountScreen` (a person's requests; the staff queue opened on demand, a review with the reviewer's evidence, never one's own) |
| Supervision (+ `components/supervision`, `data/supervision`, `useSupervision`) | M | done | `SupervisionScreen` over `Supervision` (the account's own supervision and inviting a guardian, the pending invitations accepted or cancelled, the children, a child's contacts approved through `SupervisionPersonPicker` or removed, the purchases a page at a time and one's whole evidence approved or rejected while its merchants can be named), each change confirmed with `ReauthStep` (`supervision`, `supervision_purchase`); `SupervisionStore` is the session's state an app reads (`supervised`, Mention's `useSupervisionState`). Not yet: the `supervision_changed` socket signal refreshing it (core's Bloom host opens no user socket) |
| OxyOne, PaymentGateway (+ `components/payment`, `one-video`, `PeableButton`, `OxyPayButton`) | | done | `OxyOneScreen` over `OxyOne` (contracts' Oxy One catalogue as the screen read it: each audience's plans, the annual discount per line, a quote for a period and team size, the apps a level bundles): Bloom's `SubscriptionPlans` as the React screen drew it: the audience, membership, billing period and team size as its controls, the plans in its selector, the chosen one's price and benefits, a preview that buys nothing; the center draws it under a floating bar in blue (`titleLayout: 'hero'`, `colorPreset: 'blue'`: `AccountScreenFrame`'s `hero` and `colorPreset`). the floral artwork behind the name is its poster frame as a data URL (`OxyOneArtwork`: a Bloom library packs no pictures). Not drawn: the artwork's looping video (`OxyOneVideo` and the provider's `oxyOneArtwork` are deleted) and the price's rolling digits (its digits are tabular, as wide as theirs); the team size is typed, as the DOM draws no `Stepper`. `PaymentGatewayScreen` (the summary, method, details, review and success steps from the screen's props, `items` the items' JSON; paying is the React placeholder, nothing is sent; no result goes back to a caller: the center's routes take no callback). `PeableButton`/`OxyPayButton` only warned that the payment sheet was gone and are deleted |
| TrustCenter, TrustLeaderboard, TrustRewards, TrustRules, AboutTrust, TrustFAQ (+ `data/trust`) | | done | `TrustCenterScreen`, `TrustLeaderboardScreen`, `TrustRulesScreen`, `TrustRewardsScreen`, `TrustAboutScreen`, `TrustFAQScreen` over `Trust` (the balance, ledger, rules, leaderboard, achievements); the FAQ's answers open as their row's description (Bloom's `Accordion` is not drawn on the DOM yet), the leaderboard does not mark the account's own row (a row takes no selected state) |
| WelcomeNewUser | | done | `WelcomeNewUserScreen` (the steps under `FlowProgress`, the name written when the account has none, the picture through `ChangeAvatar`) |
| LearnMoreUsernames | | done | `LearnMoreUsernamesScreen` (the five questions, each answer opening as its row's description: Bloom's `Accordion` is not drawn on the DOM yet) |

## Components

| React component | Users | Status | Bloom |
| --- | --- | --- | --- |
| ProfileButton | M G | twin | `ProfileButton` |
| OxySignInButton | O | twin | `OxySignInButton` |
| OxyAuthChooser, `authChooser/*` | M G O | partial | `OxyAccountMenu` with the device's other accounts (core's `DeviceDirectory`: switch, remove a pair, sign a person out), the storage card and plan row (`StorageCard`, `GET /storage/usage`; Bloom's `UsageCard` is drawn by neither the DOM nor Android, so the card is composed here), `SignInRequest`. The React `AccountsMenuView` and `storageUsage` are deleted: the React chooser's `accounts` view is its sign-in panel; its sign-in request views stay while the React sign-in panel does |
| AccountCategoriesSection | | done | `AccountCategoriesSection` |
| ProfileSummaryCard, SettingsIcon, AvatarCameraBadge | | twin | `AccountSummaryCard`, `AccountRowIcon` (React kept while React screens use them) |
| DisplayCurrencySelector | G | done | in `PreferencesScreen` |
| QRCode, InlineCommonsQr | O | twin | `InlineCommonsQR` |
| FollowButton (one person, Follow all), followButtonAccessibility, `useFollowForButton` | M | done | `OxyFollowButton`, `OxyFollowAllButton` over `OxyFollows` (`ui/OxyFollow`); Bloom's `FollowButton` node now draws on the DOM too |
| FollowTargetButton, followRules, followLabels, `useFollowTarget` (targets, timed follows, per-app mode) | M | done | `OxyFollowTargetButton` over `OxyFollowTargets` (`/v2/follows`), its rules in `FollowRules` (`followRecordsToStatusMap` seeds a list's rows) |
| OxySignInSecurityPanel, SessionsSection, OxyEmailPanel, OxyPasswordPanel, OxyAuthenticatorPanel, OxyLinkCommonsPanel, OxyDeleteAccountPanel, accountSecurityState, `deviceSessionTitle` | O | done | the security screens above (`AccountSecurity`) |
| ReauthStep | O | done | `ReauthStep` + `ReauthForm` |
| `modals/DeleteAccountModal` | | done | deleted with DeleteAccount |
| TermsNoticeBanner, `useTermsNotice`, `data/termsNotice` | M O | done | `TermsNoticeBanner` (`ui/OxyAccountSheet`): the app places it, Mention floating over the top of every screen |
| OxyProvider, RequireOxyAuth, SafeAreaRoot, KeyboardBoundary, BloomLocaleBridge, LanguageBridge, AccountLanguageBoundary | M G O | replaced | core's `OxyAccount` and `OxyAccountSheet` take their place; React deleted when the last React consumer goes |
| SurfaceScreen, OxySurfaceFrame, SurfaceHeaderAction, surfaces, `navigation/*` | M G O | partial | `OxyAccountCenter` + `DialogScreen` (Bloom's `TopToolbar` with `.titleDisplay(.large)` in the dialog) |
| OxyConsentScreen, OxyOAuthCallback, OxyDeviceSignIn, OxySignInRequestSurface, OxyAuthPrompt, setupFlow | O | none | |
| AccountInvitationAcceptance, logo, icon, feedback | O | none | |
| BenefitList | | done | `BenefitRows` (`AccountCenterParts`) |
| `fileManagement/*` (FileViewer, FileDetailsModal, FileAppAccessSection, UploadPreview), `photogrid/*` | M | done | in `FileManagementScreen` and `FileViewerScreen` |
| `surfaces/ActionSheetSurface` | | done | its one use (a file's visibility) went with the React file manager; Bloom's `Menu` takes its place |

## What stays in TypeScript

Nothing in `packages/services` is needed by a backend: no Bun or Node service imports `@oxy.so/services` (checked: Gemies' API,
Mention's backend and MCP, oxy's API, node and MCP packages). Every consumer is a React app or the Gemies SDK's React runtime, which
move to Bloom (Mention, Gemies) or keep the published npm versions. So the React UI goes entirely; `organizationDraft` (Mention's
employer field) is a pure helper to port with it.

## Wired in the apps

| App | Where | Bloom |
| --- | --- | --- |
| Mention, Gemies | sidebar account | `ProfileButton` → `OxyAccountMenu` → the center's screens |
| Mention | settings: Account's Manage, About's Oxy SDK | `ManageAccount`, `AppInfo` |
| Mention | settings: Account's name and username rows | `EditProfileField` (`displayName`, `username`) |

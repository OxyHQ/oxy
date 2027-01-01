#!/usr/bin/env bun
/**
 * The Bloom screens' string catalogs (`Resources/Localizable/<locale>.json` of services' Bloom
 * package, `bloom.json` beside package.json), generated from
 * core's dictionaries (`packages/core/src/i18n/locales/*.ts`), which stay the one source of the
 * account copy: the React dialog and the Bloom screens read the same sentences.
 *
 * Taken: every key under the sign-in and sign-up slices (`SLICES`) and the few others the screens
 * name (`KEYS`). i18next's `{{name}}` becomes the catalog's `{name}`; a `_one` / `_other` pair
 * becomes a plural entry. A key a locale lacks is left out of that locale's catalog.
 *
 * A catalog is named by its language (`es.json` for core's `es-ES`), as core ships one dictionary
 * per language: Bloom's lookup tries the exact tag, then its language, then `en`, so `es-MX`
 * reads `es` and a missing key reads English, as core's translator does. A region-named file
 * would be reached by its exact tag only (an `es-MX` reader would see raw keys), and with no
 * `en` the compiler would check keys against whichever catalog sorts first.
 *
 *   bun scripts/bloom-strings.mjs           write the catalogs
 *   bun scripts/bloom-strings.mjs --check   fail when a catalog is not what the dictionaries give
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const locales = join(here, '..', '..', 'core', 'src', 'i18n', 'locales');
const target = join(here, '..', 'Resources', 'Localizable');
const check = process.argv.includes('--check');

// The account center's screens (`ui/OxyAccountCenter`) take their slices whole.
const SLICES = [
  'signin',
  'signup',
  'emailCode',
  'usernamePolicy',
  'manageAccount',
  'preferences',
  'notifications',
  'language',
  'connectedApps',
  'help',
  'legal',
  'searchSettings',
  'appInfo',
  'accountCenter',
  'accountOverview',
  'common',
  // The follow buttons (`ui/OxyFollow`).
  'follow',
  // The profile editor (`EditProfileScreen`, `EditProfileFieldScreen`).
  'editProfile',
  // A person's profile and their people lists (`ProfileScreen`, `UserListScreen`).
  'profile',
  'userList',
  // A TV app's "Who's watching?" (`OxyTVProfiles`).
  'tv',
  // Sign-in & security, its methods, the proof a change carries, linking Commons and deleting the account.
  'signInSecurity',
  'reauth',
  'linkCommons',
  'deleteAccount',
  // The upload quality choice (`UploadQualitySection`).
  'uploadQuality',
  // An app's Plus: its paywall, checkout and Settings → Plus (`PlusScreen`, `PlusCheckoutSheet`, `PlusSettings`).
  'productPlus',
  // The terms-change notice (`TermsNoticeBanner`).
  'termsNotice',
  // The account menu's switcher: a person's and an account's rows, their confirms and toasts (`OxyAccountMenu`).
  'accountSwitcher.context',
  'accountSwitcher.principal',
  'accountSwitcher.confirms',
  'accountSwitcher.toasts',
  // The account menu's storage card and plan row (`StorageCard`, `accountPlanRow`).
  'accountMenu.storage',
  'accountMenu.plan',
  // A member-operated account's settings, its categories and its organization entry (`AccountSettingsScreen`).
  'accounts.settings',
  'accounts.accountCategory',
  'organizationDirectory',
  // Creating an account (its kinds, its form) and an account's members (their roles, invitations and changes).
  'accounts.create',
  'accounts.kinds',
  'accounts.members',
  'accounts.roles',
  // Changing a profile picture (`ChangeAvatarScreen`, `AvatarCropScreen`).
  'changeAvatar',
  // Oxy Trust: the center, its leaderboard, rules, rewards, about and FAQ, the tiers' and categories' names.
  'trust',
  // The person's files: the library, the picker, the trash, a file's viewer and the apps with access (`FileManagementScreen`).
  'fileManagement',
  // The welcome after a sign-up (`WelcomeNewUserScreen`).
  'welcomeNew',
  // The device's history and usernames explained (`HistoryViewScreen`, `LearnMoreUsernamesScreen`).
  'history',
  'learnMoreUsernames',
  // Proving a domain (`DomainsScreen`).
  'domains',
  // The privacy switches and the blocked and restricted people (`PrivacySettingsScreen`).
  'privacySettings',
  // Supervision: the account's own, the invitations, the children, their contacts and the purchases (`SupervisionScreen`).
  'supervision',
  // Oxy One's plans preview and the payment wizard (`OxyOneScreen`, `PaymentGatewayScreen`).
  'oxyOne',
  'payment',
  // A third party's authorize and consent (`OxyConsentScreen`), and adding an account to an MCP connection (`OxyMcpLinkScreen`).
  'consent',
  'mcpLink',
  // Approving another device's sign-in by its code (`OxyDeviceApproval`).
  'device',
];
const KEYS = [
  'accountSwitcher.continueWithOxy',
  'accountSwitcher.getCommons',
  'accountSwitcher.commonsNotInstalled',
  'accountSwitcher.linkOpenFailed',
  'accountSwitcher.signInWithOxy',
  'accountSwitcher.scanQr',
  'accountSwitcher.qrHeadline',
  'accountSwitcher.havingTrouble',
  'accountSwitcher.showQrAnyway',
  'accountSwitcher.progress.preparing',
  'accountSwitcher.progress.scanWithCommons',
  'accountSwitcher.progress.confirming',
  // The OAuth-bound Commons request's progress (`OxySignInRequestSurface`).
  'accountSwitcher.progress.openedInCommons',
  'accountSwitcher.progress.confirmed',
  'accountSwitcher.signInFailures.denied',
  'accountSwitcher.signInFailures.expired',
  'accountSwitcher.signInFailures.network',
  'accountSwitcher.signInFailures.notConfigured',
  'accountSwitcher.signInFailures.unsupportedFlow',
  'accountSwitcher.signInFailures.claimFailed',
  'accountSwitcher.signInFailures.generic',
  'common.actions.close',
  'common.actions.tryAgain',
  'accountMenu.switchAccount',
  'common.actions.signOut',
  'common.errors.signOutFailed',
  'common.status.loading',
  'common.stepOf',
  // The account control and its menu (`ProfileButton`, `OxyAccountMenu`).
  'common.actions.signIn',
  'accountSwitcher.switchWhileSignedInAs',
  'accountMenu.label',
  'accountMenu.manage',
  'accountMenu.addAnother',
  'accountMenu.signOut',
  'accountMenu.data',
  'accountMenu.dataDescription',
  'accountMenu.settings',
  'accountMenu.settingsDescription',
  'accountMenu.help',
  'accountMenu.privacy',
  'accountMenu.terms',
  'accountOverview.items.help.subtitle',
  // The account center's hub (`ManageAccountScreen`): the rows that lead out of it.
  'editProfile.changeAvatar',
  'editProfile.items.previewProfile.title',
  'editProfile.items.previewProfile.subtitle',
  'domains.title',
  'domains.subtitle',
  'supervision.title',
  'supervision.entryDescription',
  'accounts.create.title',
  'accounts.manage.create.subtitle',
  'accounts.manage.switch.title',
  'accounts.manage.switch.count',
  'accounts.manage.switch.countOne',
  'accounts.manage.switch.empty',
  'accounts.members.title',
  'privacySettings.loadError',
  'actionErrors.updatePreferences',
  // The profile editor's username check and its refusals.
  'actionErrors.updateProfile',
  'accounts.create.username.taken',
  'accounts.create.username.available',
  'accounts.create.username.checkFailed',
];
const PLURAL = /_(zero|one|two|few|many|other)$/;

/** `{ a: { b: 'x' } }` → `[['a.b', 'x']]`. */
function flatten(value, prefix, out) {
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child !== null && typeof child === 'object') flatten(child, path, out);
    else if (typeof child === 'string') out.push([path, child]);
  }
  return out;
}

const wanted = (key) =>
  SLICES.some((slice) => key.startsWith(`${slice}.`)) || KEYS.includes(key.replace(PLURAL, ''));

const toCatalog = (text) => text.replace(/\{\{\s*(\w+)\s*\}\}/g, '{$1}');

let stale = false;
const names = readdirSync(locales).filter((name) => /^[a-z]{2}-[A-Z]{2}\.ts$/.test(name));
const languages = new Set();
for (const name of names.sort()) {
  const locale = name.replace(/\.ts$/, '');
  const language = locale.split('-')[0];
  if (languages.has(language)) {
    console.error(
      `${locale}: a second dictionary for "${language}"; catalogs are one per language`,
    );
    process.exit(1);
  }
  languages.add(language);
  const dict = (await import(join(locales, name))).default;
  const catalog = {};
  for (const [key, text] of flatten(dict, '', [])) {
    if (!wanted(key)) continue;
    const plural = key.match(PLURAL);
    if (plural) {
      const base = key.replace(PLURAL, '');
      catalog[base] = {
        ...(typeof catalog[base] === 'object' ? catalog[base] : {}),
        [plural[1]]: toCatalog(text),
      };
    } else {
      catalog[key] = toCatalog(text);
    }
  }
  const sorted = Object.fromEntries(Object.entries(catalog).sort(([a], [b]) => (a < b ? -1 : 1)));
  const json = `${JSON.stringify(sorted, null, 2)}\n`;
  const file = join(target, `${language}.json`);
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== json) {
      console.error(`${file} is stale: run bun scripts/bloom-strings.mjs`);
      stale = true;
    }
  } else {
    writeFileSync(file, json);
  }
}
// Only the catalogs this writes: a region-named one left from before would be a second base.
for (const name of readdirSync(target)) {
  if (!languages.has(name.replace(/\.json$/, ''))) {
    console.error(`${join(target, name)} is no catalog of this generator: delete it`);
    stale = true;
  }
}
for (const key of KEYS) {
  const english = JSON.parse(readFileSync(join(target, 'en.json'), 'utf8'));
  if (!(key in english)) {
    console.error(`${key} is not in core's en-US dictionary`);
    stale = true;
  }
}

// The English text of every key, as Bloom code (`ui/OxyAccountUI/EnglishText.bloom`): each `String(localized:)`
// of the screens names it as its `defaultValue` on Android and iOS. A web (DOM) build folds English into every
// locale's catalog, this package's included, so the web reads `EnglishText.web.bloom`, which carries none.
{
  const english = JSON.parse(readFileSync(join(target, 'en.json'), 'utf8'));
  const quote = (text) => JSON.stringify(text);
  const rows = Object.entries(english).map(
    ([key, text]) =>
      `  ${quote(key)}: ${quote(typeof text === 'string' ? text : (text.other ?? Object.values(text)[0]))},`,
  );
  const source = `// Generated by \`bun scripts/bloom-strings.mjs\` from Resources/Localizable/en.json. Do not edit.
//
// The English text of each of the screens' keys: their \`defaultValue\`, shown where no catalog has the key. The
// web's catalogs always have it (\`EnglishText.web.bloom\`).

let ENGLISH_TEXT: [String: String] = [
${rows.join('\n')}
]

/// The English text of \`key\`, or none.
public func englishText(_ key: String) -> String? {
  ENGLISH_TEXT[key]
}
`;
  const file = join(here, '..', 'ui', 'OxyAccountUI', 'EnglishText.bloom');
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== source) {
      console.error(`${file} is stale: run bun scripts/bloom-strings.mjs`);
      stale = true;
    }
  } else {
    writeFileSync(file, source);
  }
}
if (stale) process.exit(1);
console.log(`${check ? 'checked' : 'wrote'} ${names.length} catalogs`);

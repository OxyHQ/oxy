import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  languageMetadata,
  languageName,
  nativeLanguageName,
  normalizedLocale,
  supportedLanguages,
} from '../../bloom/Sources/OxyCore/Languages';
import {
  normalizedProfileLinks,
  supportProviderOf as bloomSupportProviderOf,
} from '../../bloom/Sources/OxyCore/ProfileLinks';
import { normalizedUserHandle } from '../../bloom/Sources/OxyCore/UserHandle';
import {
  getLanguageMetadata,
  getLanguageName,
  getNativeLanguageName,
  normalizeLocale,
  SUPPORTED_LANGUAGES,
} from '../languageUtils';
import {
  normalizeProfileLinks,
  type ProfileLink,
  type ProfileLinkMetadata,
  supportProviderOf,
} from '../profileLinks';
import { getNormalizedUserHandle } from '../userHandle';

/**
 * The Bloom helpers (`bloom/`, module OxyCore, compiled into `src/bloom`) against the TypeScript
 * ones, on the case table of `bloom/conformance/Conformance/Helpers.bloom`. Both print the lines of
 * `bloom/conformance/helpers.txt`; `bloom/conformance/run.sh` holds the Kotlin backend to the same
 * file, so all three agree.
 */

interface HandleCase {
  username?: string;
  handle?: string;
  instance?: string;
  isFederated?: boolean;
  type?: string;
  federationDomain?: string;
}

/** One implementation of the helpers, as the lines read them. */
interface Helpers {
  handle(input: HandleCase | undefined): string | undefined;
  links(
    metadata: ProfileLinkMetadata[] | undefined,
    links: string[] | undefined,
  ): readonly ProfileLink[];
  support(url: string): { id: string; name: string } | undefined;
  normalizedLocale(code: string): string | undefined;
  rtl(code: string | undefined): boolean | undefined;
  name(code: string | undefined): string;
  nativeName(code: string | undefined): string;
  catalog: readonly string[];
}

const typescript: Helpers = {
  handle: (input) =>
    getNormalizedUserHandle(
      input && {
        ...input,
        federation:
          input.federationDomain === undefined ? undefined : { domain: input.federationDomain },
      },
    ) ?? undefined,
  links: (metadata, links) => normalizeProfileLinks(metadata, links),
  support: (url) => supportProviderOf(url) ?? undefined,
  normalizedLocale: (code) => normalizeLocale(code),
  rtl: (code) => {
    const entry = getLanguageMetadata(code);
    return entry ? entry.rtl === true : undefined;
  },
  name: (code) => getLanguageName(code),
  nativeName: (code) => getNativeLanguageName(code),
  catalog: SUPPORTED_LANGUAGES.map((entry) => entry.code),
};

const bloom: Helpers = {
  handle: (input) => normalizedUserHandle(input),
  links: (metadata, links) => normalizedProfileLinks(metadata, links),
  support: (url) => bloomSupportProviderOf(url),
  normalizedLocale: (code) => normalizedLocale(code),
  rtl: (code) => languageMetadata(code)?.rtl,
  name: (code) => languageName(code),
  nativeName: (code) => nativeLanguageName(code),
  catalog: supportedLanguages.map((entry) => entry.code),
};

const handleCases: HandleCase[] = [
  { username: 'alice' },
  { username: '  @@alice  ' },
  { handle: 'bob' },
  { username: '', handle: 'bob' },
  { username: '   ' },
  { username: 'a/b' },
  { username: 'a?b' },
  { username: 'a#b' },
  { username: 'alice', instance: 'mastodon.social', isFederated: true },
  { username: 'alice', instance: 'mastodon.social' },
  { username: 'alice', type: 'federated', federationDomain: '@pixel.fed' },
  { username: 'alice@other.social', instance: 'mastodon.social', isFederated: true },
  { username: 'alice', instance: 'bad/host', isFederated: true },
  { username: 'alice', instance: '', isFederated: true, federationDomain: 'ignored.example' },
  { username: 'alice', isFederated: false, type: 'federated', federationDomain: 'fed.example' },
  {},
];

const supportURLs = [
  'https://www.patreon.com/alice',
  'https://PATREON.com/alice',
  'https://ko-fi.com/alice',
  'https://buymeacoffee.com/alice',
  'https://liberapay.com/alice',
  'https://eu.liberapay.com/alice',
  'https://github.com/sponsors/alice',
  'https://github.com/Sponsors/alice',
  'https://github.com/alice',
  'https://github.com/sponsors',
  'https://notpatreon.com/alice',
  'https://patreon.com.evil.example/alice',
  'patreon.com/alice',
  'not a url',
  '',
];

const localeCodes: (string | undefined)[] = [
  undefined,
  '',
  'es-ES',
  'es-es',
  'EN-us',
  ' pt-br ',
  'zh-Hant-TW',
  'es',
  'es-',
  '-ES',
  'xx-YY',
  'ar-SA',
  'sr-RS',
  'de-at',
];

const shown = (value: string | undefined) => value ?? '-';
const shownFlag = (value: boolean | undefined) => (value === undefined ? '-' : String(value));

function shownLinks(links: readonly ProfileLink[]): string {
  if (links.length === 0) return '(none)';
  return links
    .map(
      (l) =>
        `${l.id}=${l.url} t=${shown(l.title)} d=${shown(l.description)} i=${shown(l.image)} f=${shown(l.faviconUrl)}`,
    )
    .join('; ');
}

/** The lines `helperLines()` prints, from `impl`. */
function lines(impl: Helpers): string[] {
  const out = [`handle (no source): ${shown(impl.handle(undefined))}`];
  for (const c of handleCases) {
    const input = `u=${shown(c.username)} h=${shown(c.handle)} i=${shown(c.instance)} f=${shownFlag(c.isFederated)} t=${shown(c.type)} d=${shown(c.federationDomain)}`;
    out.push(`handle ${input}: ${shown(impl.handle(c))}`);
  }

  const full: ProfileLinkMetadata = {
    url: ' https://a.example ',
    title: 'A',
    description: 'about',
    image: 'https://a.example/i.png',
    id: 'x1',
    faviconUrl: 'https://clarity/f.ico',
  };
  const blankID: ProfileLinkMetadata = { url: 'b.example', id: '  ' };
  const blankURL: ProfileLinkMetadata = { url: '   ', title: 'dropped' };
  out.push(
    `links none: ${shownLinks(impl.links(undefined, undefined))}`,
    `links empty metadata, legacy: ${shownLinks(impl.links([], [' https://l.example ', '', '  ', 'm.example']))}`,
    `links metadata: ${shownLinks(impl.links([blankURL, full, blankID], ['https://ignored.example']))}`,
    `links metadata all dropped: ${shownLinks(impl.links([blankURL], ['https://ignored.example']))}`,
    `links legacy empty: ${shownLinks(impl.links(undefined, []))}`,
  );

  for (const url of supportURLs) {
    const provider = impl.support(url);
    out.push(`support ${url}: ${provider ? `${provider.id} ${provider.name}` : '-'}`);
  }

  for (const code of localeCodes) {
    const normalized = code === undefined ? undefined : impl.normalizedLocale(code);
    const rtl = impl.rtl(code);
    const direction = rtl === undefined ? '-' : rtl ? 'rtl' : 'ltr';
    const label = code === undefined ? '(none)' : `'${code}'`;
    out.push(
      `locale ${label}: ${shown(normalized)} ${direction} / ${impl.name(code)} / ${impl.nativeName(code)}`,
    );
  }
  out.push(`locale catalog: ${impl.catalog.length} ${impl.catalog.join(',')}`);
  return out;
}

const expected = readFileSync(
  join(__dirname, '../../../bloom/conformance/helpers.txt'),
  'utf8',
).trimEnd();

describe('the Bloom helpers agree with the TypeScript ones', () => {
  it('the TypeScript helpers print helpers.txt', () => {
    expect(lines(typescript).join('\n')).toBe(expected);
  });

  it('the Bloom helpers, compiled to TypeScript, print helpers.txt', () => {
    expect(lines(bloom).join('\n')).toBe(expected);
  });

  it('carry the whole locale catalog, entry for entry', () => {
    expect(supportedLanguages.map((entry) => ({ ...entry, rtl: entry.rtl || undefined }))).toEqual(
      SUPPORTED_LANGUAGES.map((entry) => ({ ...entry, rtl: entry.rtl })),
    );
  });

  it('carry a profile link through whole, title, description, image and favicon', () => {
    const metadata: ProfileLinkMetadata[] = [
      { url: 'https://a.example', title: 'A', description: 'd', image: 'i', faviconUrl: 'f' },
    ];
    expect(normalizedProfileLinks(metadata, undefined)).toEqual(normalizeProfileLinks(metadata));
  });
});

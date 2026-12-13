/**
 * The resolver's pure half (OxyHQ/oxy#2602): which override values APPLY, what each
 * field resolves to, and what a write is said to have changed. No database: the whole
 * (field x surface x source x value) matrix runs through `resolveProfile`, the
 * only function every reader shares for the rule.
 */

import {
  APP_PROFILE_BIO_MAX_LENGTH,
  APP_PROFILE_FIELDS,
  PROFILE_LINKS_MAX,
  type AppProfileField,
  type AppProfileValues,
} from '@oxy.so/contracts';
import {
  appProfileOverrides,
  changedEffectiveFields,
  nonBlank,
  resolveProfile,
  surfaceSupport,
  unifiedBio,
  type ProfileOverride,
  type ProfileSurface,
} from '../profileResolution.service';

const DEFAULTS: AppProfileValues = {
  displayName: 'Ada Lovelace',
  avatar: 'default-avatar',
  bio: 'The default bio',
  links: [{ url: 'https://default.example', title: 'Default' }],
};

const ALL_SUPPORTED: ProfileSurface = {
  supportsDisplayName: true,
  supportsAvatar: true,
  supportsBio: true,
  supportsLinks: true,
  bioMaxLength: null,
  linksMax: null,
};

const NOTHING_SUPPORTED: ProfileSurface = {
  supportsDisplayName: false,
  supportsAvatar: false,
  supportsBio: false,
  supportsLinks: false,
  bioMaxLength: null,
  linksMax: null,
};

const SUPPORT_FLAG = {
  displayName: 'supportsDisplayName',
  avatar: 'supportsAvatar',
  bio: 'supportsBio',
  links: 'supportsLinks',
} as const satisfies Record<AppProfileField, keyof ProfileSurface>;

/** A surface that supports exactly one field. */
function onlySupports(field: AppProfileField): ProfileSurface {
  return { ...NOTHING_SUPPORTED, [SUPPORT_FLAG[field]]: true };
}

/** A surface that supports every field but one. */
function everythingBut(field: AppProfileField): ProfileSurface {
  return { ...ALL_SUPPORTED, [SUPPORT_FLAG[field]]: false };
}

const APP_VALUES = {
  displayName: 'Countess',
  avatar: 'app-avatar',
  bio: 'The app bio',
  links: [{ url: 'https://app.example', title: 'App' }],
} as const;

/** An override with `field` taken from the app (or the Oxy default), the rest from Oxy. */
function overrideOf(
  field: AppProfileField,
  source: 'oxy' | 'app',
  value: unknown,
  version = 4,
): ProfileOverride {
  return {
    displayName: null,
    avatar: null,
    bio: null,
    links: null,
    displayNameSource: 'oxy',
    avatarSource: 'oxy',
    bioSource: 'oxy',
    linksSource: 'oxy',
    version,
    [field]: value,
    [`${field}Source`]: source,
  } as ProfileOverride;
}

const BLANK_VALUES: Record<AppProfileField, unknown[]> = {
  displayName: [null, '', '   ', '\n\t'],
  avatar: [null, '', '  '],
  bio: [null, '', ' \n '],
  links: [null, [], [{ url: '  ', title: 'blank url' }], [null, 'not an object', 42]],
};

describe('nonBlank', () => {
  it.each([
    ['text', true],
    ['  padded  ', true],
    ['', false],
    ['   ', false],
    ['\n\t', false],
    [null, false],
    [undefined, false],
    [0, false],
    [{}, false],
  ])('%j -> %s', (value, expected) => {
    expect(nonBlank(value)).toBe(expected);
  });
});

describe('unifiedBio', () => {
  it('prefers bio over description', () => {
    expect(unifiedBio({ bio: 'bio', description: 'description' })).toBe('bio');
  });
  it('falls back to description when bio is null, absent, empty or whitespace', () => {
    expect(unifiedBio({ bio: null, description: 'description' })).toBe('description');
    expect(unifiedBio({ description: 'description' })).toBe('description');
    expect(unifiedBio({ bio: '', description: 'description' })).toBe('description');
    expect(unifiedBio({ bio: '   ', description: 'description' })).toBe('description');
  });
  it('is null when neither carries text', () => {
    expect(unifiedBio({})).toBeNull();
    expect(unifiedBio({ bio: null, description: null })).toBeNull();
    expect(unifiedBio({ bio: '', description: '  ' })).toBeNull();
  });
  it('returns the stored text untrimmed (the default is shown as stored)', () => {
    expect(unifiedBio({ bio: '  padded  ' })).toBe('  padded  ');
  });
});

describe('surfaceSupport', () => {
  it('no surface: nothing supported, at the platform bounds', () => {
    expect(surfaceSupport(null)).toEqual({
      displayName: false,
      avatar: false,
      bio: false,
      links: false,
      bioMaxLength: APP_PROFILE_BIO_MAX_LENGTH,
      linksMax: PROFILE_LINKS_MAX,
    });
  });
  it('a surface with NULL bounds uses the platform defaults', () => {
    expect(surfaceSupport(ALL_SUPPORTED)).toEqual({
      displayName: true,
      avatar: true,
      bio: true,
      links: true,
      bioMaxLength: APP_PROFILE_BIO_MAX_LENGTH,
      linksMax: PROFILE_LINKS_MAX,
    });
  });
  it('a surface reports its own flags and bounds', () => {
    expect(surfaceSupport({ ...onlySupports('bio'), bioMaxLength: 160, linksMax: 3 })).toEqual({
      displayName: false,
      avatar: false,
      bio: true,
      links: false,
      bioMaxLength: 160,
      linksMax: 3,
    });
  });
});

describe('resolveProfile: every field x support x source x value', () => {
  for (const field of APP_PROFILE_FIELDS) {
    const appValue = APP_VALUES[field];

    describe(field, () => {
      it('app source + non-blank value + supported -> the override, sourced "app"', () => {
        const resolved = resolveProfile(
          DEFAULTS,
          overrideOf(field, 'app', appValue),
          onlySupports(field),
        );
        expect(resolved.profile[field]).toEqual(appValue);
        expect(resolved.source[field]).toBe('app');
        expect(resolved.supports[field]).toBe(true);
      });

      it('app source + non-blank value + NOT supported -> the default', () => {
        const resolved = resolveProfile(
          DEFAULTS,
          overrideOf(field, 'app', appValue),
          everythingBut(field),
        );
        expect(resolved.profile[field]).toEqual(DEFAULTS[field]);
        expect(resolved.source[field]).toBe('oxy');
        expect(resolved.supports[field]).toBe(false);
      });

      it('app source + non-blank value + no surface at all -> the default', () => {
        const resolved = resolveProfile(DEFAULTS, overrideOf(field, 'app', appValue), null);
        expect(resolved.profile).toEqual(DEFAULTS);
        expect(resolved.source[field]).toBe('oxy');
        expect(resolved.supports[field]).toBe(false);
      });

      it('oxy source + non-blank stored value + supported -> the default (a stale value is inert)', () => {
        const resolved = resolveProfile(
          DEFAULTS,
          overrideOf(field, 'oxy', appValue),
          onlySupports(field),
        );
        expect(resolved.profile[field]).toEqual(DEFAULTS[field]);
        expect(resolved.source[field]).toBe('oxy');
      });

      it.each(BLANK_VALUES[field].map((value) => [JSON.stringify(value), value]))(
        'app source + blank value %s + supported -> falls back to the default',
        (_label, value) => {
          const resolved = resolveProfile(
            DEFAULTS,
            overrideOf(field, 'app', value),
            onlySupports(field),
          );
          expect(resolved.profile[field]).toEqual(DEFAULTS[field]);
          expect(resolved.source[field]).toBe('oxy');
        },
      );

      it('no override row -> the default, sourced "oxy", version 0, with or without a surface', () => {
        for (const surface of [onlySupports(field), ALL_SUPPORTED, NOTHING_SUPPORTED, null]) {
          const resolved = resolveProfile(DEFAULTS, null, surface);
          expect(resolved.profile).toEqual(DEFAULTS);
          expect(resolved.source).toEqual({
            displayName: 'oxy',
            avatar: 'oxy',
            bio: 'oxy',
            links: 'oxy',
          });
          expect(resolved.version).toBe(0);
        }
      });

      it('does not move the other three fields', () => {
        const resolved = resolveProfile(
          DEFAULTS,
          overrideOf(field, 'app', appValue),
          ALL_SUPPORTED,
        );
        for (const other of APP_PROFILE_FIELDS.filter((name) => name !== field)) {
          expect(resolved.profile[other]).toEqual(DEFAULTS[other]);
          expect(resolved.source[other]).toBe('oxy');
        }
      });
    });
  }

  it('resolves all four at once when everything is supported and overridden', () => {
    const override: ProfileOverride = {
      displayName: 'Countess',
      avatar: 'app-avatar',
      bio: 'The app bio',
      links: [{ url: 'https://app.example', title: 'App' }],
      displayNameSource: 'app',
      avatarSource: 'app',
      bioSource: 'app',
      linksSource: 'app',
      version: 7,
    };
    const resolved = resolveProfile(DEFAULTS, override, ALL_SUPPORTED);
    expect(resolved.profile).toEqual({
      displayName: 'Countess',
      avatar: 'app-avatar',
      bio: 'The app bio',
      links: [{ url: 'https://app.example', title: 'App' }],
    });
    expect(resolved.source).toEqual({
      displayName: 'app',
      avatar: 'app',
      bio: 'app',
      links: 'app',
    });
    expect(resolved.version).toBe(7);
  });

  it('keeps null defaults null when nothing applies (an account with no avatar or bio)', () => {
    const bare: AppProfileValues = { displayName: null, avatar: null, bio: null, links: [] };
    expect(resolveProfile(bare, null, ALL_SUPPORTED).profile).toEqual(bare);
    expect(resolveProfile(bare, overrideOf('bio', 'app', '  '), ALL_SUPPORTED).profile).toEqual(
      bare,
    );
  });

  it('trims an applied text override', () => {
    const resolved = resolveProfile(
      DEFAULTS,
      overrideOf('displayName', 'app', '  Countess  '),
      onlySupports('displayName'),
    );
    expect(resolved.profile.displayName).toBe('Countess');
  });

  it('reports the override version only when the surface exists too', () => {
    expect(
      resolveProfile(DEFAULTS, overrideOf('bio', 'app', 'x', 9), onlySupports('bio')).version,
    ).toBe(9);
    // An override with every flag false is still a row on a surface: version is the row's.
    expect(
      resolveProfile(DEFAULTS, overrideOf('bio', 'app', 'x', 9), NOTHING_SUPPORTED).version,
    ).toBe(9);
    expect(resolveProfile(DEFAULTS, overrideOf('bio', 'app', 'x', 9), null).version).toBe(0);
  });

  it('never carries legal-name parts: the result has the four fields and nothing else', () => {
    const resolved = resolveProfile(
      DEFAULTS,
      overrideOf('displayName', 'app', 'Countess'),
      ALL_SUPPORTED,
    );
    expect(Object.keys(resolved.profile).sort()).toEqual(['avatar', 'bio', 'displayName', 'links']);
    expect(Object.keys(resolved.source).sort()).toEqual(['avatar', 'bio', 'displayName', 'links']);
    expect(Object.keys(resolved).sort()).toEqual(['profile', 'source', 'supports', 'version']);
    const serialized = JSON.stringify(resolved);
    for (const part of ['nameFirst', 'nameLast', 'first', 'last', 'username']) {
      expect(serialized).not.toContain(`"${part}"`);
    }
  });

  it('never overrides the default display name when the surface does not support it', () => {
    const resolved = resolveProfile(
      DEFAULTS,
      overrideOf('displayName', 'app', 'Impostor'),
      everythingBut('displayName'),
    );
    expect(resolved.profile.displayName).toBe(DEFAULTS.displayName);
  });
});

describe('appProfileOverrides', () => {
  it('is empty without a row or without a surface', () => {
    expect(appProfileOverrides(null, ALL_SUPPORTED)).toEqual({});
    expect(appProfileOverrides(overrideOf('bio', 'app', 'x'), null)).toEqual({});
    expect(appProfileOverrides(null, null)).toEqual({});
  });

  it('lists exactly the applied fields', () => {
    expect(appProfileOverrides(overrideOf('bio', 'app', 'The app bio'), ALL_SUPPORTED)).toEqual({
      bio: 'The app bio',
    });
  });

  it('keeps blank overrides absent, so the caller default stands', () => {
    for (const field of APP_PROFILE_FIELDS) {
      for (const blank of BLANK_VALUES[field]) {
        expect(appProfileOverrides(overrideOf(field, 'app', blank), ALL_SUPPORTED)).toEqual({});
      }
    }
  });

  describe('links', () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      url: `https://example.test/${index}`,
      title: `Link ${index}`,
    }));

    it('caps at the surface linksMax, keeping order', () => {
      const surface: ProfileSurface = { ...ALL_SUPPORTED, linksMax: 3 };
      expect(appProfileOverrides(overrideOf('links', 'app', many), surface).links).toEqual(
        many.slice(0, 3),
      );
    });

    it('caps at the platform maximum when the surface sets none', () => {
      const oversized = [...many, { url: 'https://example.test/11', title: 'extra' }];
      expect(
        appProfileOverrides(overrideOf('links', 'app', oversized), ALL_SUPPORTED).links,
      ).toHaveLength(PROFILE_LINKS_MAX);
    });

    it('drops unusable entries BEFORE capping, trims the url and defaults the title to ""', () => {
      const surface: ProfileSurface = { ...ALL_SUPPORTED, linksMax: 2 };
      const messy = [
        null,
        'text',
        { url: '   ', title: 'blank' },
        { url: ' https://a.example ' },
        { url: 'https://b.example', title: 'B' },
        { url: 'https://c.example', title: 'C' },
      ];
      expect(appProfileOverrides(overrideOf('links', 'app', messy), surface).links).toEqual([
        { url: 'https://a.example', title: '' },
        { url: 'https://b.example', title: 'B' },
      ]);
    });

    it('is absent when the stored value is not an array', () => {
      expect(
        appProfileOverrides(
          overrideOf('links', 'app', { url: 'https://x.example' }),
          ALL_SUPPORTED,
        ),
      ).toEqual({});
    });
  });
});

describe('changedEffectiveFields', () => {
  it('is empty for equal profiles, however the objects were built', () => {
    expect(changedEffectiveFields(DEFAULTS, { ...DEFAULTS, links: [...DEFAULTS.links] })).toEqual(
      [],
    );
  });

  it.each([
    ['displayName', { displayName: 'Other' }],
    ['avatar', { avatar: 'other' }],
    ['avatar', { avatar: null }],
    ['bio', { bio: null }],
    ['links', { links: [] }],
    ['links', { links: [{ url: 'https://default.example', title: 'Retitled' }] }],
  ] as const)('reports %s when only it differs', (field, patch) => {
    expect(changedEffectiveFields(DEFAULTS, { ...DEFAULTS, ...patch })).toEqual([field]);
  });

  it('reports several changes in the stable field order', () => {
    expect(
      changedEffectiveFields(DEFAULTS, {
        displayName: 'x',
        avatar: 'y',
        bio: 'z',
        links: [],
      }),
    ).toEqual(['displayName', 'avatar', 'bio', 'links']);
  });

  it('compares RESOLVED values: switching to the app source with the default text changes nothing', () => {
    const before = resolveProfile(DEFAULTS, null, ALL_SUPPORTED).profile;
    const after = resolveProfile(
      DEFAULTS,
      overrideOf('bio', 'app', DEFAULTS.bio),
      ALL_SUPPORTED,
    ).profile;
    expect(changedEffectiveFields(before, after)).toEqual([]);
  });

  it('reports a field whose override applies and differs from the default', () => {
    const before = resolveProfile(DEFAULTS, null, ALL_SUPPORTED).profile;
    const after = resolveProfile(DEFAULTS, overrideOf('bio', 'app', 'New'), ALL_SUPPORTED).profile;
    expect(changedEffectiveFields(before, after)).toEqual(['bio']);
  });
});

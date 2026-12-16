/**
 * HARD LEGAL LIMIT (EU AI Act art. 5; GDPR art. 22): ethos, civic standing
 * and vouches never influence who receives aid.
 *
 * This pins the boundary from the aid side: the aid record has no column for
 * any of them, no aid file mentions them, and every module an aid file imports
 * is on a reviewed list, so a new dependency cannot bring them in unseen. If
 * this fails, do not add to a list to make it pass: remove the dependency.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { getTableColumns, getTableName } from '@oxy.so/db/drizzle';
import {
  aidDecisionSchema,
  aidJuryDecisionSchema,
  aidReviewSchema,
  requestAidReviewSchema,
  recordAidDecisionSchema,
  staffAidDecisionSchema,
} from '@oxy.so/contracts';
import { aidDecisions } from '../db/schema/aidDecisions';
import { aidReviews } from '../db/schema/aidReviews';

const PACKAGES = resolve(__dirname, '../../..');

/** Names of the things that must never meet aid. */
const FORBIDDEN =
  /ethos|reputation|trust|karma|vouch|personhood|civic|standing|isRealPerson|score|validator|verified/i;

/** Every aid source file and what each may import. */
const ALLOWED_IMPORTS: Record<string, readonly string[]> = {
  'contracts/src/aid.ts': ['zod', './stringChecks'],
  'contracts/src/aidReview.ts': ['zod', './stringChecks'],
  'core/src/api/aid.ts': ['@oxy.so/contracts', '../client/context'],
  'api/src/db/schema/aidDecisions.ts': [
    '@oxy.so/db/drizzle',
    '@oxy.so/db/drizzle/pg-core',
    '@oxy.so/contracts',
    '@oxy.so/db',
    './users',
  ],
  'api/src/services/aidDecisions.service.ts': [
    '@oxy.so/db/drizzle',
    '@oxy.so/contracts',
    '@oxy.so/db',
    '../config/postgres',
    '../db/schema/aidDecisions',
    '../db/schema/users',
    '../utils/error',
    '../utils/namesPerson',
  ],
  'api/src/db/schema/aidReviews.ts': [
    '@oxy.so/db/drizzle',
    '@oxy.so/db/drizzle/pg-core',
    '@oxy.so/contracts',
    '@oxy.so/db',
    './aidDecisions',
    './users',
  ],
  'api/src/services/aidReviews.service.ts': [
    '@oxy.so/db/drizzle',
    '@oxy.so/db/drizzle/pg-core',
    '@oxy.so/contracts',
    '@oxy.so/db',
    '../config/postgres',
    '../db/schema/aidDecisions',
    '../db/schema/aidReviews',
    '../db/schema/users',
    '../utils/error',
    '../utils/logger',
    '../utils/namesPerson',
    './aidReviewGateway',
  ],
  // The jury service's client. Only its `aidReviews` calls are made: the term
  // check below refuses any other namespace of it by name.
  'api/src/services/aidReviewGateway.ts': [
    '@crowdsource.you/core',
    '@crowdsource.you/contracts',
    '@oxy.so/contracts',
    '@oxy.so/core/server',
    '@oxy.so/core/server/aws',
  ],
  'api/src/services/aidReviewWorker.ts': [
    '@oxy.so/core/server',
    '@oxy.so/db/drizzle',
    '../config/postgres',
    '../db/schema/aidReviews',
    '../utils/databaseReadOnly',
    '../utils/logger',
    './aidReviewGateway',
    './aidReviews.service',
  ],
  'api/src/routes/aid.ts': [
    'express',
    '@oxy.so/contracts',
    'zod',
    '../middleware/auth',
    '../middleware/rateLimiter',
    '../middleware/requireStaff',
    '../middleware/validate',
    '../schemas/aid.schemas',
    '../services/aidDecisions.service',
    '../services/aidReviews.service',
    '../utils/asyncHandler',
    '../utils/error',
    '../utils/ipKey',
  ],
  'api/src/schemas/aid.schemas.ts': ['zod'],
  'api/src/utils/namesPerson.ts': [],
  'commons/app/(tabs)/(aid)/_layout.tsx': ['react', 'expo-router', '@/components/error-fallback'],
  'commons/app/(tabs)/(aid)/index.tsx': [
    'react',
    'react-native',
    'expo-router',
    '@oxy.so/bloom/empty-state',
    '@oxy.so/bloom/typography',
    '@/constants/icons',
    '@/components/ui',
    '@/components/aid/OutcomeBadge',
    '@/hooks/aid/useAidDecisions',
    '@/hooks/useColors',
    '@/lib/aid/format',
    '@/lib/i18n',
  ],
  'commons/app/(tabs)/(aid)/[decisionId].tsx': [
    'react',
    'react-native',
    'expo-router',
    '@oxy.so/bloom/button',
    '@oxy.so/bloom/empty-state',
    '@oxy.so/bloom/typography',
    '@/constants/icons',
    '@/components/ui',
    '@/components/aid/OutcomeBadge',
    '@/components/aid/ReviewSection',
    '@/hooks/aid/useAidDecisions',
    '@/hooks/useColors',
    '@/lib/aid/format',
    '@/lib/i18n',
    '@oxy.so/contracts',
  ],
  'commons/app/(tabs)/(aid)/review/[decisionId].tsx': [
    'react',
    'react-native',
    'expo-router',
    '@oxy.so/bloom/button',
    '@oxy.so/bloom/checkbox',
    '@oxy.so/bloom/textarea',
    '@oxy.so/bloom/typography',
    '@oxy.so/contracts',
    '@oxy.so/core',
    '@/components/ui',
    '@/hooks/aid/useAidReview',
    '@/hooks/useColors',
    '@/lib/aid/review-errors',
    '@/lib/i18n',
  ],
  'commons/components/aid/ReviewSection.tsx': [
    'react',
    'react-native',
    'expo-router',
    '@oxy.so/bloom/button',
    '@oxy.so/bloom/textarea',
    '@oxy.so/bloom/typography',
    '@oxy.so/contracts',
    '@/components/ui',
    '@/components/aid/JuryStatement',
    '@/hooks/aid/useAidReview',
    '@/hooks/useColors',
    '@/lib/aid/format',
    '@/lib/aid/review-errors',
    '@/lib/i18n',
  ],
  'commons/components/aid/JuryStatement.tsx': [
    'react',
    'react-native',
    '@oxy.so/bloom/typography',
    '@oxy.so/contracts',
    '@/hooks/useColors',
    '@/lib/aid/format',
    '@/lib/i18n',
  ],
  'commons/hooks/aid/useAidReview.ts': [
    '@tanstack/react-query',
    '@oxy.so/services',
    '@oxy.so/contracts',
  ],
  'commons/lib/aid/review-errors.ts': ['@oxy.so/core'],
  'commons/components/aid/OutcomeBadge.tsx': [
    'react',
    '@oxy.so/bloom/badge',
    '@oxy.so/contracts',
    '@/lib/i18n',
  ],
  'commons/hooks/aid/useAidDecisions.ts': [
    '@tanstack/react-query',
    '@oxy.so/services',
    '@oxy.so/contracts',
  ],
  'commons/lib/aid/format.ts': [],
};

/** Comments may name the rule; code may not name the things. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function importsOf(source: string): string[] {
  return [
    ...code(source).matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]|^import\s+['"]([^'"]+)['"]/gm),
  ].map((match) => match[1] ?? match[2]);
}

/** Files named after aid, wherever they are, so a new one cannot skip the list. */
function aidFiles(directory: string, found: string[] = []): string[] {
  if (!existsSync(directory)) return found;
  for (const entry of readdirSync(directory)) {
    if (['node_modules', 'dist', '__tests__', 'drizzle', '.expo'].includes(entry)) continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) aidFiles(path, found);
    else if (/\.tsx?$/.test(entry) && /(^|[/(-])aid([A-Z.\-)/]|$)/.test(relative(PACKAGES, path)))
      found.push(relative(PACKAGES, path).replaceAll('\\', '/'));
  }
  return found;
}

it('lists every aid file of the API, the contracts, the SDK and Commons', () => {
  const found = [
    'api/src',
    'contracts/src',
    'core/src',
    'commons/app',
    'commons/components',
    'commons/hooks',
    'commons/lib',
  ].flatMap((root) => aidFiles(join(PACKAGES, root)));
  expect(found.sort()).toEqual(
    Object.keys(ALLOWED_IMPORTS)
      .filter((file) => file !== 'api/src/utils/namesPerson.ts')
      .sort(),
  );
});

it.each(Object.keys(ALLOWED_IMPORTS))('%s imports only reviewed modules', (file) => {
  const imports = importsOf(readFileSync(join(PACKAGES, file), 'utf8'));
  expect(imports.filter((specifier) => !ALLOWED_IMPORTS[file].includes(specifier))).toEqual([]);
});

it.each(Object.keys(ALLOWED_IMPORTS))('%s never names ethos, standing or vouches', (file) => {
  const lines = code(readFileSync(join(PACKAGES, file), 'utf8'))
    .split('\n')
    .filter((line) => FORBIDDEN.test(line));
  expect(lines).toEqual([]);
});

it.each(['api/src/services/aidDecisions.service.ts', 'api/src/services/aidReviews.service.ts'])(
  '%s reads nothing from the account but who it is, never a whole row',
  (file) => {
    const service = code(readFileSync(join(PACKAGES, file), 'utf8'));
    // Every read of `users` names its columns.
    expect(service).not.toMatch(/\.select\(\)\s*\.from\(users\)/);
    expect([...service.matchAll(/users\.(\w+)/g)].map((match) => match[1]).sort()).toEqual(
      expect.arrayContaining(['id', 'username']),
    );
    for (const [, column] of service.matchAll(/users\.(\w+)/g)) {
      expect([
        'id',
        'kind',
        'type',
        'accountStatus',
        'username',
        'nameFirst',
        'nameLast',
        'nameDisplay',
      ]).toContain(column);
    }
  },
);

it('has no column and no wire field that could carry them', () => {
  expect([aidDecisions, aidReviews].map(getTableName)).toEqual(['aid_decisions', 'aid_reviews']);
  const columns = [aidDecisions, aidReviews].flatMap((table) =>
    Object.keys(getTableColumns(table)),
  );
  expect(columns.filter((column) => FORBIDDEN.test(column))).toEqual([]);
  for (const schema of [
    recordAidDecisionSchema,
    aidDecisionSchema,
    staffAidDecisionSchema,
    requestAidReviewSchema,
    aidReviewSchema,
    aidJuryDecisionSchema,
  ]) {
    expect(Object.keys(schema.shape).filter((field) => FORBIDDEN.test(field))).toEqual([]);
  }
});

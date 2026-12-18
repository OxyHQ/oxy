/**
 * The legacy `file_links.app` table names real, official applications.
 *
 * Its twin inside migration 0171 is held equal to it by
 * `db/schema/__tests__/fileReferencesMigration.test.ts`; this pins it to the
 * seed, so a renamed or re-identified official application cannot leave an
 * alias resolving to nothing: by its pinned id, else by its seed names.
 */

import { SEED_APPS } from '../../scripts/seedOxyApplicationsSpecs';
import {
  LEGACY_FILE_LINK_APPLICATIONS,
  legacyFileLinkApplication,
} from '../legacyFileLinkApplications';

describe('LEGACY_FILE_LINK_APPLICATIONS', () => {
  it('covers every app string found in use across the Oxy repositories', () => {
    expect(LEGACY_FILE_LINK_APPLICATIONS.map((entry) => entry.app).sort()).toEqual([
      'goway',
      'mercaria',
      'nilo',
      'oxy-mail',
      'profiles',
    ]);
  });

  it.each(LEGACY_FILE_LINK_APPLICATIONS.map((entry) => [entry.app, entry] as const))(
    '%s names one official seeded application, by its fixed id and its seed names',
    (_app, entry) => {
      // An alias whose seed pins an id resolves by that id, whatever the application is called now (Inbosh was seeded
      // as "Oxy Inbox", the name migration 0171 recorded): its spec is found by id. One without an id resolves by its
      // seed names, so those must be the spec's current name, then its legacy names.
      if (entry.applicationId !== null) {
        const spec = SEED_APPS.find((candidate) => candidate.id === entry.applicationId);
        expect(spec).toBeDefined();
        expect(spec?.type).not.toBe('third_party');
        return;
      }
      // A spec may pin its id after migration 0171 recorded the alias by name (Oxy Accounts, for `commerce`, ADR
      // 0076): 0171 is shipped and immutable, and resolving by the spec's current name stays exact either way.
      const [current, ...legacy] = entry.names;
      const spec = SEED_APPS.find((candidate) => candidate.name === current);
      expect(spec).toBeDefined();
      expect(spec?.type).not.toBe('third_party');
      expect(legacy).toEqual(spec?.legacyNames ?? []);
    },
  );

  it('finds an entry by its app string and nothing else', () => {
    expect(legacyFileLinkApplication('goway')?.names).toEqual(['GoWay']);
    expect(legacyFileLinkApplication('GoWay')).toBeUndefined();
    expect(legacyFileLinkApplication('73176d04c3654667138c23ec')).toBeUndefined();
  });
});

/**
 * `searchProjection.test.ts` again, served by the folded people-search query: everything
 * that suite promises about the previous query holds for the new one.
 */

import './searchProjection.test';
import { serveFoldedPeopleSearch } from '../../../test-support/foldedPeopleSearch';

serveFoldedPeopleSearch();

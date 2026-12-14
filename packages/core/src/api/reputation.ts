/**
 * @deprecated The feature is called **Ethos**. These are the former names of
 * `./ethos`, pointing at the same implementation.
 */
import { ETHOS_CACHE_PREFIX, type EthosApi, type EthosPage } from './ethos';

/** @deprecated Use `ETHOS_CACHE_PREFIX`. Same value: it is what cached reads are keyed by. */
export const REPUTATION_CACHE_PREFIX: string = ETHOS_CACHE_PREFIX;

/** @deprecated Use `EthosApi`. */
export type ReputationApi = EthosApi;

/** @deprecated Use `EthosPage`. */
export type ReputationPage = EthosPage;

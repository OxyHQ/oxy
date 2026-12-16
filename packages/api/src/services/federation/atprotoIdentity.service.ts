/**
 * The Bluesky identities of Oxy accounts that Mention publishes on its own PDS
 * (Mention docs/bluesky-native.md#identity). Oxy's part:
 *
 * - it holds each account's rotation key (`rotationKeys[0]` of the DID), created
 *   once and sealed (`utils/atprotoKeyBox.ts`);
 * - it records the DID once Mention created the account, after checking the PLC
 *   document names Oxy's key first, Mention's PDS and the handle;
 * - it knows those DIDs are local accounts: identity resolution never registers
 *   one as a remote identity (`isOwnAtprotoDid`), the way an actor on Oxy's own
 *   federation domain is never one.
 */

import { and, eq, isNull } from '@oxy.so/db/drizzle';
import { generateSecp256k1KeyPair } from '@oxy.so/protocol/secp256k1';
import { getDb } from '../../config/postgres';
import { atprotoIdentities } from '../../db/schema/atprotoIdentities';
import { users } from '../../db/schema/users';
import { userLinkedAccounts } from '../../db/schema/userLinkedAccounts';
import { sealRotationKey } from '../../utils/atprotoKeyBox';
import { secp256k1PublicKeyToMultikey } from '../../utils/multikey';
import { readFederationJson, safeFederationFetch } from './transport';

/** The only PDS a registered identity may live on. */
export const MENTION_PDS_ENDPOINT = 'https://pds.mention.org';
/** The only domain a registered handle may live under. */
export const MENTION_HANDLE_DOMAIN = 'mention.earth';
/** Where `did:plc` documents are read. */
const PLC_DIRECTORY = 'https://plc.directory';

const DID_PLC_RE = /^did:plc:[a-z2-7]{24}$/;
const HANDLE_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Why a registration was refused; the route maps each to a status. */
export class AtprotoIdentityRefused extends Error {
  constructor(
    readonly reason:
      | 'not_local_account'
      | 'linked_atproto_account'
      | 'no_rotation_key'
      | 'invalid_did'
      | 'invalid_handle'
      | 'plc_unavailable'
      | 'plc_mismatch'
      | 'did_taken',
    message: string,
  ) {
    super(message);
    this.name = 'AtprotoIdentityRefused';
  }
}

/** A secp256k1 public key (hex) as a `did:key`. */
export function secp256k1DidKey(publicKeyHex: string): string {
  return `did:key:${secp256k1PublicKeyToMultikey(publicKeyHex)}`;
}

/** True when `handle` is one label directly under mention.earth. */
export function isMentionHandle(handle: string): boolean {
  const suffix = `.${MENTION_HANDLE_DOMAIN}`;
  return handle.endsWith(suffix) && HANDLE_LABEL_RE.test(handle.slice(0, -suffix.length));
}

async function assertLocalAccount(userId: string): Promise<void> {
  const [user] = await getDb()
    .select({ type: users.type })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (user?.type !== 'local') {
    throw new AtprotoIdentityRefused('not_local_account', 'Not a local Oxy account');
  }
}

/**
 * The account's rotation public key (`did:key`), created and sealed on first
 * use. Two racing first calls insert once; both answer the stored key.
 */
export async function ensureRotationKey(userId: string): Promise<string> {
  await assertLocalAccount(userId);
  const db = getDb();
  const existing = await readRotationKey(userId);
  if (existing) return existing;
  // Someone who proved they own a Bluesky account brings THAT identity to
  // Mention (the migration, Mention docs/bluesky-native.md phase 2); a second,
  // new identity would duplicate them on Bluesky.
  if (await hasLiveAtprotoLink(userId)) {
    throw new AtprotoIdentityRefused(
      'linked_atproto_account',
      'The account has linked its own Bluesky account',
    );
  }
  const pair = generateSecp256k1KeyPair();
  await db
    .insert(atprotoIdentities)
    .values({
      userId,
      rotationKey: secp256k1DidKey(pair.publicKey),
      rotationKeySealed: sealRotationKey(userId, pair.privateKey),
    })
    .onConflictDoNothing({ target: atprotoIdentities.userId });
  const stored = await readRotationKey(userId);
  if (!stored) throw new Error('atproto rotation key was not stored');
  return stored;
}

/** Whether the account holds a live, proved link to a Bluesky (atproto) account. */
async function hasLiveAtprotoLink(userId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: userLinkedAccounts.id })
    .from(userLinkedAccounts)
    .where(
      and(
        eq(userLinkedAccounts.userId, userId),
        eq(userLinkedAccounts.network, 'atproto'),
        isNull(userLinkedAccounts.revokedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function readRotationKey(userId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ rotationKey: atprotoIdentities.rotationKey })
    .from(atprotoIdentities)
    .where(eq(atprotoIdentities.userId, userId))
    .limit(1);
  return row?.rotationKey ?? null;
}

/** The fields of a PLC document (`/<did>/data`) Oxy checks. */
interface PlcData {
  rotationKeys?: unknown;
  alsoKnownAs?: unknown;
  services?: { atproto_pds?: { type?: unknown; endpoint?: unknown } };
}

async function readPlcData(did: string): Promise<PlcData> {
  const response = await safeFederationFetch(`${PLC_DIRECTORY}/${did}/data`, {
    headers: { Accept: 'application/json' },
  });
  if (!response || response.status < 200 || response.status >= 300) {
    response?.response.destroy();
    throw new AtprotoIdentityRefused('plc_unavailable', 'The PLC document could not be read');
  }
  const data = await readFederationJson<PlcData>(response.response);
  if (!data) throw new AtprotoIdentityRefused('plc_unavailable', 'The PLC document is unreadable');
  return data;
}

/**
 * Whether a PLC document is one Oxy accepts for this account: Oxy's key first
 * among the rotation keys, Mention's PDS, and the handle.
 */
export function plcDataMatches(data: PlcData, rotationKey: string, handle: string): boolean {
  const rotationKeys = Array.isArray(data.rotationKeys) ? data.rotationKeys : [];
  const alsoKnownAs = Array.isArray(data.alsoKnownAs) ? data.alsoKnownAs : [];
  const pds = data.services?.atproto_pds;
  return (
    rotationKeys[0] === rotationKey &&
    alsoKnownAs[0] === `at://${handle}` &&
    pds?.type === 'AtprotoPersonalDataServer' &&
    pds.endpoint === MENTION_PDS_ENDPOINT
  );
}

/**
 * Record the account's DID and handle once Mention created them. Refused unless
 * the account already holds a rotation key, the DID's PLC document matches
 * ({@link plcDataMatches}) and no other account holds the DID. Idempotent.
 */
export async function registerAtprotoIdentity(
  userId: string,
  did: string,
  handle: string,
): Promise<void> {
  if (!DID_PLC_RE.test(did)) throw new AtprotoIdentityRefused('invalid_did', 'Not a did:plc');
  if (!isMentionHandle(handle)) {
    throw new AtprotoIdentityRefused('invalid_handle', 'Not a mention.earth handle');
  }
  const rotationKey = await readRotationKey(userId);
  if (!rotationKey) {
    throw new AtprotoIdentityRefused('no_rotation_key', 'The account holds no rotation key');
  }
  const holder = await atprotoIdentityByDid(did);
  if (holder && holder.userId !== userId) {
    throw new AtprotoIdentityRefused('did_taken', 'The DID belongs to another account');
  }
  // A DID another person proved they own (a linked Bluesky account) is theirs.
  const [linked] = await getDb()
    .select({ userId: userLinkedAccounts.userId })
    .from(userLinkedAccounts)
    .where(
      and(
        eq(userLinkedAccounts.network, 'atproto'),
        eq(userLinkedAccounts.accountKey, did),
        isNull(userLinkedAccounts.revokedAt),
      ),
    )
    .limit(1);
  if (linked && linked.userId !== userId) {
    throw new AtprotoIdentityRefused('did_taken', 'Another account has linked this DID');
  }
  if (!plcDataMatches(await readPlcData(did), rotationKey, handle)) {
    throw new AtprotoIdentityRefused('plc_mismatch', 'The PLC document does not match');
  }
  await getDb()
    .update(atprotoIdentities)
    .set({ did, handle })
    .where(eq(atprotoIdentities.userId, userId));
}

/** The registered identity of a DID (`userId`, `handle`), or null. One index probe. */
export async function atprotoIdentityByDid(
  did: string,
): Promise<{ userId: string; handle: string | null } | null> {
  const [row] = await getDb()
    .select({ userId: atprotoIdentities.userId, handle: atprotoIdentities.handle })
    .from(atprotoIdentities)
    .where(eq(atprotoIdentities.did, did))
    .limit(1);
  return row ?? null;
}

/** True when `did` is a local account's Bluesky identity. */
export async function isOwnAtprotoDid(did: string): Promise<boolean> {
  return DID_PLC_RE.test(did) && (await atprotoIdentityByDid(did)) !== null;
}

/**
 * The vouch-responsibility cascade, against a REAL Postgres: who is charged,
 * how much, exactly once, and how it is undone. Every account is random, so no
 * assertion depends on an empty table.
 */

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { generateSecp256k1KeyPair } from '@oxy.so/protocol/secp256k1';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { personhoodVouches } from '../../db/schema/personhoodVouches';
import { reputationTransactions } from '../../db/schema/reputationTransactions';
import { users } from '../../db/schema/users';
import { buildUserDid } from '../did.service';
import { getHead } from '../repoLog.service';
import { reputationService } from '../reputation.service';
import { signRecordEnvelope, verifyAndStoreRecord } from '../signedRecord.service';
import { reverseVouchCascade, runVouchCascade } from '../civic/vouchCascade.service';
import {
  VOUCH_CASCADE_SLASHED_ACTION,
  VOUCH_CASCADE_WINDOW_CAP,
} from '../../utils/reputation.constants';

interface Person {
  id: string;
  privateKey: string;
  publicKey: string;
}

async function person(): Promise<Person> {
  const keyPair = generateSecp256k1KeyPair();
  const [row] = await getDb()
    .insert(users)
    .values({ username: `u-${randomUUID().slice(0, 18)}`, publicKey: keyPair.publicKey })
    .returning({ id: users.id });
  return { id: row.id, privateKey: keyPair.privateKey, publicKey: keyPair.publicKey };
}

/** `voucher` stakes `stake` on `subject`, with a real signed record behind it. */
async function vouch(voucher: Person, subject: Person, stake: number): Promise<string> {
  const head = await getHead(voucher.id);
  const envelope = signRecordEnvelope(
    {
      version: 2,
      type: 'personhood_vouch',
      subject: buildUserDid(voucher.id),
      issuer: buildUserDid(voucher.id),
      record: { about: buildUserDid(subject.id), stake },
      issuedAt: Date.now(),
      seq: head ? head.seq + 1 : 0,
      prev: head ? head.headRecordId : null,
      collection: 'app.oxy.personhood',
      rkey: subject.id,
      publicKey: voucher.publicKey,
      alg: 'ES256K-DER-SHA256',
    },
    voucher.privateKey,
  );
  const stored = await verifyAndStoreRecord(envelope, voucher.id);
  if (!stored.ok) throw new Error(`vouch fixture failed: ${stored.reason}`);
  const [row] = await getDb()
    .insert(personhoodVouches)
    .values({
      voucherUserId: voucher.id,
      subjectUserId: subject.id,
      stakeAmount: stake,
      recordId: stored.record.recordId,
    })
    .returning({ id: personhoodVouches.id });
  return row.id;
}

const later = () => new Promise((resolve) => setTimeout(resolve, 15));

async function cascadeRows(userId: string) {
  return getDb()
    .select({
      points: reputationTransactions.points,
      depth: reputationTransactions.depth,
      causedBy: reputationTransactions.causedBy,
      status: reputationTransactions.status,
      reversed: reputationTransactions.reversedTransactionId,
    })
    .from(reputationTransactions)
    .where(eq(reputationTransactions.userId, userId));
}

async function net(userId: string): Promise<number> {
  const rows = await cascadeRows(userId);
  return rows.reduce((sum, row) => sum + row.points, 0);
}

const event = (subject: Person, offenceAt = new Date()) => ({
  eventId: `evt-${randomUUID()}`,
  subjectUserId: subject.id,
  offenceAt,
});

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('vouch cascade', () => {
  it('charges stake x 0.5^(depth-1) down a chain and stops at depth 3', async () => {
    const [fake, a, b, c, d] = await Promise.all([
      person(),
      person(),
      person(),
      person(),
      person(),
    ]);
    await vouch(a, fake, 10);
    await vouch(b, a, 20);
    await vouch(c, b, 40);
    await vouch(d, c, 100);
    await later();

    const ev = event(fake);
    await runVouchCascade(ev);

    expect(await cascadeRows(a.id)).toEqual([
      { points: -10, depth: 1, causedBy: ev.eventId, status: 'active', reversed: null },
    ]);
    expect((await cascadeRows(b.id))[0]).toMatchObject({ points: -10, depth: 2 });
    expect((await cascadeRows(c.id))[0]).toMatchObject({ points: -10, depth: 3 });
    expect(await cascadeRows(d.id)).toEqual([]);
    // The proven-fake person is not charged by their own cascade.
    expect(await cascadeRows(fake.id)).toEqual([]);
  });

  it('charges a person reached by two paths once, at the strongest', async () => {
    const [fake, a, b, x] = await Promise.all([person(), person(), person(), person()]);
    await vouch(a, fake, 10);
    await vouch(b, fake, 10);
    await vouch(x, a, 20);
    await vouch(x, b, 80);
    await later();

    await runVouchCascade(event(fake));

    const rows = await cascadeRows(x.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ points: -40, depth: 2 });
  });

  it('survives a cycle and charges each person once', async () => {
    const [fake, a, b] = await Promise.all([person(), person(), person()]);
    await vouch(a, fake, 10);
    await vouch(b, a, 10);
    await vouch(a, b, 10);
    await vouch(fake, b, 10);
    await later();

    await runVouchCascade(event(fake));

    expect(await cascadeRows(a.id)).toHaveLength(1);
    expect(await cascadeRows(b.id)).toHaveLength(1);
    expect(await cascadeRows(fake.id)).toEqual([]);
  });

  it('does not exempt a vouch withdrawn after the offence', async () => {
    const [fake, a, b] = await Promise.all([person(), person(), person()]);
    await vouch(a, fake, 10);
    const edge = await vouch(b, a, 10);
    await later();
    const offenceAt = new Date();
    await later();
    await getDb()
      .update(personhoodVouches)
      .set({ status: 'withdrawn' })
      .where(eq(personhoodVouches.id, edge));

    await runVouchCascade(event(fake, offenceAt));

    expect((await cascadeRows(b.id))[0]).toMatchObject({ points: -5, depth: 2 });
  });

  it('ignores a vouch withdrawn before the offence and one made after it', async () => {
    const [fake, gone, late] = await Promise.all([person(), person(), person()]);
    const edge = await vouch(gone, fake, 10);
    await getDb()
      .update(personhoodVouches)
      .set({ status: 'withdrawn' })
      .where(eq(personhoodVouches.id, edge));
    await later();
    const offenceAt = new Date();
    await later();
    await vouch(late, fake, 10);

    await runVouchCascade(event(fake, offenceAt));

    expect(await cascadeRows(gone.id)).toEqual([]);
    expect(await cascadeRows(late.id)).toEqual([]);
  });

  it('is idempotent across retries', async () => {
    const [fake, a] = await Promise.all([person(), person()]);
    await vouch(a, fake, 10);
    await later();
    const ev = event(fake);

    await runVouchCascade(ev);
    expect(await runVouchCascade(ev)).toEqual([]);

    expect(await cascadeRows(a.id)).toHaveLength(1);
    expect(await net(a.id)).toBe(-10);
  });

  it('caps what one person loses to cascades inside the window', async () => {
    const [fake, a] = await Promise.all([person(), person()]);
    await vouch(a, fake, 30);
    await getDb()
      .insert(reputationTransactions)
      .values({
        userId: a.id,
        points: -(VOUCH_CASCADE_WINDOW_CAP - 10),
        actionType: VOUCH_CASCADE_SLASHED_ACTION,
        category: 'penalty',
        causedBy: `evt-${randomUUID()}`,
        depth: 1,
      });
    await later();

    await runVouchCascade(event(fake));

    expect(await net(a.id)).toBe(-VOUCH_CASCADE_WINDOW_CAP);
  });

  it('reversing one penalty reverses the whole cascade with compensating rows', async () => {
    const [fake, a, b] = await Promise.all([person(), person(), person()]);
    await vouch(a, fake, 10);
    await vouch(b, a, 20);
    await later();
    const ev = event(fake);
    await runVouchCascade(ev);
    const [first] = await getDb()
      .select({ id: reputationTransactions.id })
      .from(reputationTransactions)
      .where(eq(reputationTransactions.userId, a.id));

    // The appeal path: overturning the first penalty runs `afterReversal`.
    await reputationService.reverseTransaction(first.id, { reason: 'appeal upheld' });

    expect(await net(a.id)).toBe(0);
    expect(await net(b.id)).toBe(0);
    const rows = await cascadeRows(b.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.causedBy === ev.eventId)).toBe(true);
    expect(await reverseVouchCascade(ev.eventId, {})).toBe(0);
    const [{ count }] = await getDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(reputationTransactions)
      .where(eq(reputationTransactions.causedBy, ev.eventId));
    expect(count).toBe(4);
  });
});

/**
 * `PG_PREPARED_STATEMENTS` on the API's own pool, measured on its hottest
 * cross-app path: a first-party service's `POST /auth/resources/introspect`
 * (every Oxy backend authenticates through it).
 *
 * The same requests are answered through the pool without and with prepared
 * statements, behind a proxy that reads the protocol the pool sends. The
 * answers must be byte for byte the same; the round trips must drop.
 */

import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { isPostgresJs4 } from '@oxy.so/db';
import express from 'express';
import postgres from 'postgres';
import request from 'supertest';
import { closePostgres, connectPostgres, getDb } from '../postgres';
import { applications, users } from '../../db/schema';
import { bindWorkloadIdentity } from '../../services/workloadIdentityBinding.service';
import { mintServiceToken } from '../../services/serviceTokenMint.service';
import router from '../../routes/resourceIntrospection';
import { errorHandler } from '../../middleware/errorHandler';

const server = express().use(express.json()).use(router).use(errorHandler);

/** A TCP proxy that counts the client's round trips: each simple Query, Flush or Sync. */
async function roundTripCounter(target: URL) {
  const sockets = new Set<net.Socket>();
  let roundTrips = 0;
  const proxy = net.createServer((client) => {
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    sockets.add(client).add(upstream);
    let buffer = Buffer.alloc(0);
    let startup = true;
    client.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const header = startup ? 4 : 5;
        if (buffer.length < header) break;
        const length = startup ? buffer.readUInt32BE(0) : buffer.readUInt32BE(1) + 1;
        if (buffer.length < length) break;
        const type = startup ? '' : String.fromCharCode(buffer[0] as number);
        if (type === 'Q' || type === 'H' || type === 'S') roundTrips += 1;
        buffer = buffer.subarray(length);
        startup = false;
      }
      upstream.write(chunk);
    });
    upstream.on('data', (chunk: Buffer) => client.write(chunk));
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('close', end).on('error', end);
    upstream.on('close', end).on('error', end);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const url = new URL(target.toString());
  url.hostname = '127.0.0.1';
  url.port = String((proxy.address() as net.AddressInfo).port);
  return {
    url: url.toString(),
    take() {
      const taken = roundTrips;
      roundTrips = 0;
      return taken;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        proxy.close(() => resolve());
      }),
  };
}

async function identity() {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning();
  const [app] = await getDb()
    .insert(applications)
    .values({
      name: 'Prepared statements receiver',
      ownerAccountId: owner.id,
      status: 'active',
      isOfficial: true,
      scopes: [],
    })
    .returning();
  const { binding } = await bindWorkloadIdentity({
    applicationId: app.id,
    subject: `arn:aws:iam::237343248947:role/test-${randomUUID()}`,
    environment: 'development',
    actor: { isPlatformStaff: true, describedAs: 'test' },
  });
  const claims = {
    appId: app.id,
    appName: app.name,
    credentialId: binding.attestationId,
    ownerAccountId: owner.id,
    environment: 'development' as const,
    tier: 'internal' as const,
    authority: 'first_party' as const,
  };
  return { appId: app.id, claims, token: mintServiceToken(claims) };
}

const databaseUrl = process.env.DATABASE_URL ?? '';
const preparedSetting = process.env.PG_PREPARED_STATEMENTS;

afterEach(async () => {
  await closePostgres();
  process.env.DATABASE_URL = databaseUrl;
  if (preparedSetting === undefined) delete process.env.PG_PREPARED_STATEMENTS;
  else process.env.PG_PREPARED_STATEMENTS = preparedSetting;
});

/** preparedStatements is refused on postgres.js 4.x until ported (see @oxy.so/db's changelog). */
const POSTGRES_JS_4 = isPostgresJs4(postgres('postgres://app@db.example.internal:5432/app'));

(POSTGRES_JS_4 ? it.skip : it)(
  'answers first-party introspection byte for byte the same in fewer round trips',
  async () => {
    const counter = await roundTripCounter(new URL(databaseUrl));
    try {
      // The receiver and the caller, and the caller's token addressed to the receiver.
      process.env.DATABASE_URL = databaseUrl;
      await connectPostgres();
      const receiver = await identity();
      const caller = await identity();
      const receiverToken = receiver.token;
      const token = mintServiceToken(caller.claims, `oxy-service:${receiver.appId}`);
      await closePostgres();

      const measured: Record<string, { bodies: string[]; roundTrips: number[] }> = {};
      for (const setting of ['false', 'true']) {
        process.env.DATABASE_URL = counter.url;
        process.env.PG_PREPARED_STATEMENTS = setting;
        await connectPostgres();
        const introspect = () =>
          request(server)
            .post('/introspect')
            .auth(receiverToken, { type: 'bearer' })
            .send({ token });
        await introspect(); // warm: each statement prepared on its connection
        await introspect();
        const bodies: string[] = [];
        const roundTrips: number[] = [];
        for (let run = 0; run < 5; run += 1) {
          counter.take();
          const response = await introspect();
          roundTrips.push(counter.take());
          expect(response.status).toBe(200);
          bodies.push(JSON.stringify(response.body));
        }
        measured[setting] = { bodies, roundTrips };
        await closePostgres();
      }

      const off = measured.false;
      const on = measured.true;
      expect(JSON.parse(off.bodies[0] as string)).toMatchObject({ active: true });
      expect(on.bodies).toEqual(off.bodies);
      // Measured 2026-12-01 on PostgreSQL 17: 20 round trips per request
      // unprepared, 10 prepared. Held loosely, so a query added to the path does
      // not fail this: at most 60% of the unprepared count, every run.
      on.roundTrips.forEach((count, run) => {
        expect(count).toBeLessThanOrEqual(Math.ceil((off.roundTrips[run] as number) * 0.6));
      });
    } finally {
      await counter.close();
    }
  },
);

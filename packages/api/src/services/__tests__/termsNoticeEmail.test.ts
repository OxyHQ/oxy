/**
 * The Terms & Privacy Policy notice email against a real Postgres. Delivery is
 * always a fake: nothing here can reach a mail relay.
 */

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { OXY_TERMS_VERSION } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { insertAccountFixtures } from '../../db/__fixtures__/accountIdentity';
import { accountTermsNotices } from '../../db/schema/accountTermsNotices';
import { emailSuppressions } from '../../db/schema/emailSuppressions';
import { users } from '../../db/schema/users';
import { parseTermsNoticeEmailArgs } from '../../scripts/termsNoticeEmailArgs';
import { renderTermsNoticeEmail } from '../termsNotice.mail';
import { recordSignupTermsAcceptance } from '../termsNotice.service';
import { previewTermsNoticeEmails, sendTermsNoticeEmails } from '../termsNoticeEmail.service';

const DAY_MS = 24 * 60 * 60 * 1000;

const tag = () => randomUUID().replace(/-/g, '').slice(0, 16);
const created: string[] = [];

async function account(overrides: Partial<typeof users.$inferInsert> = {}) {
  const email = `p${tag()}@example.com`;
  const [row] = await insertAccountFixtures(
    { username: `u${tag()}`, kind: 'personal', accountStatus: 'active', email, ...overrides },
    { id: users.id },
  );
  created.push(row.id);
  return { id: row.id, email: overrides.email === undefined ? email : overrides.email };
}

const noticeOf = async (accountId: string) =>
  (
    await getDb()
      .select()
      .from(accountTermsNotices)
      .where(eq(accountTermsNotices.accountId, accountId))
  )[0];

function relay(fail: (to: string) => boolean = () => false) {
  const delivered: { to: string; subject: string; text: string; messageId: string }[] = [];
  return {
    delivered,
    to: () => delivered.map((message) => message.to),
    deliver: async (message: (typeof delivered)[number]) => {
      if (fail(message.to)) throw new Error('relay refused');
      delivered.push(message);
    },
  };
}

beforeAll(connectPostgres);
afterAll(closePostgres);
afterEach(async () => {
  for (const id of created.splice(0)) await getDb().delete(users).where(eq(users.id, id));
});

it('sends once to each eligible account and nothing on a second run', async () => {
  const spanish = await account({ languages: ['es-ES'] });
  const english = await account();
  const noEmail = await account({ email: null });
  const bot = await account({ kind: 'bot', username: `u${tag()}bot` });
  const newAccount = await account();
  await recordSignupTermsAcceptance(getDb(), newAccount.id);
  const bounced = await account();
  await getDb()
    .insert(emailSuppressions)
    .values({
      address: bounced.email as string,
      reason: 'bounce_permanent',
      source: 'manual',
    });

  const first = relay();
  await sendTermsNoticeEmails({ deliver: first.deliver, batchSize: 1, pauseMs: 0 });

  expect(first.to()).toEqual(expect.arrayContaining([spanish.email, english.email]));
  for (const excluded of [bot, newAccount, bounced]) {
    expect(first.to()).not.toContain(excluded.email);
  }
  expect(await noticeOf(noEmail.id)).toBeUndefined();
  const message = first.delivered.find((item) => item.to === spanish.email);
  expect(message?.subject).toBe('Actualizamos nuestros Términos y la Política de privacidad');
  expect(message?.messageId).toContain(`terms-notice-${OXY_TERMS_VERSION}-${spanish.id}@`);
  const row = await noticeOf(spanish.id);
  expect(row.emailSentAt).not.toBeNull();
  expect(row.effectiveAt.getTime() - row.noticedAt.getTime()).toBe(30 * DAY_MS);

  const second = relay();
  await sendTermsNoticeEmails({ deliver: second.deliver, pauseMs: 0 });
  expect(second.to()).not.toContain(spanish.email);
  expect(second.to()).not.toContain(english.email);
});

it('leaves a failed account unsent and unchanged, for the next run', async () => {
  const target = await account();
  // A row the retired in-app notice made ten days ago.
  const noticedAt = new Date(Date.now() - 10 * DAY_MS);
  await getDb()
    .insert(accountTermsNotices)
    .values({
      accountId: target.id,
      version: OXY_TERMS_VERSION,
      noticedAt,
      effectiveAt: new Date(noticedAt.getTime() + 30 * DAY_MS),
    });
  const before = await noticeOf(target.id);

  const failing = relay((to) => to === target.email);
  const result = await sendTermsNoticeEmails({ deliver: failing.deliver, pauseMs: 0 });
  expect(result.failed).toBeGreaterThanOrEqual(1);
  expect(await noticeOf(target.id)).toEqual(before);

  const working = relay();
  const sentAt = new Date();
  await sendTermsNoticeEmails({ deliver: working.deliver, pauseMs: 0, now: () => sentAt });
  expect(working.to()).toContain(target.email);
  // Noticed ten days earlier: the email still gives 30 days from itself.
  const sent = await noticeOf(target.id);
  expect(sent.noticedAt.getTime()).toBe(noticedAt.getTime());
  expect(sent.effectiveAt.getTime()).toBe(sentAt.getTime() + 30 * DAY_MS);
  expect(sent.emailSentAt?.getTime()).toBe(sentAt.getTime());
});

it('leaves no row behind when the send to an account without one fails', async () => {
  const target = await account();

  const failing = relay((to) => to === target.email);
  const result = await sendTermsNoticeEmails({ deliver: failing.deliver, pauseMs: 0 });
  expect(result.failed).toBeGreaterThanOrEqual(1);
  expect(await noticeOf(target.id)).toBeUndefined();

  const working = relay();
  const sentAt = new Date();
  await sendTermsNoticeEmails({ deliver: working.deliver, pauseMs: 0, now: () => sentAt });
  expect(working.to()).toContain(target.email);
  const sent = await noticeOf(target.id);
  expect(sent.noticedAt.getTime()).toBe(sentAt.getTime());
  expect(sent.emailSentAt?.getTime()).toBe(sentAt.getTime());
});

it('stops after repeated failures', async () => {
  for (let index = 0; index < 12; index++) await account();
  const result = await sendTermsNoticeEmails({
    deliver: relay(() => true).deliver,
    pauseMs: 0,
  });
  expect(result).toEqual({ sent: 0, failed: 10, skipped: 0, aborted: true });
});

it('stops at the limit', async () => {
  await account();
  await account();
  const one = relay();
  await sendTermsNoticeEmails({ deliver: one.deliver, limit: 1, pauseMs: 0 });
  expect(one.delivered).toHaveLength(1);
});

it('previews the count and a masked sample without writing anything', async () => {
  const before = await previewTermsNoticeEmails();
  const added = await account();
  const after = await previewTermsNoticeEmails();
  expect(after.recipients).toBe(before.recipients + 1);
  expect(after.distinctAddresses).toBe(before.distinctAddresses + 1);
  expect(JSON.stringify(after)).not.toContain(added.email);
  expect(await noticeOf(added.id)).toBeUndefined();
});

it('writes the effective date and every link into both parts, escaped', () => {
  const mail = renderTermsNoticeEmail({
    language: 'en',
    username: '<ana>',
    effectiveAt: new Date('2027-01-02T23:00:00Z'),
  });
  for (const part of [mail.text, mail.html]) {
    expect(part).toContain('January 2, 2027');
    expect(part).toContain('https://oxy.so/transparency/legal/terms/#section-25');
    expect(part).toContain('https://oxy.so/transparency/legal/privacy/');
    expect(part).toContain('legal@oxy.so');
  }
  expect(mail.html).toContain('<a href="https://accounts.oxy.so/data">');
  for (const part of [mail.text, mail.html]) {
    expect(part).toContain('one set of Terms of Service for all Oxy services');
    expect(part).toContain('no longer have a separate annex for each app');
  }
  expect(mail.html).not.toContain('{{');
  expect(mail.html).not.toContain('<ana>');
  expect(
    renderTermsNoticeEmail({
      language: 'es',
      username: null,
      effectiveAt: new Date('2027-01-02T23:00:00Z'),
    }).text,
  ).toContain('2 de enero de 2027');
});

it('says there is one Terms of Service and names no per-app annex, in either language', () => {
  for (const language of ['en', 'es'] as const) {
    const mail = renderTermsNoticeEmail({
      language,
      username: null,
      effectiveAt: new Date('2027-01-02T23:00:00Z'),
    });
    // The one mention of an annex says there is none; the links name the Terms' sections.
    const withoutDenial = mail.text.replace(
      /separate annex for each app|un anexo para cada aplicación/,
      '',
    );
    expect(withoutDenial).not.toMatch(/annex|anexo/i);
    expect(mail.text).not.toMatch(/Terms & Conditions|Términos y Condiciones/);
    expect(mail.text).toContain('#section-24');
    expect(mail.text).toContain('#section-25');
  }
  expect(
    renderTermsNoticeEmail({
      language: 'es',
      username: null,
      effectiveAt: new Date('2027-01-02T23:00:00Z'),
    }).text,
  ).toContain('unos únicos Términos del Servicio para todos los servicios de Oxy');
});

it('sends only on an explicit --confirm', () => {
  expect(parseTermsNoticeEmailArgs(['--dry-run'])).toEqual({ mode: 'dry-run' });
  expect(parseTermsNoticeEmailArgs(['--confirm', '--limit=5', '--batch-size=2'])).toEqual({
    mode: 'send',
    limit: 5,
    batchSize: 2,
  });
  for (const args of [[], ['--limit=5'], ['--dry-run', '--confirm'], ['--yes'], ['--limit=0']]) {
    expect(() => parseTermsNoticeEmailArgs(args)).toThrow('Usage:');
  }
});

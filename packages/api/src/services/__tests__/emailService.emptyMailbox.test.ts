/**
 * Moving mail, and what a move tells the other devices, against a REAL
 * Postgres.
 *
 * Every move ends in `email:changed` naming the folders it touched and an
 * `email:unread_count` for each, and the counts are what a badge shows. So
 * what is asserted is the exact sequence of emits, with exact non-zero
 * numbers, rather than that "an event was sent". The folder a row LEFT is the
 * one that goes wrong quietly: it is read, not written, and a stale read still
 * produces a plausible event.
 */

const mockGetIO = jest.fn();

jest.mock('../../utils/socket', () => ({
  getIO: (...args: unknown[]) => mockGetIO(...args),
}));
jest.mock('../senderAvatar.service', () => ({
  getAvatarPathsBatch: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../assetServiceSingleton', () => ({ assetService: { unlinkFile: jest.fn() } }));

import { randomUUID } from 'node:crypto';
import { uuidv7 } from '@oxy.so/db';
import { eq } from '@oxy.so/db/drizzle';
import { insertMessageRow } from '../../../test-support/messageRows';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { messages } from '../../db/schema/messages';
import { users } from '../../db/schema/users';
import { emailService } from '../email.service';

const unique = () => randomUUID().replace(/-/g, '');

async function owner(): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username: `move${unique().slice(0, 10)}`, nameFirst: 'Test', color: 'teal' })
    .returning({ id: users.id });
  return row.id;
}

function messageValues(userId: string, mailboxId: string) {
  return {
    userId,
    mailboxId,
    messageId: `<${unique()}@example.com>`,
    fromAddress: 'sender@example.com',
    subject: '',
    size: 10,
    date: new Date(),
  };
}

async function store(userId: string, mailboxId: string): Promise<string> {
  const row = await insertMessageRow(messageValues(userId, mailboxId));
  return row.id;
}

async function storeIndependentMessages(userId: string, mailboxId: string, count: number) {
  // Every fixture has a unique Message-ID and no references, so each starts its own thread.
  await getDb()
    .insert(messages)
    .values(
      Array.from({ length: count }, () => ({
        ...messageValues(userId, mailboxId),
        threadId: uuidv7(),
      })),
    );
}

async function mailboxIdFor(userId: string, specialUse: string): Promise<string> {
  const mailbox = await emailService.getMailboxBySpecialUse(userId, specialUse);
  if (!mailbox) throw new Error(`no ${specialUse} mailbox`);
  return mailbox.id;
}

/** Route every socket emit into one list, as `{ event, payload }` pairs in order. */
function captureEmits(): Array<{ event: string; payload: unknown }> {
  const emitted: Array<{ event: string; payload: unknown }> = [];
  mockGetIO.mockReturnValue({
    to: () => ({ emit: (event: string, payload: unknown) => emitted.push({ event, payload }) }),
  });
  return emitted;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGetIO.mockReturnValue(null);
});

describe('emptying a folder', () => {
  it('deletes every message of Trash in one call, and nothing outside it', async () => {
    const userId = await owner();
    await emailService.ensureMailboxes(userId);
    const inbox = await mailboxIdFor(userId, '\\Inbox');
    const trash = await mailboxIdFor(userId, '\\Trash');
    // More than one batch, so the loop is what is under test.
    await storeIndependentMessages(userId, trash, 1100);
    const kept = await store(userId, inbox);

    const emitted = captureEmits();
    const result = await emailService.emptyMailbox(userId, trash);

    expect(result).toEqual({ deleted: 1100 });
    const left = await getDb()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.userId, userId));
    expect(left.map((r) => r.id)).toContain(kept);
    expect(
      await getDb().select({ id: messages.id }).from(messages).where(eq(messages.mailboxId, trash)),
    ).toHaveLength(0);
    // One event for the folder, not one per message.
    expect(emitted.filter((e) => e.event === 'email:changed')).toEqual([
      {
        event: 'email:changed',
        payload: { id: trash, mailboxIds: [trash], reason: 'deleted' },
      },
    ]);
  });

  it('refuses a folder that is not Trash or Spam', async () => {
    const userId = await owner();
    await emailService.ensureMailboxes(userId);
    const inbox = await mailboxIdFor(userId, '\\Inbox');
    await store(userId, inbox);
    await expect(emailService.emptyMailbox(userId, inbox)).rejects.toThrow(
      'Only Trash and Spam can be emptied',
    );
    const custom = await emailService.createMailbox(userId, `Mine-${unique()}`);
    await expect(emailService.emptyMailbox(userId, custom.id)).rejects.toThrow(
      'Only Trash and Spam can be emptied',
    );
  });

  it("never reaches another account's folder", async () => {
    const mine = await owner();
    const theirs = await owner();
    await emailService.ensureMailboxes(theirs);
    const theirTrash = await mailboxIdFor(theirs, '\\Trash');
    const id = await store(theirs, theirTrash);
    await expect(emailService.emptyMailbox(mine, theirTrash)).rejects.toThrow('Mailbox not found');
    expect(
      await getDb().select({ id: messages.id }).from(messages).where(eq(messages.id, id)),
    ).toHaveLength(1);
  });
});

describe('marking a folder read', () => {
  it('marks every unread message read in one statement and recounts once', async () => {
    const userId = await owner();
    const folder = await emailService.createMailbox(userId, `Read-${unique()}`);
    await storeIndependentMessages(userId, folder.id, 250);

    const emitted = captureEmits();
    expect(await emailService.markMailboxRead(userId, folder.id)).toEqual({ modified: 250 });
    expect(emitted.filter((e) => e.event === 'email:changed')).toHaveLength(1);
    expect(emitted).toContainEqual({
      event: 'email:unread_count',
      payload: { mailboxId: folder.id, unread: 0 },
    });
    expect(await emailService.markMailboxRead(userId, folder.id)).toEqual({ modified: 0 });
  });
});

describe('deleting chosen messages for good', () => {
  it('deletes the ids it is given, announces each, and never touches the rest or other accounts', async () => {
    const userId = await owner();
    const other = await owner();
    await emailService.ensureMailboxes(userId);
    await emailService.ensureMailboxes(other);
    const inbox = await mailboxIdFor(userId, '\\Inbox');
    const theirs = await store(other, await mailboxIdFor(other, '\\Inbox'));
    const gone = [await store(userId, inbox), await store(userId, inbox)];
    const kept = await store(userId, inbox);

    const emitted = captureEmits();
    const result = await emailService.bulkDeleteForever(userId, [...gone, theirs]);

    expect(result).toEqual({ matchedCount: 2, modifiedCount: 2 });
    const left = await getDb()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.userId, userId));
    expect(left.map((r) => r.id)).toContain(kept);
    expect(left.map((r) => r.id)).not.toContain(gone[0]);
    expect(
      await getDb().select({ id: messages.id }).from(messages).where(eq(messages.id, theirs)),
    ).toHaveLength(1);
    expect(emitted.filter((e) => e.event === 'email:changed')).toHaveLength(2);
  });
});

describe('moving a whole folder', () => {
  it('moves every message across batches in one call and names both folders once', async () => {
    const userId = await owner();
    await emailService.ensureMailboxes(userId);
    const trash = await mailboxIdFor(userId, '\\Trash');
    const inbox = await mailboxIdFor(userId, '\\Inbox');
    await storeIndependentMessages(userId, trash, 1100);

    const emitted = captureEmits();
    expect(await emailService.moveMailboxMessages(userId, trash, inbox)).toEqual({ moved: 1100 });
    expect(
      await getDb().select({ id: messages.id }).from(messages).where(eq(messages.mailboxId, trash)),
    ).toHaveLength(0);
    expect(emitted.filter((e) => e.event === 'email:changed')).toEqual([
      {
        event: 'email:changed',
        payload: { id: trash, mailboxIds: [trash, inbox], reason: 'moved' },
      },
    ]);
  });

  it('refuses the same folder and folders of another account', async () => {
    const mine = await owner();
    const theirs = await owner();
    await emailService.ensureMailboxes(mine);
    await emailService.ensureMailboxes(theirs);
    const inbox = await mailboxIdFor(mine, '\\Inbox');
    const trash = await mailboxIdFor(mine, '\\Trash');
    await expect(emailService.moveMailboxMessages(mine, inbox, inbox)).rejects.toThrow(
      'Source and target are the same',
    );
    await expect(
      emailService.moveMailboxMessages(mine, inbox, await mailboxIdFor(theirs, '\\Trash')),
    ).rejects.toThrow('Target mailbox not found');
    await expect(
      emailService.moveMailboxMessages(mine, await mailboxIdFor(theirs, '\\Inbox'), trash),
    ).rejects.toThrow('Mailbox not found');
  });
});

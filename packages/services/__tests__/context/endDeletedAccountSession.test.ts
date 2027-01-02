/**
 * `endDeletedAccountSession` — what an app still holds of a deleted account.
 *
 * `accountDeletion.test.tsx` runs the whole deletion in both orders; these are
 * the cases around it: somebody else signing in while the deletion is being
 * answered, a device that cannot be asked, and the accounts the deleted one
 * operated.
 */
import { endDeletedAccountSession } from '../../src/ui/context/endDeletedAccountSession';

interface Account {
  accountId: string;
  sessionId: string;
  operatedByUserId?: string;
}
const ADA: Account = { accountId: 'ada', sessionId: 's-ada' };
const ORG: Account = { accountId: 'org', sessionId: 's-org', operatedByUserId: 'ada' };
const BOB: Account = { accountId: 'bob', sessionId: 's-bob' };
const credential = (account: Account) => ({
  sessionId: account.sessionId,
  userId: account.accountId,
  deviceId: 'dev-1',
  deviceSecret: 'secret',
});

function setup(over: {
  accounts: Account[];
  bearer: string | null;
  viewer: string | null;
  held?: ReturnType<typeof credential> | null;
  minted?: string | null;
  identityBound?: boolean;
}) {
  let bearer = over.bearer;
  const deps = {
    oxyServices: {
      session: {
        get userId() {
          return bearer;
        },
      },
      http: {
        refreshAccessToken: jest.fn(async () => {
          if (over.minted) bearer = over.minted;
          return over.minted ?? null;
        }),
      },
    },
    store: {
      load: jest.fn(async () => (over.held === undefined ? credential(ADA) : over.held)),
      clear: jest.fn(async () => undefined),
      setAutomaticIdentitySignInSuppressed: jest.fn(async () => true),
    },
    runtime: { getSnapshot: () => ({ account: over.viewer ? { id: over.viewer } : null }) },
    sessionClient: {
      getState: () => ({ accounts: over.accounts }),
      bootstrap: jest.fn(async () => undefined),
      resetLocalState: jest.fn(),
    },
    syncFromClient: jest.fn(async () => undefined),
    clearSessionState: jest.fn(async () => undefined),
    identityBound: over.identityBound ?? false,
  };
  const end = () => endDeletedAccountSession('ada', credential(ADA), deps as never);
  return { ...deps, end };
}

it('leaves a sign-in made since alone: its credential and its session', async () => {
  // Signed out by the push, somebody else signed in before the answer came.
  const t = setup({ accounts: [BOB], bearer: 'bob', viewer: 'bob', held: credential(BOB) });
  await t.end();
  expect(t.store.clear).not.toHaveBeenCalled();
  expect(t.clearSessionState).not.toHaveBeenCalled();
});

it('leaves a credential saved by a sign-in still on its way to the device', async () => {
  const t = setup({ accounts: [], bearer: null, viewer: null, held: credential(BOB) });
  await t.end();
  expect(t.store.clear).not.toHaveBeenCalled();
});

it('keeps the device credential when it cannot be asked and somebody else was known', async () => {
  const t = setup({ accounts: [ADA, BOB], bearer: 'ada', viewer: 'ada' });
  await t.end();
  expect(t.store.clear).not.toHaveBeenCalled();
  expect(t.sessionClient.resetLocalState).not.toHaveBeenCalled();
  // The deleted account itself is gone from the screen either way.
  expect(t.clearSessionState).toHaveBeenCalledTimes(1);
});

it('counts the accounts the deleted one operated as gone with it', async () => {
  const t = setup({ accounts: [ADA, ORG], bearer: 'ada', viewer: 'ada' });
  await t.end();
  expect(t.store.clear).toHaveBeenCalledTimes(1);
  expect(t.sessionClient.resetLocalState).toHaveBeenCalledTimes(1);
  expect(t.clearSessionState).toHaveBeenCalledTimes(1);
});

it('trusts the device over what this app knew: a token for somebody else keeps everything', async () => {
  const t = setup({ accounts: [ADA], bearer: 'ada', viewer: 'bob', minted: 'bob' });
  await t.end();
  expect(t.sessionClient.bootstrap).toHaveBeenCalledTimes(1);
  expect(t.store.clear).not.toHaveBeenCalled();
  expect(t.clearSessionState).not.toHaveBeenCalled();
});

it('never moves an identity-bound app to another account', async () => {
  const t = setup({ accounts: [], bearer: null, viewer: null, identityBound: true });
  await t.end();
  expect(t.oxyServices.http.refreshAccessToken).not.toHaveBeenCalled();
  expect(t.store.setAutomaticIdentitySignInSuppressed).not.toHaveBeenCalled();
  expect(t.store.clear).toHaveBeenCalledTimes(1);
});

it('never rejects: the account is gone whatever happens here', async () => {
  const t = setup({ accounts: [ADA], bearer: 'ada', viewer: 'ada' });
  t.store.load.mockRejectedValue(new Error('storage'));
  t.store.clear.mockRejectedValue(new Error('storage'));
  t.clearSessionState.mockRejectedValue(new Error('storage'));
  await expect(t.end()).resolves.toBeUndefined();
});

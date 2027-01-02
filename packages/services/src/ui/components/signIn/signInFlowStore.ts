/**
 * Where the account dialog's sign-in and sign-up screens keep their step while
 * the dialog is open.
 *
 * The dialog is a responsive surface: Bloom renders it as a bottom sheet below
 * `md` and as a centered card from `md`, two different trees, so crossing the
 * breakpoint (a resized window, a rotated tablet) remounts the screen inside.
 * Held in component state, the step went with it: a person on "Two-step
 * verification" found the dialog back at "Sign in", their emailed code spent.
 * The step lives here instead, per account-dialog controller, and is dropped
 * when the dialog closes (`OxyContext`). In memory only — the request secret it
 * holds never touches storage.
 *
 * The dialog is also remounted BY the sign-in it runs: installing the session
 * makes the account active, and an app that resets its tree for a new account
 * (Mention's `AccountSwitchReset`) takes the surface host down and up again with
 * the dialog still open, or still closing. So a step whose session is being
 * installed is kept until the dialog is next opened ({@link installFlowSession}):
 * a remounted screen shows that step, busy, instead of starting over.
 */

import { useEffect, useRef } from 'react';

interface SavedFlow {
  value: unknown;
  /** Kept when the dialog closes, until it is next opened. */
  untilReopened: boolean;
}

const flows = new WeakMap<object, Map<string, SavedFlow>>();

/** The saved state of flow `key` in the dialog `owner` drives, if any. */
export function readSignInFlow<T>(owner: object | null | undefined, key: string): T | undefined {
  if (!owner) return undefined;
  return flows.get(owner)?.get(key)?.value as T | undefined;
}

/**
 * Save the state of flow `key`; `undefined` drops it. It is dropped when the
 * dialog closes, unless `untilReopened`.
 */
export function writeSignInFlow(
  owner: object | null | undefined,
  key: string,
  value: unknown,
  { untilReopened = false }: { untilReopened?: boolean } = {},
): void {
  if (!owner) return;
  let saved = flows.get(owner);
  if (value === undefined) {
    saved?.delete(key);
    return;
  }
  if (!saved) {
    saved = new Map();
    flows.set(owner, saved);
  }
  saved.set(key, { value, untilReopened });
}

/** Drop every flow the dialog `owner` drives: it is being opened anew. */
export function clearSignInFlows(owner: object | null | undefined): void {
  if (owner) flows.delete(owner);
}

/**
 * The dialog `owner` drives closed: drop what it was on, except what its screen
 * still needs while it animates away.
 */
export function closeSignInFlows(owner: object | null | undefined): void {
  const saved = owner ? flows.get(owner) : undefined;
  if (!saved) return;
  for (const [key, flow] of saved) if (!flow.untilReopened) saved.delete(key);
}

/** A saved flow whose session is being installed, or has been. */
export interface InstallingFlow {
  /** Settles with the installation: a remounted screen reports its failure. */
  installing?: Promise<void>;
}

/**
 * Install the session flow `key` obtained, keeping `shown` as what a screen
 * remounted meanwhile, or while the dialog closes, restores. A failed
 * installation puts the flow back as it was, and rejects.
 */
export async function installFlowSession(
  owner: object | null | undefined,
  key: string,
  shown: object | undefined,
  install: () => Promise<void>,
): Promise<void> {
  const before = readSignInFlow(owner, key);
  const installing = install();
  writeSignInFlow(owner, key, { ...shown, installing } satisfies InstallingFlow, {
    untilReopened: true,
  });
  try {
    await installing;
  } catch (reason) {
    if (readSignInFlow<InstallingFlow>(owner, key)?.installing === installing) {
      writeSignInFlow(owner, key, before);
    }
    throw reason;
  }
}

/** Report the failure of an installation this screen was remounted in the middle of. */
export function useInstallFailure(
  installing: Promise<void> | undefined,
  onFailed: (reason: unknown) => void,
): void {
  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onFailedRef.current = onFailed;
  }, [onFailed]);
  useEffect(() => {
    if (!installing) return;
    let mounted = true;
    installing.catch((reason: unknown) => {
      if (mounted) onFailedRef.current(reason);
    });
    return () => {
      mounted = false;
    };
  }, [installing]);
}

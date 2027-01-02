/**
 * How far a deletion started in a surface has gone.
 *
 * Deleting an account signs it out, usually before the server has answered, and
 * an app that resets its tree on an account change remounts the screen in the
 * middle of it. Held in component state the deletion was forgotten there: the
 * remounted panel had no account to describe and never said it was done. It is
 * kept against the surface instead (`useSurfaceOwner`), and goes with it.
 */

import { useCallback, useState, useSyncExternalStore } from 'react';
import { useSurfaceOwner } from '../../hooks/useSurfaceOwner';

export interface AccountDeletionFlow {
  accountId: string;
  phase: 'deleting' | 'deleted';
}

const flows = new WeakMap<object, AccountDeletionFlow>();
const listeners = new WeakMap<object, Set<() => void>>();

function setFlow(owner: object, flow: AccountDeletionFlow | null): void {
  if (flow) flows.set(owner, flow);
  else flows.delete(owner);
  for (const listener of [...(listeners.get(owner) ?? [])]) listener();
}

/** The deletion running in this surface (or, outside one, in this component). */
export function useAccountDeletionFlow(): [
  AccountDeletionFlow | null,
  (flow: AccountDeletionFlow | null) => void,
] {
  const [ownOwner] = useState(() => ({}));
  const owner = useSurfaceOwner() ?? ownOwner;
  const subscribe = useCallback(
    (listener: () => void) => {
      const held = listeners.get(owner) ?? new Set();
      listeners.set(owner, held);
      held.add(listener);
      return () => {
        held.delete(listener);
      };
    },
    [owner],
  );
  const read = useCallback(() => flows.get(owner) ?? null, [owner]);
  const flow = useSyncExternalStore(subscribe, read, read);
  const update = useCallback((next: AccountDeletionFlow | null) => setFlow(owner, next), [owner]);
  return [flow, update];
}

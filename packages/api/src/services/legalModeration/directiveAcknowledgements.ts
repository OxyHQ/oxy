/**
 * What happens when an application acknowledges a directive.
 *
 * A directive is issued by a flow that then waits on the application: a DMCA
 * takedown of a page (it needs the author and the files the page showed), an
 * authority order (it confirms its effect once every target is enforced). Each
 * flow registers its handler here; the acknowledgement route runs the one that
 * matches the directive's `source_type`, in the acknowledgement's transaction.
 *
 * No flow is registered yet in this release of the module: the registry is the
 * seam the DMCA and authority-order flows plug into.
 */

import type { Transaction } from '../../config/postgres';
import type { AcknowledgedDirective } from './moderationDirectives.service';

export type DirectiveAckHandler = (
  tx: Transaction,
  acknowledged: AcknowledgedDirective,
) => Promise<void>;

const handlers = new Map<string, DirectiveAckHandler>();

/** Register the handler for directives whose `source_type` is `sourceType`. */
export function registerDirectiveAckHandler(
  sourceType: string,
  handler: DirectiveAckHandler,
): void {
  handlers.set(sourceType, handler);
}

/** Run the handler for this directive's source, if one is registered. */
export async function handleDirectiveAcknowledged(
  tx: Transaction,
  acknowledged: AcknowledgedDirective,
): Promise<void> {
  const handler = handlers.get(acknowledged.directive.sourceType);
  if (handler) await handler(tx, acknowledged);
}

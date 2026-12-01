import { parseContract, publicApplicationCheck } from '@oxy.so/contracts/client';
import type { OxyServices } from '../OxyServices';
import type { SessionLane } from '../boot/webSessionColdBoot';

/**
 * The registry's lane for an application: a third-party app that is neither
 * official nor internal signs in through OAuth; every other app joins the
 * device session. Names and origins confer no trust; only the active registry
 * projection does.
 */
export function classifyApplicationSessionLane(metadata: unknown): SessionLane {
  const application = parseContract(publicApplicationCheck, metadata);
  return application.type === 'third_party' && !application.isOfficial && !application.isInternal
    ? 'oauth'
    : 'device';
}

const APPLICATION_CLASSIFICATION_DEADLINE_MS = 5000;

/**
 * Ask the registry which lane `clientId` is in. Rejects when there is no
 * client id, the application is inactive or unknown, or the registry does not
 * answer within 5 s: a boot that cannot classify uses no local secret.
 */
export async function resolveApplicationSessionLane(
  oxyServices: OxyServices,
  clientId: string | null | undefined,
): Promise<SessionLane> {
  if (!clientId) throw new Error('A registered clientId is required');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const metadata = await Promise.race([
      oxyServices.apps.getPublic(clientId, { cache: false }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Application classification timed out')),
          APPLICATION_CLASSIFICATION_DEADLINE_MS,
        );
      }),
    ]);
    return classifyApplicationSessionLane(metadata);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

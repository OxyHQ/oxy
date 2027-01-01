/**
 * ECS task scale-in protection for a worker holding a long job.
 *
 * Autoscaling and deployments stop any task they like, and ECS kills it 30 s
 * later: a film transcode that had run for an hour started over (2026-12-13,
 * one was stopped three minutes after it began). A protected task is left
 * running until it releases the protection or the expiry passes; a Spot
 * interruption still stops it, and the job is then claimed again.
 *
 * A protection cannot be counted on to be RENEWED. A rolling deployment scales
 * the task's old deployment to a desired count of 0, and ECS then refuses to
 * protect any of its tasks again (`DEPLOYMENT_BLOCKED`: more protected tasks
 * than the deployment's desired count), so an encode that outlived its first
 * window across a deploy lost its protection at the expiry (2027-01-01: two
 * 1080p ladders of 70-minute films). The window is therefore the longest ECS
 * allows, and the job's own limits (the ffmpeg timeouts) decide when it ends, not the
 * expiry; `taskProtectionHold.ts` asks again when a request is refused.
 *
 * `ECS_AGENT_URI` is set by ECS itself, so outside ECS this does nothing. It is
 * best effort: the job runs either way. The task role needs
 * `ecs:UpdateTaskProtection` (oxy-infra `iam-task-roles.tf`).
 *
 * https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-scale-in-protection.html
 */

import { logger } from '../utils/logger';
import { tracedFetch } from '../utils/tracedFetch';

/**
 * How long one protection lasts unless renewed: the most ECS accepts (2,880 minutes, 48 hours,
 * https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-scale-in-protection-endpoint.html).
 * Past a crash the task is gone with its protection, and a finished or failed job releases it.
 */
export const TASK_PROTECTION_MINUTES = 2_880;
const REQUEST_TIMEOUT_MS = 5_000;

/**
 * Sets or releases the protection. Resolves true when the task is in the state asked for
 * (also where there is nothing to protect: outside ECS), false when ECS refused or could not be
 * reached, so a caller can try again.
 */
export async function setTaskProtection(
  enabled: boolean,
  request: typeof tracedFetch = tracedFetch,
): Promise<boolean> {
  const agent = process.env.ECS_AGENT_URI;
  if (!agent) return true;
  try {
    const response = await request(`${agent}/task-protection/v1/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        enabled
          ? { ProtectionEnabled: true, ExpiresInMinutes: TASK_PROTECTION_MINUTES }
          : { ProtectionEnabled: false },
      ),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await response.json()) as { failure?: unknown; error?: unknown };
    if (!response.ok || body.failure || body.error) {
      logger.warn('Task scale-in protection was refused', {
        enabled,
        status: response.status,
        detail: JSON.stringify(body.failure ?? body.error ?? {}),
      });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn('Task scale-in protection could not be set', {
      enabled,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

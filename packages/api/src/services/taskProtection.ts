/**
 * ECS task scale-in protection for a worker holding a long job.
 *
 * Autoscaling and deployments stop any task they like, and ECS kills it 30 s
 * later: a film transcode that had run for an hour started over (2026-12-13,
 * one was stopped three minutes after it began). A protected task is left
 * running until it releases the protection or the expiry passes; a Spot
 * interruption still stops it, and the job is then claimed again.
 *
 * `ECS_AGENT_URI` is set by ECS itself, so outside ECS this does nothing. It is
 * best effort: the job runs either way. The task role needs
 * `ecs:UpdateTaskProtection` (oxy-infra `iam-task-roles.tf`).
 *
 * https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-scale-in-protection.html
 */

import { logger } from '../utils/logger';
import { tracedFetch } from '../utils/tracedFetch';

/** How long one protection lasts unless renewed: past a crash, it expires. */
export const TASK_PROTECTION_MINUTES = 120;
const REQUEST_TIMEOUT_MS = 5_000;

export async function setTaskProtection(
  enabled: boolean,
  request: typeof tracedFetch = tracedFetch,
): Promise<void> {
  const agent = process.env.ECS_AGENT_URI;
  if (!agent) return;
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
    }
  } catch (error) {
    logger.warn('Task scale-in protection could not be set', {
      enabled,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

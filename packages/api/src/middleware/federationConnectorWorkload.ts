/**
 * Admit only the platform's federation connector: the attested workload of
 * Mention's backend task (ADR 0069).
 *
 * The routes behind this answer about many people's follows and name no account,
 * so being a first-party service is not enough, nor is being Mention: the
 * application has other workloads, its public MCP server among them, and none of
 * them mirrors follows. Nothing a request claims counts. The application and the
 * workload identity are read from the live rows the token names. No scope,
 * delegation, session or credential opens them.
 */

import type { NextFunction, Response } from 'express';
import {
  MENTION_APPLICATION_ID,
  MENTION_TASK_WORKLOAD_IDENTITY,
} from '../scripts/seedOxyApplicationsSpecs';
import { resolveServiceTokenPrincipal } from '../services/attribution.service';
import { asyncHandler } from '../utils/asyncHandler';
import { ForbiddenError } from '../utils/error';
import { logger } from '../utils/logger';
import type { ServiceAuthRequest } from './auth';

/** Runs after `serviceAuthMiddleware`, which verified the token. */
export const requireFederationConnector = asyncHandler(
  async (req: ServiceAuthRequest, _res: Response, next: NextFunction) => {
    const resolution = req.serviceApp
      ? await resolveServiceTokenPrincipal(req.serviceApp)
      : undefined;
    if (
      resolution?.status !== 'resolved' ||
      resolution.principal.proof !== 'workload' ||
      resolution.principal.authority !== 'first_party' ||
      resolution.principal.applicationId !== MENTION_APPLICATION_ID ||
      // For a workload, `credentialId` is the handle derived from the bound
      // subject (the task role), the same across deploys and tasks.
      resolution.principal.credentialId !== MENTION_TASK_WORKLOAD_IDENTITY.credentialId
    ) {
      logger.warn('federation.connector.refused', {
        applicationId: req.serviceApp?.appId,
        credentialId: req.serviceApp?.credentialId,
      });
      throw new ForbiddenError('Only the federation connector may read this');
    }
    next();
  },
);

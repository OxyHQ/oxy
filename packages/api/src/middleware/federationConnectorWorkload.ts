/**
 * Admit only the platform's federation connector: Mention's own attested
 * workload (ADR 0069).
 *
 * The routes behind this answer about many people's follows and name no account,
 * so being a first-party service is not enough, and neither is anything a request
 * can claim: the application is read from the live row the token names. No scope,
 * delegation, session or credential opens them.
 */

import type { NextFunction, Response } from 'express';
import { MENTION_APPLICATION_ID } from '../scripts/seedOxyApplicationsSpecs';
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
      resolution.principal.applicationId !== MENTION_APPLICATION_ID
    ) {
      logger.warn('federation.connector.refused', { applicationId: req.serviceApp?.appId });
      throw new ForbiddenError('Only the federation connector may read this');
    }
    next();
  },
);

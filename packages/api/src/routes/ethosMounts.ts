/**
 * Where the Ethos API is mounted: `/ethos/*`, and the deprecated `/reputation/*`
 * spelling of it (the feature was called Reputation).
 *
 * Both mount the SAME routers, so there is one handler per route. An answer to
 * the former path is marked deprecated (RFC 9745) and links its successor
 * (RFC 5829); nothing about how the request is handled differs.
 *
 * Each pair mounts `…/moderation` BEFORE its parent so the more specific prefix
 * wins: the parent router applies `authMiddleware` to everything after its own
 * public reads, and the bridge's service-credential routes must not pass
 * through it.
 */

import type { NextFunction, Request, Response, Router } from 'express';
import ethosRoutes from './ethos.routes';
import moderationEthosRoutes from './moderationEthos.routes';

/** 2026-12-14T00:00:00Z, the day `/ethos/*` replaced `/reputation/*`. */
const DEPRECATED_SINCE = '@1797206400';

function deprecatedReputationPath(req: Request, res: Response, next: NextFunction): void {
  // `baseUrl` is the matched mount, so only the prefix is rewritten: an id or a
  // query that happens to contain the word travels unchanged.
  const successor = req.baseUrl.replace(/\/reputation(?=\/|$)/, '/ethos') + req.url;
  res.setHeader('Deprecation', DEPRECATED_SINCE);
  res.setHeader('Link', `<${successor}>; rel="successor-version"`);
  next();
}

export function mountEthosRoutes(router: Router): void {
  router.use('/ethos/moderation', moderationEthosRoutes);
  router.use('/ethos', ethosRoutes);
  router.use('/reputation/moderation', deprecatedReputationPath, moderationEthosRoutes);
  router.use('/reputation', deprecatedReputationPath, ethosRoutes);
}

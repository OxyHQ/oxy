import { type RequestHandler, Router } from 'express';
import { authMiddleware } from '../middleware/auth';
import { freeEncryptedStorage, getStorageUsage } from '../controllers/storage.controller';
import type { NamedRouteParams } from '../types/routeParams';

const router = Router();

/** A person's operation on their own files, as `/assets`' `ownAssetAuth`: a supervised account may do it too. */
const ownFilesAuth: RequestHandler<NamedRouteParams> = (req, res, next) => {
  res.locals.supervisedSelfOperation = true;
  return authMiddleware(req, res, next);
};

/**
 * @openapi
 * /storage/usage:
 *   get:
 *     tags:
 *       - Files
 *     summary: Get the authenticated user's storage usage
 *     description: >
 *       Return the total bytes used and the user's storage quota for the
 *       file-storage feature. Used by the storage settings UI to render
 *       progress bars and quota warnings.
 *     responses:
 *       200:
 *         description: Storage usage.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 used:
 *                   type: integer
 *                   description: Bytes consumed.
 *                   example: 1073741824
 *                 quota:
 *                   type: integer
 *                   description: Bytes available.
 *                   example: 10737418240
 *                 percent:
 *                   type: number
 *                   description: Percentage used (0-1).
 *                   example: 0.1
 *                 encryptedFiles:
 *                   type: array
 *                   description: >
 *                     The account's end-to-end encrypted files (uploaded with
 *                     `encrypted`, active or in trash), one item per
 *                     application they came from, most bytes first. They are
 *                     in `totalUsedBytes` but in no category, and `GET
 *                     /assets` does not list them. `applicationId` is null for
 *                     files no application was recorded for; `name` is the
 *                     application's registry name, null when unattributed or
 *                     no longer registered. Free one with `DELETE
 *                     /storage/encrypted/{application}`.
 *                   items:
 *                     type: object
 *                     properties:
 *                       applicationId:
 *                         type: string
 *                         nullable: true
 *                       name:
 *                         type: string
 *                         nullable: true
 *                       icon:
 *                         type: string
 *                         nullable: true
 *                       bytes:
 *                         type: integer
 *                       count:
 *                         type: integer
 *       401:
 *         description: Missing or invalid bearer token.
 */
router.get('/usage', authMiddleware, getStorageUsage);

/**
 * @openapi
 * /storage/encrypted/{application}:
 *   delete:
 *     tags:
 *       - Files
 *     summary: Free the space one application's encrypted files take
 *     description: >
 *       Deletes for good (not to trash) the signed-in account's end-to-end
 *       encrypted files recorded for `application` — an application id from
 *       `GET /storage/usage` `encryptedFiles`, or `unattributed` for those no
 *       application was recorded for — active or in trash, a batch at a time.
 *       Nobody can open them afterwards, in the app or anywhere else. Never
 *       touches another account's files, plain files, or another
 *       application's. Call again while `hasMore` is true.
 *     parameters:
 *       - name: application
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: What this call deleted.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 applicationId:
 *                   type: string
 *                   nullable: true
 *                 deletedCount:
 *                   type: integer
 *                 deletedBytes:
 *                   type: integer
 *                 hasMore:
 *                   type: boolean
 *       400:
 *         description: Missing or overlong application.
 *       401:
 *         description: Missing or invalid bearer token.
 */
router.delete('/encrypted/:application', ownFilesAuth, freeEncryptedStorage);

export default router;

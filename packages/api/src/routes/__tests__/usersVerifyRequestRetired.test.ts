/**
 * POST /users/verify/request is retired: verification comes from an account's
 * reputation and cannot be requested. Old clients get 410 Gone with a reason,
 * signed in or not, whatever they send.
 */

import express from 'express';
import request from 'supertest';

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  serviceAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalUserOrServiceAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveViewerId: jest.fn(),
}));
jest.mock('../../services/email.service', () => ({
  emailService: { deleteAllUserData: jest.fn() },
}));
jest.mock('../../services/federation.service', () => ({
  federationService: { scheduleAvatarRefresh: jest.fn() },
}));
jest.mock('../../services/assetServiceSingleton', () => ({
  assetService: { ensureOwnedAssetPublic: jest.fn() },
  s3Service: {},
}));
jest.mock('../../services/user.service', () => ({ userService: {} }));
jest.mock('../../services/identityExport.service', () => ({ buildExportBundle: jest.fn() }));
jest.mock('../../services/signature.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../controllers/users.controller', () => ({
  UsersController: class {
    searchUsers = jest.fn();
  },
}));
jest.mock('../../utils/userCache', () => ({
  __esModule: true,
  default: { invalidate: jest.fn() },
}));
jest.mock('../../utils/validation', () => ({ resolveUserIdToObjectId: jest.fn() }));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import usersRouter from '../users';
import { errorHandler } from '../../middleware/errorHandler';

const app = express();
app.use(express.json());
app.use('/users', usersRouter);
app.use(errorHandler);

test('asking for verification answers 410 with the reason', async () => {
  const res = await request(app)
    .post('/users/verify/request')
    .send({ reason: 'I am notable', evidence: 'https://example.com' });

  expect(res.status).toBe(410);
  expect(res.body).toMatchObject({
    error: 'VERIFICATION_REQUEST_RETIRED',
    message: 'Verification cannot be requested. Oxy verifies accounts from their reputation.',
  });
});

test('an empty body is answered the same, never validated', async () => {
  const res = await request(app).post('/users/verify/request').send({});

  expect(res.status).toBe(410);
  expect(res.body.error).toBe('VERIFICATION_REQUEST_RETIRED');
});

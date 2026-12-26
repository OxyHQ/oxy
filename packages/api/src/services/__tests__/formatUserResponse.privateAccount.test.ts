/**
 * `formatUserResponse` public `isPrivateAccount` DTO flag.
 *
 * The account's lock is public (people see it on the profile), so the DTO carries it as a top-level
 * derived boolean, like `fediverseSharing`. Unlike that flag it has NO default: a source that did not
 * carry the setting emits nothing, because a consumer deciding whether to index a profile
 * (gemies.ai's `/@<handle>`) must never read "not known" as "public". The rest of
 * `privacySettings` stays private.
 */

jest.mock('../../utils/userCache', () => ({
  __esModule: true,
  default: { invalidate: jest.fn() },
}));

jest.mock('../securityActivityService', () => ({
  __esModule: true,
  default: { logEmailChange: jest.fn(), logProfileUpdate: jest.fn() },
}));

import { userService } from '../user.service';

describe('formatUserResponse isPrivateAccount', () => {
  const base = { _id: '507f1f77bcf86cd799439011', username: 'nate', name: { first: 'N' } };

  it('is absent when the source did not carry the setting', () => {
    const dto = userService.formatUserResponse(base as never);
    expect(dto).not.toHaveProperty('isPrivateAccount');
  });

  it('reads the nested setting of a public view', () => {
    const open = userService.formatUserResponse({
      ...base,
      privacySettings: { isPrivateAccount: false },
    } as never);
    const locked = userService.formatUserResponse({
      ...base,
      privacySettings: { isPrivateAccount: true },
    } as never);
    expect(open.isPrivateAccount).toBe(false);
    expect(locked.isPrivateAccount).toBe(true);
  });

  it('reads the flat column of a raw row', () => {
    const dto = userService.formatUserResponse({
      ...base,
      privacyIsPrivateAccount: true,
    } as never);
    expect(dto.isPrivateAccount).toBe(true);
  });

  it('does not leak the rest of privacySettings', () => {
    const dto = userService.formatUserResponse({
      ...base,
      privacySettings: { isPrivateAccount: true, hideLastSeen: true, dataSharing: false },
    } as never);
    expect(dto.privacySettings).toBeUndefined();
    expect(dto).not.toHaveProperty('hideLastSeen');
  });
});

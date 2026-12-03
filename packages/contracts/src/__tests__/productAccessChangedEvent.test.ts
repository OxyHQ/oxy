import * as client from '../client';
import * as root from '../index';

describe('PRODUCT_ACCESS_CHANGED_EVENT', () => {
  it('is the same signal name from the root and the Zod-free client entry', () => {
    expect(root.PRODUCT_ACCESS_CHANGED_EVENT).toBe('product_access_changed');
    expect(client.PRODUCT_ACCESS_CHANGED_EVENT).toBe(root.PRODUCT_ACCESS_CHANGED_EVENT);
  });
});

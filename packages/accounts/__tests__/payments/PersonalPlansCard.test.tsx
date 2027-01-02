import type React from 'react';
import { render, fireEvent, screen, waitFor, act } from '@testing-library/react';
let mockActionCounter = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `action_${++mockActionCounter}` }));
const mockCancel = jest.fn();
const mockCheckout = jest.fn();
const mockPortal = jest.fn();
const mockClearCheckoutKey = jest.fn();
let mockAuthenticatedCall = (run: () => unknown) => run();
const mockOpenURL = jest.fn();
let mockPurchase = 'unavailable';
const mockCheckoutKey = jest.fn(async () => 'stable-checkout-key');
jest.mock('@/lib/personal-plan-checkout', () => ({
  getPersonalPlanCheckoutKey: (...args: unknown[]) => mockCheckoutKey(...args),
  clearPersonalPlanCheckoutKey: (...args: unknown[]) => mockClearCheckoutKey(...args),
}));
let mockUser = { id: 'first' };
const mockRefetch = jest.fn();
let mockPlans: unknown[] = [];
let mockLocale = 'en-US';
const mockPaidPlan = {
  offerId: 'one',
  offerVersion: 1,
  displayName: 'Oxy One',
  benefits: [],
  price: {
    currency: 'USD',
    amountMinorUnits: 28790,
    interval: 'year',
    trial: 'none',
    taxTreatment: 'inclusive',
    merchantTotal: 'final',
  },
};
const mockSource = {
  sourceId: 'source-one',
  status: 'active',
  period: { end: '2026-11-05T00:00:00.000Z' },
  cancelAtPeriodEnd: false,
  canCancel: true,
  canManage: false,
  offers: [],
};
jest.mock('react-native', () => ({
  Linking: { openURL: (...args: unknown[]) => mockOpenURL(...args) },
  View: ({ children, style }: { children: React.ReactNode; style?: unknown }) => (
    <div style={style}>{children}</div>
  ),
  Pressable: ({
    children,
    onPress,
    disabled,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  Text: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  ScrollView: ({
    children,
    style,
    nestedScrollEnabled,
  }: {
    children: React.ReactNode;
    style?: unknown;
    nestedScrollEnabled?: boolean;
  }) => (
    <div style={style} data-nested-scroll={nestedScrollEnabled}>
      {children}
    </div>
  ),
}));
jest.mock('@/components/section', () => ({
  Section: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
}));
jest.mock('@/components/themed-text', () => ({
  ThemedText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
jest.mock('@/lib/i18n', () => ({
  useTranslation: () => ({
    locale: mockLocale,
    t: (key: string, vars?: { price?: string }) => {
      if (key === 'payments.one.monthlyPrice')
        return `${vars?.price}/${mockLocale === 'es-ES' ? 'mes' : 'month'}`;
      if (key === 'payments.one.annualPrice') return `${vars?.price}/year`;
      if (key === 'payments.one.selectCountry') return 'Select country';
      if (key === 'payments.one.billingCountry') return 'Billing country';
      return key;
    },
  }),
}));
jest.mock('@oxy.so/core', () => ({
  authenticatedApiCall: (_svc: unknown, _sid: unknown, run: () => unknown) =>
    mockAuthenticatedCall(run),
}));
jest.mock('@oxy.so/services', () => ({
  DisplayCurrencySelector: () => <div>Display currency</div>,
  useDisplayPrice: () => ({
    currency: 'USD',
    formatUsd: (cents: number) =>
      new Intl.NumberFormat(mockLocale, {
        style: 'currency',
        currency: 'USD',
      }).format(cents / 100),
  }),
  useOxy: () => ({
    user: mockUser,
    isAuthenticated: true,
    activeSessionId: mockUser.id,
    oxyServices: {
      billing: {
        cancelProductSubscriptionWithStatus: mockCancel,
        startPersonalPlanCheckout: mockCheckout,
        openProductSubscriptionPortal: mockPortal,
      },
    },
  }),
  usePersonalPlans: () => ({
    value: { state: 'unconfigured', plans: mockPlans, purchase: mockPurchase },
  }),
  usePersonalPlanSubscriptions: () => ({
    value: [mockSource],
    refresh: mockRefetch,
  }),
}));

import { PersonalPlansCard } from '@/components/payments/PersonalPlansCard';
beforeEach(() => {
  mockSource.status = 'active';
  mockSource.canManage = false;
  mockPortal.mockReset();
  mockClearCheckoutKey.mockReset();
  mockCheckoutKey.mockReset().mockResolvedValue('stable-checkout-key');
  mockAuthenticatedCall = (run) => run();
  mockSource.canCancel = true;
  mockActionCounter = 0;
  mockUser = { id: 'first' };
  mockCancel.mockReset();
  mockCheckout.mockReset();
  mockOpenURL.mockReset();
  mockPurchase = 'unavailable';
  mockRefetch.mockReset();
  mockPlans = [];
  mockLocale = 'en-US';
});
it('requires confirmation, fences cancellation to the account, and explains pending reconciliation', async () => {
  mockCancel.mockResolvedValue({ sourceId: 'source-one', reconciliationPending: true });
  render(<PersonalPlansCard />);
  expect(screen.getByText('payments.one.unconfigured')).toBeTruthy();
  fireEvent.click(screen.getByText('payments.one.cancel'));
  expect(mockCancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('payments.one.confirmCancel'));
  await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('source-one', 'first', 'action_1'));
  expect(await screen.findByText('payments.one.pending')).toBeTruthy();
});
it('clears a pending confirmation when the account changes', () => {
  const { rerender } = render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.cancel'));
  expect(screen.getByText('payments.one.confirmCancel')).toBeTruthy();
  mockUser = { id: 'second' };
  rerender(<PersonalPlansCard />);
  expect(screen.queryByText('payments.one.confirmCancel')).toBeNull();
  expect(mockCancel).not.toHaveBeenCalled();
});

it('says annual billing for an annual plan, never monthly', () => {
  mockPlans = [
    {
      offerId: 'synthetic-annual',
      offerVersion: 1,
      displayName: 'Oxy One Pro',
      benefits: [],
      price: {
        currency: 'USD',
        amountMinorUnits: 28790,
        interval: 'year',
        trial: 'none',
        taxTreatment: 'inclusive',
        merchantTotal: 'final',
      },
    },
  ];
  render(<PersonalPlansCard />);
  expect(screen.getByText('payments.one.noTrialAnnual')).toBeTruthy();
  expect(screen.queryByText('payments.one.noTrial')).toBeNull();
});

it('shows the catalogue monthly price without offering checkout or trial', () => {
  mockPlans = [
    {
      offerId: 'synthetic-only',
      offerVersion: 1,
      displayName: 'Oxy One Personal',
      benefits: [],
      price: {
        currency: 'USD',
        amountMinorUnits: 2999,
        interval: 'month',
        trial: 'none',
        taxTreatment: 'inclusive',
        merchantTotal: 'final',
      },
    },
  ];
  render(<PersonalPlansCard />);
  expect(screen.getByText('$29.99/month')).toBeTruthy();
  expect(screen.getByText('payments.one.noTrial')).toBeTruthy();
  expect(screen.getByText('payments.one.finalTaxInclusive')).toBeTruthy();
  expect(screen.getByText('payments.one.unconfigured')).toBeTruthy();
  expect(screen.queryByText(/buy|checkout|subscribe/i)).toBeNull();
});
it('formats locale-aware prices and follows SDK amounts rather than a UI constant', () => {
  mockLocale = 'es-ES';
  mockPlans = [
    {
      offerId: 'synthetic-only',
      offerVersion: 2,
      displayName: 'Synthetic fixture',
      benefits: [],
      price: {
        currency: 'USD',
        amountMinorUnits: 1234,
        interval: 'month',
        trial: 'none',
        taxTreatment: 'inclusive',
        merchantTotal: 'final',
      },
    },
  ];
  render(<PersonalPlansCard />);
  expect(screen.getByText(/12,34.*US.*\/mes/)).toBeTruthy();
  expect(screen.queryByText(/29[.,]99/)).toBeNull();
});

it('retries same action and assigns new identity to later cancellation', async () => {
  mockCancel
    .mockRejectedValueOnce(new Error('unknown'))
    .mockResolvedValue({ sourceId: 'source-one', cancelAtPeriodEnd: true });
  render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.cancel'));
  fireEvent.click(screen.getByText('payments.one.confirmCancel'));
  await screen.findByText('payments.one.failed');
  fireEvent.click(screen.getByText('payments.one.confirmCancel'));
  await screen.findByText('payments.one.scheduled');
  expect(mockCancel.mock.calls.map((v) => v[2])).toEqual(['action_1', 'action_1']);
  fireEvent.click(screen.getByText('payments.one.cancel'));
  fireEvent.click(screen.getByText('payments.one.confirmCancel'));
  await waitFor(() => expect(mockCancel).toHaveBeenCalledTimes(3));
  expect(mockCancel.mock.calls[2][2]).toBe('action_2');
});

it.each(['past_due', 'unpaid'])(
  'shows owned %s cancellation from the trusted SDK read model',
  async (status) => {
    mockSource.status = status;
    mockCancel.mockResolvedValue({ sourceId: 'source-one', cancelAtPeriodEnd: true });
    render(<PersonalPlansCard />);
    fireEvent.click(screen.getByText('payments.one.cancel'));
    fireEvent.click(screen.getByText('payments.one.confirmCancel'));
    await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('source-one', 'first', 'action_1'));
  },
);
it('hides cancellation when the SDK ownership read model refuses it', () => {
  mockSource.status = 'past_due';
  mockSource.canCancel = false;
  render(<PersonalPlansCard />);
  expect(screen.queryByText('payments.one.cancel')).toBeNull();
});

it('keeps a confirmed cancellation when the list refresh fails, and does not mint a new action', async () => {
  mockCancel.mockResolvedValue({ sourceId: 'source-one', reconciliationPending: true });
  mockRefetch.mockRejectedValue(new Error('timeout'));
  render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.cancel'));
  fireEvent.click(screen.getByText('payments.one.confirmCancel'));
  expect(await screen.findByText('payments.one.pending')).toBeTruthy();
  expect(await screen.findByText('payments.one.refreshFailed')).toBeTruthy();
  expect(screen.queryByText('payments.one.failed')).toBeNull();
  expect(screen.queryByText('payments.one.confirmCancel')).toBeNull();
  expect(mockCancel).toHaveBeenCalledTimes(1);
});

it('opens the actual configured checkout with display-only preference and an account fence', async () => {
  mockPurchase = 'available';
  mockPlans = [
    { offerId: 'free', offerVersion: 1, displayName: 'Oxy One Free', benefits: [] },
    mockPaidPlan,
  ];
  mockCheckout.mockResolvedValue({
    state: 'pending',
    intentId: 'ci1',
    checkoutUrl: 'https://checkout.peable.to/c/cs1#cs=secret',
  });
  render(<PersonalPlansCard />);
  expect(screen.getByText('$287.90/year')).toBeTruthy();
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() =>
    expect(mockOpenURL).toHaveBeenCalledWith(
      'https://checkout.peable.to/c/cs1?displayCurrency=USD#cs=secret',
    ),
  );
  expect(mockCheckout).toHaveBeenCalledWith({
    expectedSubjectAccountId: 'first',
    offerId: 'one',
    offerVersion: 1,
    idempotencyKey: 'stable-checkout-key',
    country: 'US',
  });
});

it('sends GB (server blocks it, client still sends it)', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  mockCheckout.mockResolvedValue({
    state: 'pending',
    intentId: 'ci1',
    checkoutUrl: 'https://checkout.peable.to/c/cs1',
  });
  render(<PersonalPlansCard />);
  // Default is US from en-US locale.
  expect(screen.getByText('United States')).toBeTruthy();
  // Open the picker and click GB.
  const pickerRow = screen.getByText('United States');
  fireEvent.click(pickerRow);
  await waitFor(() => expect(screen.getByText('United Kingdom')).toBeTruthy());
  fireEvent.click(screen.getByText('United Kingdom'));
  // Picker should now show GB as selected.
  await waitFor(() => expect(screen.getByText('United Kingdom')).toBeTruthy());
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() =>
    expect(mockCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        country: 'GB',
      }),
    ),
  );
});

it('sends JE', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  mockCheckout.mockResolvedValue({
    state: 'pending',
    intentId: 'ci1',
    checkoutUrl: 'https://checkout.peable.to/c/cs1',
  });
  render(<PersonalPlansCard />);
  const pickerRow = screen.getByText('United States');
  fireEvent.click(pickerRow);
  await waitFor(() => expect(screen.getByText('Jersey')).toBeTruthy());
  fireEvent.click(screen.getByText('Jersey'));
  await waitFor(() => expect(screen.getByText('Jersey')).toBeTruthy());
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() =>
    expect(mockCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        country: 'JE',
      }),
    ),
  );
});

it('sends GG', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  mockCheckout.mockResolvedValue({
    state: 'pending',
    intentId: 'ci1',
    checkoutUrl: 'https://checkout.peable.to/c/cs1',
  });
  render(<PersonalPlansCard />);
  const pickerRow = screen.getByText('United States');
  fireEvent.click(pickerRow);
  await waitFor(() => expect(screen.getByText('Guernsey')).toBeTruthy());
  fireEvent.click(screen.getByText('Guernsey'));
  await waitFor(() => expect(screen.getByText('Guernsey')).toBeTruthy());
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() =>
    expect(mockCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        country: 'GG',
      }),
    ),
  );
});

it('sends IM', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  mockCheckout.mockResolvedValue({
    state: 'pending',
    intentId: 'ci1',
    checkoutUrl: 'https://checkout.peable.to/c/cs1',
  });
  render(<PersonalPlansCard />);
  const pickerRow = screen.getByText('United States');
  fireEvent.click(pickerRow);
  await waitFor(() => expect(screen.getByText('Isle of Man')).toBeTruthy());
  fireEvent.click(screen.getByText('Isle of Man'));
  await waitFor(() => expect(screen.getByText('Isle of Man')).toBeTruthy());
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() =>
    expect(mockCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        country: 'IM',
      }),
    ),
  );
});

it('disables the buy button when locale has no valid country default, enables after selecting', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  mockCheckout.mockResolvedValue({
    state: 'pending',
    intentId: 'ci1',
    checkoutUrl: 'https://checkout.peable.to/c/cs1',
  });
  // Locale 'en' has no region segment → deriveDefaultCountry returns null → button disabled.
  mockLocale = 'en';
  render(<PersonalPlansCard />);
  const btn = screen.getByRole('button', { name: /checkout/i });
  expect(btn.disabled).toBe(true);
  // Select a country via the picker.
  const selectBtn = screen.getByText('Select country');
  fireEvent.click(selectBtn);
  await waitFor(() => expect(screen.getByText('United States')).toBeTruthy());
  fireEvent.click(screen.getByText('United States'));
  // Button should now be enabled.
  await waitFor(() => {
    const updatedBtn = screen.getByRole('button', { name: /checkout/i });
    expect(updatedBtn.disabled).toBe(false);
  });
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() =>
    expect(mockCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        country: 'US',
      }),
    ),
  );
});

it('offers no checkout for a published plan marked not purchasable', () => {
  mockPurchase = 'available';
  mockPlans = [{ ...mockPaidPlan, purchasable: false }];
  render(<PersonalPlansCard />);
  expect(screen.getByText('$287.90/year')).toBeTruthy();
  expect(screen.queryByText('payments.one.checkout')).toBeNull();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it('fences a purchase after key lookup, auth refresh, and response across account switches', async () => {
  for (const stage of ['key', 'auth', 'response']) {
    mockPurchase = 'available';
    mockPlans = [mockPaidPlan];
    mockUser = { id: 'first' };
    const pending = deferred<unknown>();
    mockCheckout
      .mockReset()
      .mockResolvedValue({ state: 'pending', checkoutUrl: 'https://checkout.peable.to/c/old' });
    mockOpenURL.mockClear();
    mockCheckoutKey.mockReset().mockResolvedValue('stable-checkout-key');
    mockAuthenticatedCall = (run) => run();
    if (stage === 'key') mockCheckoutKey.mockReturnValueOnce(pending.promise);
    if (stage === 'auth')
      mockAuthenticatedCall = async (run) => {
        await pending.promise;
        return run();
      };
    if (stage === 'response') mockCheckout.mockReturnValueOnce(pending.promise);
    const view = render(<PersonalPlansCard />);
    fireEvent.click(screen.getByText('payments.one.checkout'));
    await act(async () => {
      await Promise.resolve();
    });
    mockUser = { id: 'second' };
    view.rerender(<PersonalPlansCard />);
    await act(async () =>
      pending.resolve(
        stage === 'key'
          ? 'stable-checkout-key'
          : { state: 'pending', checkoutUrl: 'https://checkout.peable.to/c/old' },
      ),
    );
    expect(mockCheckout).toHaveBeenCalledTimes(stage === 'response' ? 1 : 0);
    expect(mockOpenURL).not.toHaveBeenCalled();
    expect(mockClearCheckoutKey).not.toHaveBeenCalled();
    view.unmount();
  }
});
it('opens the named source portal for the signed-in account only', async () => {
  mockSource.canManage = true;
  mockPortal.mockResolvedValue({ url: 'https://checkout.peable.to/portal/token' });
  render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.manage'));
  await waitFor(() =>
    expect(mockOpenURL).toHaveBeenCalledWith('https://checkout.peable.to/portal/token'),
  );
  expect(mockPortal).toHaveBeenCalledWith({
    expectedSubjectAccountId: 'first',
    sourceId: 'source-one',
  });
});
it('never opens a portal answered after the account switched', async () => {
  for (const stage of ['auth', 'response']) {
    mockSource.canManage = true;
    mockUser = { id: 'first' };
    const pending = deferred<unknown>();
    mockPortal.mockReset().mockResolvedValue({ url: 'https://checkout.peable.to/portal/old' });
    mockOpenURL.mockClear();
    mockAuthenticatedCall = (run) => run();
    if (stage === 'auth')
      mockAuthenticatedCall = async (run) => {
        await pending.promise;
        return run();
      };
    if (stage === 'response') mockPortal.mockReturnValueOnce(pending.promise);
    const view = render(<PersonalPlansCard />);
    fireEvent.click(screen.getByText('payments.one.manage'));
    await act(async () => {
      await Promise.resolve();
    });
    mockUser = { id: 'second' };
    view.rerender(<PersonalPlansCard />);
    await act(async () => pending.resolve({ url: 'https://checkout.peable.to/portal/old' }));
    expect(mockPortal).toHaveBeenCalledTimes(stage === 'response' ? 1 : 0);
    expect(mockOpenURL).not.toHaveBeenCalled();
    view.unmount();
  }
});
it('hides the portal for a source it cannot manage and reports a portal failure', async () => {
  render(<PersonalPlansCard />);
  expect(screen.queryByText('payments.one.manage')).toBeNull();
  mockSource.canManage = true;
  mockPortal.mockRejectedValue(new Error('PORTAL_UNAVAILABLE'));
  render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.manage'));
  expect(await screen.findByText('payments.one.manageFailed')).toBeTruthy();
  expect(mockOpenURL).not.toHaveBeenCalled();
});
it('preserves purchase recovery state when a response arrives after unmount', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  const pending = deferred<{ state: string }>();
  mockCheckout.mockReturnValue(pending.promise);
  const view = render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.checkout'));
  await waitFor(() => expect(mockCheckout).toHaveBeenCalledTimes(1));
  view.unmount();
  await act(async () => pending.resolve({ state: 'fulfilled' }));
  expect(mockClearCheckoutKey).not.toHaveBeenCalled();
  expect(mockRefetch).not.toHaveBeenCalled();
  expect(mockOpenURL).not.toHaveBeenCalled();
});
it('keeps the purchase retry key when the checkout cannot be confirmed', async () => {
  mockPurchase = 'available';
  mockPlans = [mockPaidPlan];
  mockCheckout.mockRejectedValue(new Error('CHECKOUT_NOT_CONFIGURED'));
  render(<PersonalPlansCard />);
  fireEvent.click(screen.getByText('payments.one.checkout'));
  expect(await screen.findByText('payments.one.checkoutFailed')).toBeTruthy();
  expect(mockClearCheckoutKey).not.toHaveBeenCalled();
  expect(mockOpenURL).not.toHaveBeenCalled();
});

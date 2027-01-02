/**
 * A price shown in euros needs the ECB's USD/EUR quote, which the rates reader only fetches when
 * asked for it (`includeEur`). Without it `eurReference` stays null and every euro price read
 * "unavailable" (QA on gemies.ai/subscribe, 2027-01-02).
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { DataProvider, Store } from '@oxy.so/bloom-data';
import { useDisplayPrice } from '../../src/ui/hooks/useDisplayPrice';

const mockRead = jest.fn();
const mockRequest = jest.fn();
jest.mock(
  '@peable.to/sdk/display',
  () => ({
    readDisplayRates: (options: unknown) => mockRead(options),
    // The real conversion refuses EUR without the quote; that rule is what these tests rely on.
    convertDisplayAmount: (input: {
      displayCurrency: string;
      rates?: { eurReference?: unknown } | null;
    }) =>
      !input.rates || (input.displayCurrency === 'EUR' && !input.rates.eurReference)
        ? null
        : `${input.displayCurrency} converted`,
  }),
  { virtual: true },
);

let mockCurrency = 'EUR';
jest.mock('../../src/ui/context/oxyRuntimeContext', () => ({
  __esModule: true,
  useOxy: () => ({ oxyServices: { request: (...args: unknown[]) => mockRequest(...args) } }),
}));
jest.mock('../../src/ui/hooks/useDisplayCurrency', () => ({
  useDisplayCurrency: () => ({ currency: mockCurrency }),
}));
jest.mock('../../src/ui/hooks/useI18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: { currency?: string }) => `${key}:${params?.currency ?? ''}`,
  }),
}));

const wrap = () => {
  const store = new Store();
  return ({ children }: { children: ReactNode }) => (
    <DataProvider store={store}>{children}</DataProvider>
  );
};

const REFERENCE = { usdPerEur: '1.05', source: 'ecb', observedAt: 'x', expiresAt: 'y' };

const rates = () => ({
  usdPerFair: '0.5',
  eurPerFair: null,
  eurReference: null,
  source: 's',
  observedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 120_000).toISOString(),
});

beforeEach(() => {
  mockRead.mockReset();
  mockRead.mockImplementation(async () => rates());
  mockRequest.mockReset();
  mockRequest.mockResolvedValue(REFERENCE);
});

it('reads the ECB reference from Oxy, not from the browser, when prices are shown in euros', async () => {
  mockCurrency = 'EUR';
  const { result } = renderHook(() => useDisplayPrice(), { wrapper: wrap() });
  await waitFor(() =>
    expect(result.current.formatUsd(1500)).toBe('preferences.displayCurrency.approximate:'),
  );
  expect(mockRequest).toHaveBeenCalledWith(
    'GET',
    '/billing/usd-eur-reference',
    undefined,
    expect.objectContaining({ cache: false }),
  );
  // The SDK is asked for the FairCoin price alone: it never calls the ECB itself.
  expect(mockRead).toHaveBeenCalledWith(expect.not.objectContaining({ includeEur: true }));
});

it('does not ask for the reference for any other currency', async () => {
  mockCurrency = 'FAIR';
  renderHook(() => useDisplayPrice(), { wrapper: wrap() });
  await act(async () => undefined);
  await waitFor(() => expect(mockRead).toHaveBeenCalled());
  expect(mockRequest).not.toHaveBeenCalled();
});

it('leaves the euro price unavailable, never guessed, when Oxy cannot serve the reference', async () => {
  mockCurrency = 'EUR';
  mockRequest.mockRejectedValue(new Error('503'));
  const { result } = renderHook(() => useDisplayPrice(), { wrapper: wrap() });
  await waitFor(() => expect(mockRead).toHaveBeenCalled());
  await act(async () => undefined);
  expect(result.current.formatUsd(1500)).toBe('preferences.displayCurrency.unavailable:EUR');
});

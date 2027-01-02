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
  useOxy: () => ({ oxyServices: {} }),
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

const rates = (eur: boolean) => ({
  usdPerFair: '0.5',
  eurPerFair: null,
  eurReference: eur ? { usdPerEur: '1.05' } : null,
  source: 's',
  observedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 120_000).toISOString(),
});

beforeEach(() => {
  mockRead.mockReset();
  mockRead.mockImplementation(async (options: { includeEur?: boolean }) =>
    rates(options.includeEur === true),
  );
});

it('asks for the ECB quote when prices are shown in euros, and converts them', async () => {
  mockCurrency = 'EUR';
  const { result } = renderHook(() => useDisplayPrice(), { wrapper: wrap() });
  await waitFor(() =>
    expect(result.current.formatUsd(1500)).toBe('preferences.displayCurrency.approximate:'),
  );
  expect(mockRead).toHaveBeenCalledWith(expect.objectContaining({ includeEur: true }));
});

it('does not wait on the ECB for any other currency', async () => {
  mockCurrency = 'FAIR';
  renderHook(() => useDisplayPrice(), { wrapper: wrap() });
  await act(async () => undefined);
  await waitFor(() => expect(mockRead).toHaveBeenCalled());
  expect(mockRead).toHaveBeenCalledWith(expect.objectContaining({ includeEur: false }));
});

it('reads the ECB quote again at once when the first read came back without it', async () => {
  mockCurrency = 'EUR';
  mockRead.mockReset();
  mockRead.mockResolvedValueOnce(rates(false)).mockResolvedValue(rates(true));
  const { result } = renderHook(() => useDisplayPrice(), { wrapper: wrap() });
  await waitFor(() =>
    expect(result.current.formatUsd(1500)).toBe('preferences.displayCurrency.approximate:'),
  );
  expect(mockRead).toHaveBeenCalledTimes(2);
});

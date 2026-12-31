/**
 * Commons "Delete account" layout (OxyHQ/oxy#1375 item 24).
 *
 * - The title sat under the status bar: the Settings stack renders no
 *   navigator header, and the screen's scroller added no top inset.
 * - With the keyboard open, "Delete my account" was hidden behind it: the
 *   scroller only kept the caret above the keyboard, not the buttons under
 *   the input.
 *
 * The screen now asks its scroller for the top inset and passes the measured
 * height of everything under the input as `bottomOffset`, the same pattern as
 * the username step.
 */
import type React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const BELOW_INPUT_HEIGHT = 140;
const mockScrollViewProps: { reserveTopInset?: boolean; bottomOffset?: number }[] = [];
const mockReplace = jest.fn();

// The shared View stub drops `onLayout`; this one reports a measured height for
// the block under the input, the way the native layout pass would.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const ReactModule = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    View: (props: {
      testID?: string;
      onLayout?: (event: {
        nativeEvent: { layout: { x: number; y: number; width: number; height: number } };
      }) => void;
    }) => {
      const { onLayout, testID } = props;
      ReactModule.useEffect(() => {
        if (testID === 'delete-account-below-input') {
          onLayout?.({
            nativeEvent: { layout: { x: 0, y: 0, width: 320, height: BELOW_INPUT_HEIGHT } },
          });
        }
      }, [onLayout, testID]);
      return actual.View(props);
    },
  };
});

jest.mock('@/components/ui', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const Box = ({ children }: { children?: React.ReactNode }) =>
    R.createElement('div', null, children);
  return {
    ImportantBanner: Box,
    Section: Box,
    StackHeader: ({ title }: { title: string }) => R.createElement('h1', null, title),
    KeyboardAwareScrollViewWrapper: ({
      children,
      reserveTopInset,
      bottomOffset,
    }: {
      children?: React.ReactNode;
      reserveTopInset?: boolean;
      bottomOffset?: number;
    }) => {
      mockScrollViewProps.push({ reserveTopInset, bottomOffset });
      return R.createElement('div', null, children);
    },
  };
});

jest.mock('@/constants/icons', () => ({ Icons: { closeCircle: () => null } }));
jest.mock('@/hooks/useColors', () => ({
  useColors: () => ({
    background: '#fff',
    card: '#fff',
    border: '#ccc',
    error: '#f00',
    text: '#000',
    textSecondary: '#666',
  }),
}));
jest.mock('@/lib/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn(), replace: mockReplace }) }));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock('@oxy.so/bloom/surfaces', () => ({ alert: jest.fn() }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: { error: jest.fn() } }));
jest.mock('@oxy.so/core/crypto', () => ({
  KeyManager: { hasIdentity: jest.fn(), deleteIdentity: jest.fn() },
}));
jest.mock('@/lib/account/delete-account-flow', () => ({ runAccountDeletion: jest.fn() }));
jest.mock('@/lib/notifications/push-registration', () => ({ retireVaultPushToken: jest.fn() }));
jest.mock('@/hooks/useOnboardingStatus', () => ({
  ONBOARDING_IDENTITY_QUERY_KEY: ['identity'],
  ONBOARDING_COMPLETE_QUERY_KEY: ['complete'],
  ONBOARDING_FLOW_QUERY_KEY: ['flow'],
}));
jest.mock('@/hooks/identity/identityStore', () => ({
  persistOnboardingComplete: jest.fn(),
  persistOnboardingFlow: jest.fn(),
}));

import { __setOxyState } from '@oxy.so/services';
import { alert } from '@oxy.so/bloom/surfaces';
import { KeyManager } from '@oxy.so/core/crypto';
import { toast } from '@oxy.so/bloom/toast';
import { runAccountDeletion } from '@/lib/account/delete-account-flow';
import DeleteAccountScreen from '@/app/(tabs)/(settings)/delete-account';

describe('Delete account screen layout', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockScrollViewProps.length = 0;
    __setOxyState({ user: { id: 'u1', username: 'qatest0925' }, isLoading: false });
  });

  it('keeps the title below the status bar', () => {
    render(<DeleteAccountScreen />);
    expect(screen.getByText('data.deleteAccount.title')).toBeTruthy();
    expect(mockScrollViewProps[mockScrollViewProps.length - 1]?.reserveTopInset).toBe(true);
  });

  it('keeps "Delete my account" above the keyboard while typing the username', () => {
    render(<DeleteAccountScreen />);

    const latest = mockScrollViewProps[mockScrollViewProps.length - 1];
    expect(latest?.bottomOffset).toBeGreaterThanOrEqual(BELOW_INPUT_HEIGHT);

    // The measured block is the one holding both buttons, so the offset
    // covers the Delete button rather than only the caret.
    const block = screen.getByTestId('delete-account-below-input');
    expect(block.textContent).toContain('data.deleteAccount.deleteCta');
    expect(block.textContent).toContain('data.deleteAccount.cancel');
  });

  it('styles "Delete my account" destructive (danger), not as the accent action', () => {
    render(<DeleteAccountScreen />);
    expect(screen.getByTestId('delete-account-cta').getAttribute('data-tone')).toBe('danger');
  });

  it('asks once more, in a destructive confirmation, before anything is deleted', () => {
    render(<DeleteAccountScreen />);
    fireEvent.change(screen.getByTestId('delete-account-confirm-input'), {
      target: { value: 'qatest0925' },
    });
    fireEvent.click(screen.getByTestId('delete-account-cta'));

    expect(alert).toHaveBeenCalledTimes(1);
    const [title, , buttons] = (alert as jest.Mock).mock.calls[0];
    expect(title).toBe('data.deleteAccount.confirmDialogTitle');
    const destructive = (buttons as { style?: string; onPress?: () => void }[]).find(
      (button) => button.style === 'destructive',
    );
    expect(destructive).toBeDefined();
    // Nothing ran before the confirmation was accepted.
    expect(KeyManager.hasIdentity).not.toHaveBeenCalled();
  });

  it('does not offer the confirmation until the username matches', () => {
    render(<DeleteAccountScreen />);
    fireEvent.change(screen.getByTestId('delete-account-confirm-input'), {
      target: { value: 'someone-else' },
    });
    fireEvent.click(screen.getByTestId('delete-account-cta'));
    expect(alert).not.toHaveBeenCalled();
  });

  describe('once the deletion is confirmed', () => {
    /** Types the username, presses Delete and accepts the destructive confirmation. */
    function confirmDeletion() {
      render(<DeleteAccountScreen />);
      fireEvent.change(screen.getByTestId('delete-account-confirm-input'), {
        target: { value: 'qatest0925' },
      });
      fireEvent.click(screen.getByTestId('delete-account-cta'));
      const [, , buttons] = (alert as jest.Mock).mock.calls[0];
      (buttons as { style?: string; onPress?: () => void }[])
        .find((button) => button.style === 'destructive')
        ?.onPress?.();
    }

    beforeEach(() => {
      (KeyManager.hasIdentity as jest.Mock).mockResolvedValue(true);
    });

    it('leaves Settings for the signed-out root without an error', async () => {
      (runAccountDeletion as jest.Mock).mockResolvedValue({ localIdentityPurged: true });
      confirmDeletion();
      await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/'));
      expect(runAccountDeletion).toHaveBeenCalledWith('qatest0925', expect.any(Object));
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('says why and stays on the screen when the deletion really failed', async () => {
      (runAccountDeletion as jest.Mock).mockRejectedValue(
        new Error('Confirmation text does not match username'),
      );
      confirmDeletion();
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Confirmation text does not match username'),
      );
      expect(mockReplace).not.toHaveBeenCalled();
    });
  });
});

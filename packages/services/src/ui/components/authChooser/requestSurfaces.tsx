/**
 * The PRIMARY visual of an active "Sign in with Oxy" request — one surface per
 * route, chosen by {@link RequestPrimarySurface} from the controller's own facts.
 *
 * Each is a leading visual and nothing else: the status sentence underneath is
 * owned by `signInProgressLabel`, and the alternatives by `TroubleDisclosure`.
 * That separation is what keeps exactly one primary action on screen (issue
 * #691) — a surface here can never grow a competing button.
 *
 * Anti-phishing: the QR plate encodes `signIn.qrPayload` and renders NOTHING
 * derived from it. Application identity, origin, and scopes are resolved
 * server-side by the approver (Commons), never read out of the payload here.
 */

import type React from 'react';
import { View } from 'react-native';
import MaterialCommunityIcons from '../../icons/MaterialCommunityIcons';
import { QRCode } from '../QRCode';
import { Button } from '@oxy.so/bloom/button';
import { Loading } from '@oxy.so/bloom/loading';
import { Text } from '@oxy.so/bloom/typography';
import { useTheme } from '@oxy.so/bloom/theme';
import type { CommonsDeliveryRoute } from '@oxy.so/core';
import type { SignInProgress } from '@oxy.so/core/session';
import { authChooserStyles as styles } from './styles';
import type { Theme, Translate } from './types';
import { useI18n } from '../../hooks/useI18n';

/** High-contrast QR colors — intentionally fixed (NOT themed) for scan reliability. */
const QR_PLATE_BG = '#FFFFFF';
const QR_FOREGROUND = '#000000';
const QR_SIZE = 196;
/** The leading route glyph, sized to sit where the QR plate otherwise would. */
const ROUTE_GLYPH_SIZE = 44;

/**
 * The indeterminate leading visual: the request exists but has nothing to show
 * yet. Bloom's spinner, named "Loading…" so assistive technology hears a busy
 * progressbar where the QR will appear; the status sentence under it
 * (`signInProgressLabel`) says what is happening.
 */
export const PreparingSurface: React.FC = () => {
  const { t } = useI18n();
  return <Loading variant="spinner" size="lg" accessibilityLabel={t('common.status.loading')} />;
};

/** The leading glyph for a route whose surface is elsewhere (the phone, Commons). */
export const RouteGlyph: React.FC<{
  name: keyof typeof MaterialCommunityIcons.glyphMap;
  color: string;
}> = ({ name, color }) => (
  <MaterialCommunityIcons name={name} size={ROUTE_GLYPH_SIZE} color={color} />
);

/** The cross-device handoff: a headline over the fixed-contrast QR plate. */
export const QrPlate: React.FC<{ payload: string; theme: Theme; t: Translate }> = ({
  payload,
  theme,
  t,
}) => (
  <>
    <Text style={[styles.qrHeadline, { color: theme.colors.text }]}>
      {t('accountSwitcher.qrHeadline')}
    </Text>
    <View style={styles.qrPlate}>
      <QRCode value={payload} size={QR_SIZE} backgroundColor={QR_PLATE_BG} color={QR_FOREGROUND} />
    </View>
  </>
);

/**
 * Only the address of the server-supplied approval page, never its query or the QR payload.
 * Older requests without a usable page can still be completed directly in Commons.
 */
function deviceAddress(approvalUrl: string | null): string | null {
  if (!approvalUrl) return null;
  try {
    const url = new URL(approvalUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.host + (url.pathname === '/' ? '' : url.pathname);
  } catch {
    return null;
  }
}

export const DeviceCodeHint: React.FC<{ code: string; approvalUrl: string | null }> = ({
  code,
  approvalUrl,
}) => {
  const { t } = useI18n();
  const theme = useTheme();
  const address = deviceAddress(approvalUrl);
  return (
    <View style={styles.codeHint}>
      <Text style={[styles.mutedText, { color: theme.colors.textSecondary }]}>
        {address ? t('signin.device.typeCode', { address }) : t('signin.qr.instructions')}
      </Text>
      <Text
        selectable
        accessibilityLabel={code}
        style={[styles.userCode, { color: theme.colors.text }]}
      >
        {code}
      </Text>
    </View>
  );
};

/**
 * The acquisition surface. For someone with no Commons at all this is the
 * GENUINE primary route, not a fallback — a same-device QR they would have to
 * scan with the very screen showing it is a dead end — so it renders as the
 * surface's one primary action.
 */
export const GetCommonsPrompt: React.FC<{
  theme: Theme;
  t: Translate;
  onGetCommons: () => void;
}> = ({ theme, t, onGetCommons }) => (
  <>
    <Text style={[styles.mutedText, { color: theme.colors.textSecondary }]}>
      {t('accountSwitcher.commonsNotInstalled')}
    </Text>
    <Button
      appearance="solid"
      tone="accent"
      size="lg"
      onPress={onGetCommons}
      style={styles.primaryButton}
      testID="get-commons-button"
    >
      {t('accountSwitcher.getCommons')}
    </Button>
  </>
);

/**
 * The one primary visual for the request's current state.
 *
 * Ordered most-terminal-first, so a late-arriving route can never pull the
 * surface back from "confirming" to a QR the user has already scanned. Every
 * branch reads only the facts it is handed — there is no local timeline, and no
 * dependency on WHICH kind of request produced them (the account dialog's device
 * flow and the IdP's OAuth-bound lane both resolve the same three).
 */
export const RequestPrimarySurface: React.FC<{
  route: CommonsDeliveryRoute | null;
  progress: SignInProgress;
  qrPayload: string | null;
  theme: Theme;
  t: Translate;
}> = ({ route, progress, qrPayload, theme, t }) => {
  if (progress === 'identity-confirmed') {
    return <RouteGlyph name="check-circle" color={theme.colors.success} />;
  }
  if (progress === 'confirming-identity') {
    return <PreparingSurface />;
  }
  if (route === 'qr' && qrPayload) {
    return <QrPlate payload={qrPayload} theme={theme} t={t} />;
  }
  if (route === 'await-push') {
    return <RouteGlyph name="cellphone-message" color={theme.colors.primary} />;
  }
  if (route === 'open-commons') {
    return <RouteGlyph name="open-in-app" color={theme.colors.primary} />;
  }
  // No route resolved yet (or a route with no payload to render): the request is
  // being prepared. Honest, and the only state that is not route-specific.
  return <PreparingSurface />;
};

/**
 * The sign-in entry's embedded QR, over the split card's photo carousel: scan
 * it with Commons on a phone and this screen is signed in.
 *
 * It owns one QR-only request (`controller.startInlineQr()`): started the
 * first time the block is actually laid out on screen — never while its column
 * is hidden below `md` — renewed when it expires, and withdrawn when the block
 * goes away while it is still approvable. It never pushes to a phone or opens Commons —
 * the person did not ask for either by opening the screen. Any other sign-in
 * they choose supersedes it like any new attempt.
 *
 * Anti-phishing: the plate encodes `signIn.qrPayload` and renders nothing
 * derived from it; the approver resolves the app server-side.
 */

import type React from 'react';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { QRCode } from '../QRCode';
import { LogoIcon } from '../logo/LogoIcon';
import { Button } from '@oxy.so/bloom/button';
import { RiCheckboxCircleLine } from '@oxy.so/bloom/icons/RiCheckboxCircleLine';
import { RiRefreshLine } from '@oxy.so/bloom/icons/RiRefreshLine';
import { SpinnerIcon } from '@oxy.so/bloom/loading';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import type { AccountDialogController } from '@oxy.so/core/session';
import { useI18n } from '../../hooks/useI18n';
import { useAccountDialogSnapshot } from '../../hooks/accountDialogSnapshot';

/** High-contrast, un-themed on purpose: scan reliability. */
const QR_PLATE_BG = '#FFFFFF';
const QR_FOREGROUND = '#000000';
// Includes four quiet modules on each edge, three points per module for a version 13 QR.
const QR_SIZE = 231;
const SPINNER_SIZE = 36;
export const QR_CAPTION_FONT_SIZE = 16;
export const QR_CAPTION_SCRIM = 'rgba(0, 0, 0, 0.6)';

const renderMark = (size: number) => <LogoIcon height={size} />;

export const InlineCommonsQr: React.FC<{ controller: AccountDialogController | null }> = ({
  controller,
}) => {
  const theme = useTheme();
  const { t } = useI18n();
  const { signIn } = useAccountDialogSnapshot(controller);
  const live = signIn.inline && (signIn.phase === 'starting' || signIn.phase === 'waiting');
  const expired = signIn.inline && signIn.phase === 'error' && signIn.failure === 'expired';

  // Laid out with a size only where its column shows (`display: none` below
  // `md` lays out empty), so that is when a request is worth having.
  const [shown, setShown] = useState(false);

  // One request for as long as the block is on screen. Withdrawn on the way
  // out only while it is still ours and still approvable: an attempt the
  // person started meanwhile ("Continue with Oxy") is theirs.
  useEffect(() => {
    if (!controller || !shown) return;
    const { signIn: current } = controller.getSnapshot();
    // An approved one is installing its session, which can remount this block: a
    // new request would take the sign-in away from it.
    const running =
      current.phase === 'starting' || current.phase === 'waiting' || current.phase === 'authorized';
    if (!(current.inline && running)) {
      void controller.startInlineQr();
    }
    return () => {
      const { signIn: last } = controller.getSnapshot();
      if (last.inline && (last.phase === 'starting' || last.phase === 'waiting'))
        controller.cancelSignIn();
    };
  }, [controller, shown]);

  // A code only lives a few minutes; an expired one is replaced, not reported.
  useEffect(() => {
    if (controller && expired) void controller.startInlineQr();
  }, [controller, expired]);

  const showsCode =
    live &&
    signIn.qrPayload &&
    signIn.progress !== 'confirming-identity' &&
    signIn.progress !== 'identity-confirmed';
  // Only the server's short, typeable code for this request. Never extract it
  // from a link or substitute the request's opaque authorizeCode.
  const userCode = showsCode ? signIn.userCode : null;

  let plate: React.ReactNode;
  if (signIn.inline && signIn.progress === 'identity-confirmed') {
    plate = <RiCheckboxCircleLine size="3xl" fill={theme.colors.success} />;
  } else if (showsCode && signIn.qrPayload) {
    plate = (
      <QRCode
        value={signIn.qrPayload}
        size={QR_SIZE}
        renderMark={renderMark}
        backgroundColor={QR_PLATE_BG}
        color={QR_FOREGROUND}
      />
    );
  } else if (live || expired || (signIn.inline && signIn.phase === 'completed')) {
    plate = <SpinnerIcon size={SPINNER_SIZE} color={QR_FOREGROUND} />;
  } else {
    // Failed for a reason renewing will not fix by itself, or superseded and
    // then withdrawn: one press for a new code.
    plate = (
      <Button
        appearance="plain"
        tone="neutral"
        size="sm"
        iconOnly
        leadingIcon={RiRefreshLine}
        accessibilityLabel={t('signin.qr.renew')}
        onPress={() => void controller?.startInlineQr()}
        testID="inline-qr-renew"
      />
    );
  }

  return (
    <>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim]} />
      <View
        style={styles.block}
        testID="inline-commons-qr"
        onLayout={(event) => {
          if (event.nativeEvent.layout.width > 0) setShown(true);
        }}
      >
        <Text accessibilityRole="header" style={styles.title}>
          {t('signin.qr.title')}
        </Text>
        <View style={styles.plate}>{plate}</View>
        {userCode ? (
          <View style={styles.instructions}>
            <Text style={styles.caption}>{t('signin.qr.instructions')}</Text>
            <Text
              selectable
              accessibilityLabel={userCode}
              style={styles.code}
              testID="signin-qr-code"
            >
              {userCode}
            </Text>
          </View>
        ) : showsCode ? (
          <Text style={styles.caption} testID="signin-qr-caption">
            {t('signin.qr.caption')}
          </Text>
        ) : null}
      </View>
    </>
  );
};

const styles = StyleSheet.create({
  scrim: { backgroundColor: QR_CAPTION_SCRIM },
  block: {
    width: '100%',
    maxWidth: 320,
    alignItems: 'center',
    gap: 16,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    textAlign: 'center',
  },
  plate: {
    width: QR_SIZE,
    height: QR_SIZE,
    flexShrink: 0,
    overflow: 'hidden',
    borderRadius: 16,
    backgroundColor: QR_PLATE_BG,
    alignItems: 'center',
    justifyContent: 'center',
  },
  instructions: { gap: 8, alignItems: 'center' },
  caption: {
    color: '#FFFFFF',
    fontSize: QR_CAPTION_FONT_SIZE,
    lineHeight: 22,
    fontWeight: '500',
    textAlign: 'center',
  },
  code: {
    color: '#FFFFFF',
    fontSize: 32,
    lineHeight: 40,
    fontWeight: '700',
    letterSpacing: 1.6,
    textAlign: 'center',
  },
});

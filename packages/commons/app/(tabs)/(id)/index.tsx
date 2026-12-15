import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text } from '@oxy.so/bloom/typography';
import { Admonition } from '@oxy.so/bloom/admonition';
import { View, StyleSheet, Platform, AccessibilityInfo } from 'react-native';
import { Icons } from '@/constants/icons';
import { useRouter } from 'expo-router';
import { useCameraPermissions } from 'expo-camera';
import { useHapticFeedback, usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';
import { TermsNoticeBanner, useOxy, useCurrentUser } from '@oxy.so/services';
import { buildUserDid } from '@oxy.so/core';
import { Fab } from '@oxy.so/bloom/fab';
import { useBottomEdgeInset } from '@oxy.so/bloom/layout';
import { useTabBarFootprint } from '@oxy.so/bloom/tab-bar';
import { useColors } from '@/hooks/useColors';
import { GroupedSection } from '@oxy.so/bloom/grouped-section';
import { Screen, Section, useFabClearance, GroupedSectionItem } from '@/components/ui';
import { Ticket as OxyID } from '@/components/OxyID';
import { FrontSide } from '@/components/OxyID/front-side';
import { BackSide } from '@/components/OxyID/back-side';
import { IdQrBack } from '@/components/civic/IdQrBack';
import { AttestQrSheet } from '@/components/civic/AttestQrSheet';
import { CameraPermissionSheet } from '@/components/civic/CameraPermissionSheet';
import { ENTER_CODE_ROUTE } from '@/lib/commons-signin/approval-return';
import { useIdentity } from '@/hooks/useIdentity';
import { DeviceBackupWarning } from '@/components/identity/DeviceBackupWarning';
import { BackupOwedBanner } from '@/components/identity/BackupOwedBanner';
import { NotificationOffer } from '@/components/notifications/NotificationOffer';
import { useCivicProfileState } from '@/hooks/useCivicProfileState';
import { useAttestedEvent, type AttestedEventPayload } from '@/hooks/civic/useAttestedEvent';
import { getDisplayNameOrNull } from '@/utils/date-utils';
import { useTranslation } from '@/lib/i18n';

const CARD_WIDTH = 240;
const CARD_HEIGHT = 380;

/**
 * The Oxy ID screen — the landing/home surface of Commons.
 *
 * It is BOTH the identity overview (formerly the Home tab) and the citizen ID
 * card, merged into one coherent screen:
 *
 *   - The hero is the flippable OxyID card. The FRONT reuses the holographic
 *     identity card (name, @username, public-key ID, trust-tier badge); the BACK
 *     renders a QR of `oxyServices.getMyIdPayload()` — the DID-only payload a
 *     counterpart scans to resolve and verify the signed card server-side.
 *   - Below the card: the self-custody identity actions (deep-linking into the
 *     Settings "about your identity" detail), the real-life attestation entry,
 *     and the raw DID.
 *   - A Bloom FAB (bottom-right) checks camera access in a detached permission
 *     sheet over this screen, then opens the root full-screen scanner only after
 *     access is granted.
 *
 * No in-screen title/subtitle/status chip: the tab bar already labels this "ID"
 * and the card stands on its own. The single accent moment is the card itself;
 * everything below it is flat, hairline-separated rows.
 *
 * Offline-first: the card front (identity + key + QR) is ALWAYS rendered from
 * the LOCAL identity and never gated on the network. The live trust tier is
 * hydrated cache-first from the signed public card.
 */
export default function IdScreen() {
  const colors = useColors();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const bottomEdgeInset = useBottomEdgeInset();
  // The QR FAB floats over the scroller; the content's bottom inset clears it,
  // so the last lines can always be scrolled out from under the button.
  const fabClearance = useFabClearance(tabBarFootprint);
  const { t } = useTranslation();
  const { user, oxyServices } = useOxy();
  const [cameraPermission, requestCameraPermission, refreshCameraPermission] =
    useCameraPermissions();
  // Hydrate the user record (createdAt + fields missing from a cached signIn).
  useCurrentUser();
  const { getPublicKey, identitySyncState } = useIdentity();

  // Drives cache-first vs live data for the card and the `pending` (not yet
  // server-registered) case. The visible status chip was intentionally dropped;
  // the hook stays wired because `state` still gates the pending note below.
  const { state } = useCivicProfileState({
    subject: 'self',
    isSynced: identitySyncState.isSynced,
  });

  // `getDisplayNameOrNull` answers `null` for intentional absence; card faces take
  // `displayName?: string` (`undefined`, not `null`).
  const displayName = getDisplayNameOrNull(user) ?? undefined;

  // The public key lives in local secure storage — load it directly so the card
  // renders without waiting on any network call.
  const [publicKey, setPublicKey] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getPublicKey()
      .then((pk) => {
        if (!cancelled) setPublicKey(pk);
      })
      .catch((error) => {
        console.error('[IdScreen] Failed to load public key', error);
      });
    return () => {
      cancelled = true;
    };
  }, [getPublicKey]);

  const userId = user?.id ?? oxyServices?.session.userId ?? null;
  const did = useMemo(() => (userId ? buildUserDid(userId) : null), [userId]);

  // The Oxy ID QR payload (DID-only). Requires an authenticated session; guarded
  // so a transient "no user id" never throws through render.
  const qrPayload = useMemo(() => {
    if (!oxyServices) return null;
    try {
      return oxyServices.civic.idPayload();
    } catch {
      return null;
    }
  }, [oxyServices, userId]);

  // ---- Attestation-confirmed card feedback --------------------------------
  const attestGlow = useSharedValue(0);
  const reducedMotion = usePrefersReducedMotion();
  const haptics = useHapticFeedback();

  const [attestedVisible, setAttestedVisible] = useState(false);
  const attestedBadgeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (attestedBadgeTimeoutRef.current) clearTimeout(attestedBadgeTimeoutRef.current);
    };
  }, []);
  const triggerAttestGlow = useCallback(() => {
    haptics.success();
    setAttestedVisible(true);
    AccessibilityInfo.announceForAccessibility(t('civic.attest.confirmed'));
    if (attestedBadgeTimeoutRef.current) clearTimeout(attestedBadgeTimeoutRef.current);
    attestedBadgeTimeoutRef.current = setTimeout(() => setAttestedVisible(false), 2500);
    if (reducedMotion) return;
    attestGlow.value = withSequence(
      withTiming(1, { duration: 400 }),
      withDelay(1000, withTiming(0, { duration: 1400 })),
    );
  }, [attestGlow, haptics, reducedMotion, t]);

  const handleAttestedEvent = useCallback(
    (payload: AttestedEventPayload) => {
      // A confirmation is only ever displayed for the identity currently on
      // screen — ignore events for another account signed in on this device.
      if (!userId || payload.subjectUserId !== userId) return;
      triggerAttestGlow();
    },
    [userId, triggerAttestGlow],
  );

  useAttestedEvent(handleAttestedEvent);

  const publicKeyShort = useMemo(() => {
    if (!publicKey) return undefined;
    if (publicKey.length <= 16) return publicKey;
    return `${publicKey.substring(0, 8)}...${publicKey.substring(publicKey.length - 8)}`;
  }, [publicKey]);

  const [cameraPermissionSheetOpen, setCameraPermissionSheetOpen] = useState(false);

  const openScanner = useCallback(() => {
    router.push('/(scan)');
  }, [router]);

  const enterSignInCode = useCallback(() => {
    setCameraPermissionSheetOpen(false);
    router.push(ENTER_CODE_ROUTE);
  }, [router]);

  const handleScan = useCallback(() => {
    if (cameraPermission?.granted) {
      openScanner();
      return;
    }
    setCameraPermissionSheetOpen(true);
  }, [cameraPermission?.granted, openScanner]);

  const handleCameraPermissionGranted = useCallback(() => {
    setCameraPermissionSheetOpen(false);
    openScanner();
  }, [openScanner]);

  // Show A's fresh attestation QR as a bottom sheet (over the ID tab) instead of
  // pushing a dedicated screen — a counterparty scans it to confirm they met A.
  const [qrSheetOpen, setQrSheetOpen] = useState(false);
  const handleGetVerified = useCallback(() => setQrSheetOpen(true), []);

  const handleAboutIdentity = useCallback(() => {
    router.push('/(tabs)/(settings)/about-identity');
  }, [router]);

  const isNative = Platform.OS !== 'web';

  return (
    <View className="flex-1">
      <Screen gap={16} bottomClearance={fabClearance}>
        {/* Shown once after onboarding on devices where the identity has no
            device backup (no Block Store, OxyHQ/oxy#1388); Settings keeps it.
            FIRST on the screen: below the card it came to rest under the QR
            button and the floating tab bar, which covered its copy and its
            "Write down your recovery phrase" action (Pixel 8a, no Play
            services). */}
        <DeviceBackupWarning variant="prompt" />
        {/* A rotation's backup is still owed (R5-9). */}
        <BackupOwedBanner />
        {/* Once, for an identity never asked about notifications (it finished
            onboarding before that step existed); after the backup prompt. */}
        <NotificationOffer />
        <TermsNoticeBanner />

        <View className="items-center gap-space-16 pt-space-8">
          <OxyID
            width={CARD_WIDTH}
            height={CARD_HEIGHT}
            attestGlow={attestGlow}
            frontSide={
              <FrontSide
                displayName={displayName}
                username={user?.username}
                avatarId={user?.avatar ?? undefined}
                accountCreated={user?.createdAt}
                publicKeyShort={publicKeyShort}
              />
            }
            backSide={
              <BackSide
                publicKey={publicKey ?? undefined}
                displayName={displayName}
                accountCreated={user?.createdAt}
              />
            }
            qrSide={
              qrPayload ? (
                <IdQrBack payload={qrPayload} caption={t('civic.id.qrCaption')} />
              ) : (
                <View className="flex-1 items-center justify-center p-space-24">
                  <Text style={styles.qrPlaceholderText}>{t('civic.id.qrPending')}</Text>
                </View>
              )
            }
          />
          {attestedVisible && (
            <View style={[styles.attestedBadge, { backgroundColor: colors.card }]}>
              <Icons.verified size="sm" fill={colors.success} />
              <Text style={styles.attestedBadgeText}>{t('civic.attest.confirmed')}</Text>
            </View>
          )}
          <Text style={[styles.flipHint, { color: colors.textSecondary }]}>
            {t('civic.id.flipHint')}
          </Text>
        </View>

        {/* Self-custody identity actions (native only). */}
        {isNative && (
          <GroupedSection
            title={t('vault.home.yourIdentity')}
            footer={t('vault.home.yourIdentitySubtitle')}
          >
            <GroupedSectionItem
              icon={<Icons.device size="md" fill={colors.text} />}
              title={t('signInApproval.manual.action')}
              description={t('signInApproval.manual.subtitle')}
              onPress={enterSignInCode}
            />
            <GroupedSectionItem
              icon={<Icons.shield size="md" fill={colors.text} />}
              title={t('home.identity.selfCustody')}
              description={t('home.identity.selfCustodySubtitle')}
              onPress={handleAboutIdentity}
            />
            <GroupedSectionItem
              icon={<Icons.key size="md" fill={colors.text} />}
              title={t('home.identity.publicKey')}
              description={t('home.identity.publicKeySubtitle')}
              onPress={handleAboutIdentity}
            />
          </GroupedSection>
        )}

        {/* Real-life attestation — A shows a QR for B to confirm they met IRL */}
        <GroupedSection
          title={t('civic.attest.section.title')}
          footer={t('civic.attest.section.subtitle')}
        >
          <GroupedSectionItem
            icon={<Icons.handshake size="md" fill={colors.text} />}
            title={t('civic.attest.section.action')}
            description={t('civic.attest.section.actionSubtitle')}
            onPress={handleGetVerified}
          />
        </GroupedSection>

        {did && (
          <View>
            <Section title={t('civic.id.didLabel')}>
              <Text
                style={[styles.didValue, { color: colors.textSecondary }]}
                selectable
                numberOfLines={2}
              >
                {did}
              </Text>
            </Section>
          </View>
        )}

        {state === 'pending' && (
          <View>
            <Admonition type="warning">{t('civic.id.pendingNote')}</Admonition>
          </View>
        )}
      </Screen>

      {/* Placement belongs to the screen; preserve the previous tab-bar anchor. */}
      <View
        style={{
          position: 'absolute',
          bottom: tabBarFootprint + bottomEdgeInset,
          right: tabBarFootprint,
        }}
      >
        <Fab
          size="md"
          onPress={handleScan}
          accessibilityLabel={t('civic.id.scanAction')}
          icon={Icons.scan}
          appearance="solid"
          tone="accent"
        />
      </View>

      {qrSheetOpen && <AttestQrSheet onClose={() => setQrSheetOpen(false)} />}
      {cameraPermissionSheetOpen && (
        <CameraPermissionSheet
          requestPermission={requestCameraPermission}
          refreshPermission={refreshCameraPermission}
          onGranted={handleCameraPermissionGranted}
          onEnterCode={enterSignInCode}
          onClose={() => setCameraPermissionSheetOpen(false)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  qrPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  qrPlaceholderText: {
    fontSize: 13,
    color: '#3A3A3C',
    textAlign: 'center',
  },
  flipHint: {
    fontSize: 13,
    textAlign: 'center',
  },
  attestedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderCurve: 'continuous',
  },
  attestedBadgeText: {
    fontSize: 13,
    fontWeight: '600',
  },
  didValue: {
    fontSize: 13,
    lineHeight: 19,
  },
});

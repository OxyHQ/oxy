import { SpinnerIcon } from '@oxy.so/bloom/loading';
import React, { useCallback, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { toast } from '@oxy.so/bloom/toast';
import { surfaces } from '@oxy.so/bloom/surfaces';
import { useTheme } from '@oxy.so/bloom/theme';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { EmptyState } from '@oxy.so/bloom/empty-state';
import type { ConnectedApp } from '@oxy.so/core';
import { logger as loggerUtil } from '@oxy.so/core';
import type { BaseScreenProps } from '../types/navigation';
import { Avatar } from '@oxy.so/bloom/avatar';
import { useI18n } from '../hooks/useI18n';
import { useSurfaceHeader } from '../hooks/useSurfaceHeader';
import { useOxy } from '../context/oxyRuntimeContext';
import { useConnectedApps } from '../hooks/queries/useAccountQueries';
import { useRevokeConnectedApp } from '../hooks/mutations/useAccountMutations';
import { createTokenStyles } from '@oxy.so/bloom/theme';
import { IllustrationSlot, lazyIllustration } from '../illustrations/ThemedIllustration';

const APP_ICON_SIZE = 40;
const ConnectedAppsIllustration = lazyIllustration(
  () => import('../illustrations/connected-apps.svg.json'),
);

/**
 * Format an ISO-8601 timestamp as a human-readable relative time. Mirrors the
 * formatter used in ManageAccountScreen — kept local to avoid pulling a new
 * shared module into the package public surface for one consumer.
 */
const formatRelative = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  const diffMs = Date.now() - date.getTime();
  const absMin = Math.abs(diffMs) / 60000;
  if (absMin < 1) return 'just now';
  if (absMin < 60) return `${Math.floor(absMin)}m ago`;
  const hrs = absMin / 60;
  if (hrs < 24) return `${Math.floor(hrs)}h ago`;
  const days = hrs / 24;
  if (days < 7) return `${Math.floor(days)}d ago`;
  return date.toLocaleDateString();
};

/**
 * ConnectedAppsScreen — list and revoke connected OAuth applications.
 *
 * Fetches via `useConnectedApps` (drives `GET /auth/grants`) and exposes a
 * "Revoke" action that hits `DELETE /auth/grants/:applicationId`. Each revoke
 * reads the connected apps again so the list refreshes immediately.
 */
const ConnectedAppsScreen: React.FC<BaseScreenProps> = ({ onClose, goBack }) => {
  const themed = useThemedStyles();
  const bloomTheme = useTheme();
  const { t } = useI18n();

  useSurfaceHeader({ title: t('connectedApps.title') || 'Connected apps' });
  const { isAuthenticated } = useOxy();
  const connected = useConnectedApps({ enabled: isAuthenticated });
  const { isLoading, refresh } = connected;
  const apps = connected.value?.apps;
  const isRefreshing = connected.isFetching && !isLoading;
  const revokeMutation = useRevokeConnectedApp();
  const [revokingAppId, setRevokingAppId] = useState<string | null>(null);

  const confirmRevoke = useCallback(
    async (app: ConnectedApp) => {
      const confirmed = await surfaces.confirm({
        title: t('connectedApps.confirm.title') || 'Revoke access',
        description:
          t('connectedApps.confirm.message', { name: app.name }) ||
          `Revoke ${app.name}'s access to your Oxy account?`,
        confirmLabel: t('common.revoke') || 'Revoke',
        cancelLabel: t('common.cancel') || 'Cancel',
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
      setRevokingAppId(app.applicationId);
      try {
        await revokeMutation.run(app.applicationId);
        toast.success(
          t('connectedApps.toasts.revoked', { name: app.name }) || `Revoked access for ${app.name}`,
        );
      } catch (error) {
        loggerUtil.warn('Revoke connected app failed', { component: 'ConnectedAppsScreen' }, error);
        toast.error(t('connectedApps.toasts.revokeFailed') || 'Failed to revoke access');
      } finally {
        setRevokingAppId(null);
      }
    },
    [revokeMutation, t],
  );

  const renderEmpty = useCallback(
    () => (
      <View style={styles.centered}>
        <EmptyState
          illustration={<IllustrationSlot art={ConnectedAppsIllustration} size={120} />}
          description={
            t('connectedApps.empty.subtitle') ||
            'Apps you authorize to sign in with your Oxy account will appear here'
          }
        />
      </View>
    ),
    [t],
  );

  const renderItem = useCallback(
    ({ item }: { item: ConnectedApp }) => {
      const isRevoking = revokingAppId === item.applicationId;
      return (
        <GroupedSection>
          <GroupedSectionItem
            icon={<Avatar name={item.name} size={APP_ICON_SIZE} />}
            title={item.name}
            description={t('connectedApps.item.granted', {
              relative: formatRelative(item.firstGrantedAt),
            })}
            onPress={isRevoking ? undefined : () => confirmRevoke(item)}
            disabled={isRevoking}
            destructive
            showChevron={false}
            rightElement={
              isRevoking ? <SpinnerIcon color={bloomTheme.colors.error} size={16} /> : undefined
            }
          />
        </GroupedSection>
      );
    },
    [bloomTheme.colors.error, confirmRevoke, revokingAppId, t],
  );

  return (
    <View style={themed.surface}>
      {
        <FlatList
          data={apps ?? []}
          keyExtractor={(item) => item.applicationId}
          renderItem={renderItem}
          contentContainerStyle={[styles.content, styles.listContent]}
          ListEmptyComponent={isLoading ? undefined : renderEmpty}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => {
                void refresh();
              }}
              tintColor={bloomTheme.colors.primary}
            />
          }
        />
      }
    </View>
  );
};

// Layout-only style: `flexGrow` lets the FlatList content fill the viewport so
// the empty state centers vertically. Not expressible as a Bloom token class —
// all colors, spacing, radius, and typography live on token classes + Bloom
// components.
const styles = StyleSheet.create({
  listContent: {
    flexGrow: 1,
  },

  centered: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
  },
  content: { paddingHorizontal: 20, paddingVertical: 16 },
});

export default React.memo(ConnectedAppsScreen);

const useThemedStyles = createTokenStyles((t) => ({
  surface: { flexGrow: 1, flexShrink: 1, flexBasis: '0%', backgroundColor: t.background },
}));

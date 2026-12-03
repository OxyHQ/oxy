import React from 'react';
import { Stack } from 'expo-router';
import { ErrorFallback } from '@/components/error-fallback';

/**
 * Aid tab stack: the person's aid decisions (`index`) and one decision
 * (`[decisionId]`). It sits beside Reputation in the tab bar and shares nothing
 * with it: reputation never counts in aid (oxy ADR 0071).
 */
export default function AidTabLayout() {
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="[decisionId]" />
    </Stack>
  );
}

export function ErrorBoundary(props: { error: Error; retry: () => void }) {
  return <ErrorFallback {...props} />;
}

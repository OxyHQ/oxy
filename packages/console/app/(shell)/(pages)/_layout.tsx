import { AppShellPanel } from '@oxy.so/bloom/app-shell';
import { TermsNoticeBanner } from '@oxy.so/services/ui';
import { Slot } from 'expo-router';

/** Every page is one reading panel; the shell above owns the frame, sidebar and bars. */
export default function PagesLayout() {
  return (
    <AppShellPanel>
      <TermsNoticeBanner style={{ margin: 8 }} />
      <Slot />
    </AppShellPanel>
  );
}

import { createRoot } from 'react-dom/client';
import { OxyProvider } from '@oxy.so/services';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { ConnectionStatusToasts } from '@oxy.so/bloom/connection-status';

import './index.css';
import App from './App.tsx';

// The one configurable endpoint: point a local build at a local API.
const oxyBaseUrl = import.meta.env.VITE_OXY_API_URL || 'https://api.oxy.so';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element "#root" not found');
}

// Intentionally NO <StrictMode>: on web, react-native-web's Modal (used by
// Bloom's BottomSheet / bottom-placement Dialog — the account/sign-in sheet on
// narrow viewports) mounts its portal host during render and removes it in an
// effect cleanup; StrictMode's dev double-invoke never re-attaches it, so bottom
// sheets never paint. Console, accounts, and the auth IdP all render without
// StrictMode for the same reason.
createRoot(rootElement).render(
  <BloomThemeProvider mode="system" colorPreset="oxy">
    <ConnectionStatusToasts />
    <OxyProvider baseURL={oxyBaseUrl}>
      <App />
    </OxyProvider>
  </BloomThemeProvider>,
);

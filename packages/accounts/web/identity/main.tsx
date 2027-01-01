/**
 * Accounts hosts Auth's existing identity screens under its own registered
 * client. The management app, analytics and the assistant must stay out of
 * this graph. Core still supplies the IdP origin for this relying party.
 */
import './strict-csp';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { BloomProvider } from '@oxy.so/bloom/provider';
import { ConnectionStatusToasts } from '@oxy.so/bloom/connection-status';
import { IdentitySession } from './IdentitySession';
import { getBloomThemeCSS } from '@/lib/bloom-css';
import { DocumentLanguage } from '@/lib/i18n/document-language';
import { AuthLayout } from '@/src/pages/layout';
import { LoginPage } from '@/src/pages/login';
import { AuthorizePage } from '@/src/pages/authorize';
import { McpLinkPage } from '@/src/pages/mcp-link';
import { DevicePage } from '@/src/pages/device';
import { EmailSignInPage } from '@/src/pages/email-signin';
import '@/app/globals.css';

const node = document.getElementById('root');
if (!node) throw new Error('Missing Accounts identity root');
const theme = document.createElement('style');
theme.textContent = getBloomThemeCSS();
document.head.appendChild(theme);

createRoot(node).render(
  <BloomProvider mode="system" colorPreset="oxy">
    <ConnectionStatusToasts />
    <BrowserRouter>
      <IdentitySession>
        <DocumentLanguage />
        <Routes>
          <Route element={<AuthLayout />}>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/authorize" element={<AuthorizePage />} />
            <Route path="/device" element={<DevicePage />} />
            <Route path="/email-signin" element={<EmailSignInPage />} />
            <Route path="/mcp/link" element={<McpLinkPage />} />
          </Route>
        </Routes>
      </IdentitySession>
    </BrowserRouter>
  </BloomProvider>,
);

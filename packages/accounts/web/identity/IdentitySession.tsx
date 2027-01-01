import type { PropsWithChildren } from 'react';
import { useMatch, useSearchParams } from 'react-router-dom';
import { OxyAuthScreen, OxyAuthScreenHeader, OxyProvider } from '@oxy.so/services';
import { OXY_AUTH_REDIRECT_URI, OXY_CLIENT_ID } from '../../constants/oxy';
import english from '../../../auth/lib/i18n/locales/en';
import spanish from '../../../auth/lib/i18n/locales/es';

export function IdentitySession({ children }: PropsWithChildren) {
  const authorization = useMatch('/authorize');
  const [params] = useSearchParams();
  const silent = params.get('prompt') === 'none';
  // Auth's language picker depends on a mounted session. These two refusals
  // must not even restore the session or resolve our own application. Use
  // Auth's same header, screen and copy in the browser language.
  if (authorization && (params.has('token') || silent)) {
    const es = /^es(-|$)/i.test(navigator.language);
    const copy = (es ? spanish : english).authorize as Record<string, string>;
    return (
      <main
        lang={es ? 'es' : 'en'}
        className="bg-background flex min-h-svh items-center justify-center p-6"
      >
        <OxyAuthScreen>
          <OxyAuthScreenHeader
            title={silent ? copy.silentUnsupportedTitle : copy.tokenLinkRetiredTitle}
            description={silent ? copy.silentUnsupportedDesc : copy.tokenLinkRetiredDesc}
          />
        </OxyAuthScreen>
      </main>
    );
  }
  return (
    <OxyProvider
      baseURL="https://api.oxy.so"
      clientId={OXY_CLIENT_ID}
      authRedirectUri={OXY_AUTH_REDIRECT_URI}
    >
      {children}
    </OxyProvider>
  );
}

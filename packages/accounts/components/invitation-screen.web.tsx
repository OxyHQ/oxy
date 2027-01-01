import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { AccountInvitationAcceptance } from '@oxy.so/services';

/** Invitation secrets arrive only in the fragment. Replace the current
 * history entry before giving the token to the SDK. A reload, copy or
 * back navigation must not retain it. */
export default function InvitationScreen() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const invitationPath = window.location.pathname;
    function capture() {
      const { hash, pathname, search } = window.location;
      // A stacked screen may stay mounted behind another page.
      if (pathname !== invitationPath) return;
      if (!hash) {
        // A second mount effect in Strict Mode must not discard the token.
        setToken((current) => current ?? '');
        return;
      }
      window.history.replaceState(window.history.state, '', pathname + search);
      setToken(hash.slice(1));
    }

    capture();
    window.addEventListener('hashchange', capture);
    return () => window.removeEventListener('hashchange', capture);
  }, []);

  // Expo initializes its own history during the first commit. Once the
  // screen has taken the fragment, clear the router's copy too.
  useEffect(() => {
    if (token) router.setParams({ '#': '' });
  }, [router, token]);

  return token === null ? null : <AccountInvitationAcceptance token={token} />;
}

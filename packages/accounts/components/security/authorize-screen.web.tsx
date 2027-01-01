import { useEffect } from 'react';
import { OXY_AUTH_REDIRECT_URI } from '@/constants/oxy';

/** Web approval always runs in an isolated document served by the Worker.
 * An in-app navigation must never load the native QR token screen. */
export default function OpenAuthorizationDocument() {
  useEffect(() => {
    if (window.location.origin === OXY_AUTH_REDIRECT_URI) {
      window.location.replace(`/authorize${window.location.search}`);
    }
  }, []);
  return null;
}

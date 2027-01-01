import { Redirect } from 'expo-router';

/** Device scanning is a native entry point only. */
export default function NativeScanner() {
  return <Redirect href="/security" />;
}

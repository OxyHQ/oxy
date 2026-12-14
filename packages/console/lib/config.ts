// Public values, safe to commit. Metro inlines `process.env.EXPO_PUBLIC_*` only
// as a literal member access — never destructure or index it.
const websiteUrl = 'https://oxy.so';

const config = {
  websiteUrl,
  // The legal pages the first-run welcome links to (they open on the Oxy website).
  legalUrls: {
    terms: `${websiteUrl}/transparency/legal/terms`,
    aup: `${websiteUrl}/transparency/legal/aup`,
    privacy: `${websiteUrl}/transparency/legal/privacy`,
    healthPrivacy: `${websiteUrl}/transparency/legal/health-privacy`,
    dataUse: `${websiteUrl}/transparency/legal/llms`,
  },
  // The one configurable endpoint (shared with accounts/commons), for pointing a
  // local build at a local API; unset everywhere else.
  oxyUrl: process.env.EXPO_PUBLIC_API_URL || 'https://api.oxy.so',
  accountsUrl: 'https://accounts.oxy.so',
  docsUrl: 'https://oxy.so/developers/docs',
  clarityUrl: 'https://api.clarity.surf',
  // The registered `ApplicationCredential` publicKey for this app.
  clientId: 'oxy_dk_2bdf04f596037ac720f94a54df405b974f240e5392a2e668',
  authRedirectUri: 'https://console.oxy.so',
};

export default config;

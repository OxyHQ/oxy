import { config } from 'zod/v4/core';

// Run before the SDK imports its schemas. The identity CSP forbids even
// the feature probe for code generation. Use Zod's interpreter instead.
config({ jitless: true });

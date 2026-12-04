import postgres from 'postgres';
import { isPostgresJs4 } from '../../prepared';

/** Whether the installed postgres.js is 4.x (resolved on a client that never connects). */
export const POSTGRES_JS_4: boolean = (() => {
  const client = postgres('postgres://app@db.example.internal:5432/app');
  try {
    return isPostgresJs4(client);
  } finally {
    void client.end({ timeout: 0 });
  }
})();

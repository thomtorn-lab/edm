/**
 * Supabase's public root certificate, from the dashboard (Database Settings >
 * SSL Configuration > Download certificate). It signs the certificates of the
 * database and its pooler, and is not in Node's own list. Not a secret.
 */
export const SUPABASE_ROOT_CA = "";

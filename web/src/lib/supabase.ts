import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in web/.env');
}

export const supabase = createClient(url, anonKey);

/** Public address of a QR code image (the qr-codes bucket is public). */
export const qrUrl = (path: string) => supabase.storage.from('qr-codes').getPublicUrl(path).data.publicUrl;

/** The public page a case's QR code opens. */
export const casePageUrl = (slug: string) => `${window.location.origin}/c/${slug}`;

export type AppRole = 'admin' | 'partner' | 'customer';

export interface Profile {
  id: string;
  role: AppRole;
  email: string | null;
  full_name: string | null;
}

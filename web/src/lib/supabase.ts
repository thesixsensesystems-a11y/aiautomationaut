import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in web/.env');
}

export const supabase = createClient(url, anonKey);

export type AppRole = 'admin' | 'partner' | 'customer';

export interface Profile {
  id: string;
  role: AppRole;
  email: string | null;
  full_name: string | null;
}

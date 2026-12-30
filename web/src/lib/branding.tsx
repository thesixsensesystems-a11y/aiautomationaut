import { MantineProvider, type MantineColor } from '@mantine/core';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { supabase } from './supabase';

/** The branding setting (temporary design until the client's logo and colours arrive). */
export interface Branding { app_name: string; logo_url?: string; primary_color?: MantineColor }

const DEFAULT: Branding = { app_name: 'AI automation pilot', primary_color: 'blue' };
const BrandingContext = createContext<Branding>(DEFAULT);
export const useBranding = () => useContext(BrandingContext);

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<Branding>(DEFAULT);
  useEffect(() => {
    supabase.rpc('get_branding').then(({ data }) => {
      if (data) setBranding({ ...DEFAULT, ...(data as Branding) });
    });
  }, []);
  useEffect(() => { document.title = branding.app_name; }, [branding.app_name]);
  return (
    <BrandingContext.Provider value={branding}>
      <MantineProvider theme={{ primaryColor: branding.primary_color || 'blue' }}>{children}</MantineProvider>
    </BrandingContext.Provider>
  );
}

import { AppShell, Badge, Button, Group, Image, NavLink, Title } from '@mantine/core';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useBranding } from '../lib/branding';
import type { AppRole } from '../lib/supabase';

const NAV: Record<AppRole, { to: string; label: string }[]> = {
  admin: [
    { to: '/admin', label: 'Dashboard' },
    { to: '/admin/import', label: 'Import' },
    { to: '/admin/map', label: 'Opportunities' },
    { to: '/admin/cases', label: 'Cases' },
    { to: '/admin/inquiries', label: 'Inquiries' },
    { to: '/admin/tasks', label: 'Tasks' },
    { to: '/admin/customers', label: 'Customers' },
    { to: '/admin/finance', label: 'Financing' },
    { to: '/admin/pricing', label: 'Pricing' },
    { to: '/admin/scoring', label: 'Scoring' },
    { to: '/admin/partners', label: 'Partners & regions' },
    { to: '/admin/settings', label: 'Settings' },
  ],
  partner: [
    { to: '/partner', label: 'My region' },
    { to: '/partner/cases', label: 'My cases' },
    { to: '/partner/inquiries', label: 'My inquiries' },
    { to: '/partner/tasks', label: 'My tasks' },
    { to: '/partner/customers', label: 'My customers' },
  ],
  customer: [{ to: '/customer', label: 'My cases' }],
};

export function AppLayout() {
  const { profile, signOut } = useAuth();
  const { pathname } = useLocation();
  const branding = useBranding();
  if (!profile) return null;

  return (
    <AppShell header={{ height: 56 }} navbar={{ width: 220, breakpoint: 'sm' }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group>
            {branding.logo_url && <Image src={branding.logo_url} h={32} w="auto" alt="" />}
            <Title order={4}>{branding.app_name}</Title>
            <Badge variant="light">{profile.role}</Badge>
          </Group>
          <Group>
            <span>{profile.full_name ?? profile.email}</span>
            <Button variant="subtle" onClick={signOut}>Sign out</Button>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="xs">
        {NAV[profile.role].map((item) => (
          <NavLink key={item.to} component={Link} to={item.to} label={item.label}
            active={pathname === item.to} />
        ))}
      </AppShell.Navbar>
      <AppShell.Main>
        <Outlet />
      </AppShell.Main>
    </AppShell>
  );
}

import { AppShell, Badge, Button, Group, NavLink, Title } from '@mantine/core';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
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
    { to: '/admin/pricing', label: 'Pricing' },
    { to: '/admin/partners', label: 'Partners' },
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
  if (!profile) return null;

  return (
    <AppShell header={{ height: 56 }} navbar={{ width: 220, breakpoint: 'sm' }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group>
            <Title order={4}>AI automation pilot</Title>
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

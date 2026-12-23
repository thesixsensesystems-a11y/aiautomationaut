import { Center, Loader } from '@mantine/core';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { AppLayout } from './components/AppLayout';
import type { AppRole } from './lib/supabase';
import { AdminHome } from './pages/admin/AdminHome';
import { AdminImport } from './pages/admin/AdminImport';
import { AdminMap } from './pages/admin/AdminMap';
import { CustomerHome } from './pages/customer/CustomerHome';
import { Login } from './pages/Login';
import { PartnerHome } from './pages/partner/PartnerHome';

// UI-level routing only. The real access separation is row-level security in
// the database: a user who opens another role's page still sees no data.
function RequireRole({ role, children }: { role: AppRole; children: ReactNode }) {
  const { session, profile, loading } = useAuth();
  if (loading) return <Center h="100vh"><Loader /></Center>;
  if (!session) return <Navigate to="/login" replace />;
  if (profile?.role !== role) return <Navigate to="/" replace />;
  return children;
}

function Home() {
  const { session, profile, loading } = useAuth();
  if (loading) return <Center h="100vh"><Loader /></Center>;
  if (!session || !profile) return <Navigate to="/login" replace />;
  return <Navigate to={`/${profile.role}`} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<Home />} />
          <Route element={<RequireRole role="admin"><AppLayout /></RequireRole>}>
            <Route path="/admin" element={<AdminHome />} />
            <Route path="/admin/import" element={<AdminImport />} />
            <Route path="/admin/map" element={<AdminMap />} />
          </Route>
          <Route element={<RequireRole role="partner"><AppLayout /></RequireRole>}>
            <Route path="/partner" element={<PartnerHome />} />
          </Route>
          <Route element={<RequireRole role="customer"><AppLayout /></RequireRole>}>
            <Route path="/customer" element={<CustomerHome />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

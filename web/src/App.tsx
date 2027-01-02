import { Button, Center, Loader, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { AppLayout } from './components/AppLayout';
import type { AppRole } from './lib/supabase';
import { AdminCases } from './pages/admin/AdminCases';
import { AdminCustomers, PartnerCustomers } from './pages/admin/CustomerCases';
import { AdminPricing } from './pages/admin/AdminPricing';
import { AdminScoring } from './pages/admin/AdminScoring';
import { AdminFinance } from './pages/admin/AdminFinance';
import { AdminSettings } from './pages/admin/AdminSettings';
import { CustomerCasePage } from './pages/customer/CustomerCasePage';
import { AdminHome } from './pages/admin/AdminHome';
import { AdminImport } from './pages/admin/AdminImport';
import { AdminInquiries } from './pages/admin/AdminInquiries';
import { AdminMap } from './pages/admin/AdminMap';
import { AdminPartners } from './pages/admin/AdminPartners';
import { AdminTasks } from './pages/admin/AdminTasks';
import { CustomerHome } from './pages/customer/CustomerHome';
import { Login } from './pages/Login';
import { PartnerHome } from './pages/partner/PartnerHome';
import { PartnerCases, PartnerInquiries, PartnerTasks } from './pages/partner/PartnerLists';
import { CasePage } from './pages/public/CasePage';
import { InquiryPage } from './pages/public/InquiryPage';
import { RegisterPage } from './pages/public/RegisterPage';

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
  const { session, profile, loading, signOut } = useAuth();
  if (loading) return <Center h="100vh"><Loader /></Center>;
  if (!session) return <Navigate to="/login" replace />;
  if (!profile) {
    // signed in, but the profile could not be loaded (e.g. no connection): no redirect loop
    return (
      <Center h="100vh">
        <Stack align="center">
          <Text>Your account could not be loaded. Try again in a moment.</Text>
          <Button variant="default" onClick={() => window.location.reload()}>Try again</Button>
          <Button variant="subtle" onClick={signOut}>Sign out</Button>
        </Stack>
      </Center>
    );
  }
  return <Navigate to={`/${profile.role}`} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          {/* public: the QR case page and the website inquiry form */}
          <Route path="/c/:slug" element={<CasePage />} />
          <Route path="/inquiry" element={<InquiryPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/" element={<Home />} />
          <Route element={<RequireRole role="admin"><AppLayout /></RequireRole>}>
            <Route path="/admin" element={<AdminHome />} />
            <Route path="/admin/import" element={<AdminImport />} />
            <Route path="/admin/map" element={<AdminMap />} />
            <Route path="/admin/cases" element={<AdminCases />} />
            <Route path="/admin/inquiries" element={<AdminInquiries />} />
            <Route path="/admin/tasks" element={<AdminTasks />} />
            <Route path="/admin/customers" element={<AdminCustomers />} />
            <Route path="/admin/pricing" element={<AdminPricing />} />
            <Route path="/admin/partners" element={<AdminPartners />} />
            <Route path="/admin/scoring" element={<AdminScoring />} />
            <Route path="/admin/finance" element={<AdminFinance />} />
            <Route path="/admin/settings" element={<AdminSettings />} />
          </Route>
          <Route element={<RequireRole role="partner"><AppLayout /></RequireRole>}>
            <Route path="/partner" element={<PartnerHome />} />
            <Route path="/partner/cases" element={<PartnerCases />} />
            <Route path="/partner/inquiries" element={<PartnerInquiries />} />
            <Route path="/partner/tasks" element={<PartnerTasks />} />
            <Route path="/partner/customers" element={<PartnerCustomers />} />
          </Route>
          <Route element={<RequireRole role="customer"><AppLayout /></RequireRole>}>
            <Route path="/customer" element={<CustomerHome />} />
            <Route path="/customer/cases/:id" element={<CustomerCasePage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

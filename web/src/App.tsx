import { Center, Loader } from '@mantine/core';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { AppLayout } from './components/AppLayout';
import type { AppRole } from './lib/supabase';
import { AdminCases } from './pages/admin/AdminCases';
import { AdminHome } from './pages/admin/AdminHome';
import { AdminImport } from './pages/admin/AdminImport';
import { AdminInquiries } from './pages/admin/AdminInquiries';
import { AdminMap } from './pages/admin/AdminMap';
import { CustomerHome } from './pages/customer/CustomerHome';
import { Login } from './pages/Login';
import { PartnerHome } from './pages/partner/PartnerHome';
import { PartnerCases, PartnerInquiries } from './pages/partner/PartnerLists';
import { CasePage } from './pages/public/CasePage';
import { InquiryPage } from './pages/public/InquiryPage';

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
          {/* public: the QR case page and the website inquiry form */}
          <Route path="/c/:slug" element={<CasePage />} />
          <Route path="/inquiry" element={<InquiryPage />} />
          <Route path="/" element={<Home />} />
          <Route element={<RequireRole role="admin"><AppLayout /></RequireRole>}>
            <Route path="/admin" element={<AdminHome />} />
            <Route path="/admin/import" element={<AdminImport />} />
            <Route path="/admin/map" element={<AdminMap />} />
            <Route path="/admin/cases" element={<AdminCases />} />
            <Route path="/admin/inquiries" element={<AdminInquiries />} />
          </Route>
          <Route element={<RequireRole role="partner"><AppLayout /></RequireRole>}>
            <Route path="/partner" element={<PartnerHome />} />
            <Route path="/partner/cases" element={<PartnerCases />} />
            <Route path="/partner/inquiries" element={<PartnerInquiries />} />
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

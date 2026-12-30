export type FinanceStatus =
  | 'draft' | 'submitted' | 'documents_missing' | 'under_review'
  | 'approved_in_simulation' | 'declined_in_simulation' | 'cancelled';

export interface FinanceApplication {
  id: string;
  customer_case_id: string;
  status: FinanceStatus;
  funding_type: 'self_funding' | 'financing';
  requested_amount: number | null;
  currency: string;
  note: string | null;
  provider_ref: string | null;
  status_message: string | null;
  submission_count: number;
  submitted_at: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface FinanceDefaults {
  currency: string;
  average_amount: number;
  min_amount: number;
  max_amount: number;
  required_documents: string[];
  accepted_price: number | null;
  suggested_amount: number;
}

export interface FinanceEvent { id: string; status: string; source: string; message: string | null; received_at: string }

export const FINANCE_STATUS_LABEL: Record<FinanceStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  documents_missing: 'Documents missing',
  under_review: 'Under review',
  approved_in_simulation: 'Approved (simulation)',
  declined_in_simulation: 'Declined (simulation)',
  cancelled: 'Cancelled',
};
export const FINANCE_STATUS_COLOR: Record<FinanceStatus, string> = {
  draft: 'gray', submitted: 'blue', documents_missing: 'orange', under_review: 'cyan',
  approved_in_simulation: 'green', declined_in_simulation: 'red', cancelled: 'gray',
};
export const FUNDING_LABEL = { self_funding: 'Self-funding', financing: 'Financing' } as const;
export const SOURCE_LABEL: Record<string, string> = {
  customer: 'Customer', provider: 'Provider (mock)', admin: 'Admin', system: 'System',
};
export const PROVIDER_STATUSES: FinanceStatus[] = ['under_review', 'documents_missing', 'approved_in_simulation', 'declined_in_simulation'];

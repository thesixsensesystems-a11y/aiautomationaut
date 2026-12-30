export interface Scenario {
  key: string;
  name: string;
  description: string | null;
  price_excl_vat: number;
  vat: number;
  price_incl_vat: number;
  saving_pct: number;
  annual_saving_kwh: number;
  annual_saving_eur: number;
  payback_years: number | null;
  total_saving_eur: number;
  net_value_eur: number;
  label_before: string;
  label_after: string | null;
}

export interface Assumptions {
  area_m2?: number | null;
  annual_consumption_kwh?: number | null;
  energy_label?: string | null;
  discount_pct?: number | null;
  energy_price_per_kwh?: number | null;
  energy_price_increase_pct?: number | null;
  vat_pct?: number | null;
  years?: number | null;
  currency?: string;
  scenarios?: { key: string; name: string }[];
}

export interface Proposal {
  id: string;
  customer_case_id: string;
  version: number;
  status: 'draft' | 'sent' | 'accepted' | 'rejected' | 'superseded';
  note: string | null;
  created_at: string;
  sent_at: string | null;
  responded_at: string | null;
  accepted_scenario: string | null;
  response_note: string | null;
  total_price: number | null;
  total_value: number | null;
  assumptions: Assumptions;
  scenarios: Scenario[];
  is_latest: boolean;
}

export const PROPOSAL_STATUS_COLOR: Record<string, string> = {
  draft: 'gray', sent: 'blue', accepted: 'green', rejected: 'red', superseded: 'gray',
};

export const CUSTOMER_CASE_STATUS_LABEL: Record<string, string> = {
  open: 'Open', proposal_sent: 'Proposal sent', accepted: 'Accepted', financing: 'Financing', closed: 'Closed',
};

export const money = (n: number | null | undefined, currency = 'EUR') =>
  n === null || n === undefined ? '–'
    : new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);

export const num = (n: number | null | undefined, digits = 0) =>
  n === null || n === undefined ? '–' : new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(n);

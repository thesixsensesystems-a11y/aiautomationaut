export interface ScorePart {
  value: number | string | null;
  points: number;
  weight: number;
  missing: boolean;
}

/** A row of the opportunity_ranking view (RLS applies). */
export interface RankedEntity {
  id: string;
  external_ref: string;
  name: string;
  address: string | null;
  municipality: string | null;
  region_id: string | null;
  region_code: string | null;
  region_name: string | null;
  lat: number;
  lng: number;
  subunit_count: number;
  score: number | null;
  is_opportunity: boolean;
  score_breakdown: Record<string, ScorePart> | null;
  rank_overall: number;
  rank_in_region: number;
}

export interface Filters {
  regionId: string | null;
  minScore: number;
  onlyOpportunities: boolean;
  search: string;
}

export const DEFAULT_FILTERS: Filters = { regionId: null, minScore: 0, onlyOpportunities: false, search: '' };

/** Placeholder labels until the client's scoring criteria arrive. */
export const CRITERION_LABEL: Record<string, string> = {
  area_m2: 'Area (m²)',
  annual_consumption: 'Annual consumption',
  building_year: 'Building year',
  energy_label: 'Energy label',
};

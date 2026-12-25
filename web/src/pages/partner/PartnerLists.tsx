import { Stack, Title } from '@mantine/core';
import { CaseList } from '../admin/AdminCases';
import { InquiryList } from '../admin/AdminInquiries';

// Day 5 lists for partners; RLS shows only the partner's own rows.
// The full partner portal follows on Day 6.
export function PartnerCases() {
  return <Stack><Title order={3}>My cases</Title><CaseList /></Stack>;
}

export function PartnerInquiries() {
  return <Stack><Title order={3}>My inquiries</Title><InquiryList /></Stack>;
}

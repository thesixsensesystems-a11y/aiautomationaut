import { Stack, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { InquiryDrawer } from '../../components/work/InquiryDrawer';
import { TaskList } from '../../components/work/TaskList';
import { CaseList } from '../admin/AdminCases';
import { InquiryList } from '../admin/AdminInquiries';

// RLS shows a partner only its own rows; the screens are shared with the admin.
export function PartnerCases() {
  return (
    <Stack>
      <div>
        <Title order={3}>My cases</Title>
        <Text c="dimmed" size="sm">Open a case to see its inquiries, change its status or add a note.</Text>
      </div>
      <CaseList />
    </Stack>
  );
}

export function PartnerInquiries() {
  return (
    <Stack>
      <div>
        <Title order={3}>My inquiries</Title>
        <Text c="dimmed" size="sm">
          Marking an inquiry contacted, converted or rejected closes its follow-up task automatically.
        </Text>
      </div>
      <InquiryList />
    </Stack>
  );
}

export function PartnerTasks() {
  const [openInquiry, setOpenInquiry] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  return (
    <Stack>
      <Title order={3}>My tasks</Title>
      <TaskList key={version} onOpenInquiry={setOpenInquiry} />
      <InquiryDrawer id={openInquiry} onClose={() => setOpenInquiry(null)} onChanged={() => setVersion((v) => v + 1)} />
    </Stack>
  );
}

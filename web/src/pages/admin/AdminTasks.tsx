import { Stack, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { InquiryDrawer } from '../../components/work/InquiryDrawer';
import { TaskList } from '../../components/work/TaskList';

export function AdminTasks() {
  const [openInquiry, setOpenInquiry] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  return (
    <Stack>
      <div>
        <Title order={3}>Tasks</Title>
        <Text c="dimmed" size="sm">
          Partner follow-ups and admin tasks (unassigned inquiries, automations that failed three times).
        </Text>
      </div>
      <TaskList key={version} admin onOpenInquiry={setOpenInquiry} />
      <InquiryDrawer id={openInquiry} admin onClose={() => setOpenInquiry(null)} onChanged={() => setVersion((v) => v + 1)} />
    </Stack>
  );
}

import { Card, Center, Container, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { InquiryForm, type ConsentText } from '../../components/inquiry/InquiryForm';
import { supabase } from '../../lib/supabase';

/** The website inquiry form. Public: no sign-in. */
export function InquiryPage() {
  const [consent, setConsent] = useState<ConsentText | null | undefined>(undefined);

  useEffect(() => {
    supabase.rpc('get_consent_text', { p_type: 'data_processing' })
      .then(({ data }) => setConsent((data as ConsentText | null) ?? null));
  }, []);

  return (
    <Container size="sm" py="xl">
      <Stack>
        <div>
          <Title order={2}>Ask for a proposal</Title>
          <Text c="dimmed">Tell us where you are and a partner in your region will contact you.</Text>
        </div>
        <Card withBorder>
          {consent === undefined ? <Center><Loader /></Center> : <InquiryForm consent={consent} />}
        </Card>
      </Stack>
    </Container>
  );
}

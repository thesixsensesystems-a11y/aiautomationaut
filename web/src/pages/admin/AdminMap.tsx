import { Alert, Button, Group, Stack, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { OpportunityExplorer } from '../../components/opportunities/OpportunityExplorer';
import { supabase } from '../../lib/supabase';

export function AdminMap() {
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ color: string; text: string } | null>(null);

  // Scoring runs automatically after every import and rule change; this is for
  // a manual re-run (AUT-02, through the shared automation pattern).
  const rescore = async () => {
    setBusy(true);
    setMessage(null);
    const { error } = await supabase.rpc('rescore_all');
    if (error) setMessage({ color: 'red', text: `Rescoring failed: ${error.message}` });
    else {
      setMessage({ color: 'green', text: 'All entities rescored.' });
      setReloadKey((k) => k + 1);
    }
    setBusy(false);
  };

  return (
    <Stack>
      <Group justify="space-between">
        <div>
          <Title order={2}>Opportunities</Title>
          <Text size="sm" c="dimmed">Ranked by score; click a row or a point for its score details.</Text>
        </div>
        <Button variant="light" loading={busy} onClick={rescore}>Rescore all</Button>
      </Group>
      {message && <Alert color={message.color} withCloseButton onClose={() => setMessage(null)}>{message.text}</Alert>}
      <OpportunityExplorer showRegionFilter reloadKey={reloadKey} />
    </Stack>
  );
}

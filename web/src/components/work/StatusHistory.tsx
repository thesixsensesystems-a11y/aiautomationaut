import { Button, Group, Loader, Stack, Text, Textarea, Timeline } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

export type WorkTable = 'inquiries' | 'cases' | 'tasks' | 'customer_cases';

interface StatusEvent {
  id: string;
  old_status: string | null;
  new_status: string | null;
  note: string | null;
  changed_at: string;
}

/** History of one inquiry, case or task (status_events), with a note field. */
export function StatusHistory({ table, id, version }: { table: WorkTable; id: string; version: number }) {
  const [events, setEvents] = useState<StatusEvent[] | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase.from('status_events')
      .select('id, old_status, new_status, note, changed_at')
      .eq('record_table', table).eq('record_id', id)
      .order('changed_at', { ascending: false });
    setEvents((data as StatusEvent[] | null) ?? []);
  }, [table, id]);

  useEffect(() => { load(); }, [load, version]);

  const addNote = async () => {
    setSaving(true);
    setError(null);
    const { error: e } = await supabase.rpc('add_note', { p_table: table, p_id: id, p_note: note });
    setSaving(false);
    if (e) { setError(e.message); return; }
    setNote('');
    load();
  };

  return (
    <Stack gap="sm">
      <Group align="flex-end" gap="xs">
        <Textarea style={{ flex: 1 }} label="Add a note" autosize minRows={1} maxLength={4000}
          value={note} onChange={(e) => setNote(e.currentTarget.value)} error={error} />
        <Button variant="light" onClick={addNote} loading={saving} disabled={!note.trim()}>Add</Button>
      </Group>
      {events === null ? <Loader size="sm" /> : events.length === 0 ? (
        <Text size="sm" c="dimmed">No changes yet.</Text>
      ) : (
        <Timeline bulletSize={14} lineWidth={2}>
          {events.map((ev) => (
            <Timeline.Item key={ev.id}
              title={ev.old_status === ev.new_status ? 'Note' : `${ev.old_status ?? '–'} → ${ev.new_status ?? '–'}`}>
              {ev.note && <Text size="sm">{ev.note}</Text>}
              <Text size="xs" c="dimmed">{new Date(ev.changed_at).toLocaleString()}</Text>
            </Timeline.Item>
          ))}
        </Timeline>
      )}
    </Stack>
  );
}

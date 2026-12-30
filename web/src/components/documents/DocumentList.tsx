import { ActionIcon, Alert, Anchor, Button, FileInput, Group, Loader, Select, Stack, Table, Text } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { supabase } from '../../lib/supabase';

interface Doc {
  id: string;
  doc_type: string;
  file_name: string | null;
  size_bytes: number | null;
  storage_path: string;
  uploaded_by: string | null;
  created_at: string;
}

export const DOC_TYPES = [
  { value: 'energy_bill', label: 'Energy bill' },
  { value: 'floor_plan', label: 'Floor plan' },
  { value: 'photo', label: 'Photo' },
  { value: 'quote', label: 'Quote' },
  { value: 'income_proof', label: 'Proof of income' },
  { value: 'other', label: 'Other' },
];
const label = (t: string) => DOC_TYPES.find((d) => d.value === t)?.label ?? t;
const MAX_MB = 20;

/**
 * Documents of one customer case, in the private 'documents' bucket under
 * '<customer_case_id>/'. The customer, its partner and the admin see them;
 * each uploader can remove its own.
 */
export function DocumentList({ customerCaseId, onChanged }: { customerCaseId: string; onChanged?: () => void }) {
  const { session } = useAuth();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [type, setType] = useState<string | null>('energy_bill');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('documents')
      .select('id, doc_type, file_name, size_bytes, storage_path, uploaded_by, created_at')
      .eq('customer_case_id', customerCaseId).order('created_at', { ascending: false });
    if (e) setError(e.message);
    setDocs((data as Doc[] | null) ?? []);
  }, [customerCaseId]);

  useEffect(() => { load(); }, [load]);

  const upload = async () => {
    if (!file || !type) return;
    if (file.size > MAX_MB * 1024 * 1024) { setError(`Files of at most ${MAX_MB} MB`); return; }
    setBusy(true); setError(null);
    const ext = (file.name.split('.').pop() ?? 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
    const path = `${customerCaseId}/${crypto.randomUUID()}.${ext}`;
    const up = await supabase.storage.from('documents').upload(path, file, { contentType: file.type });
    if (up.error) { setBusy(false); setError(up.error.message); return; }
    const { error: e } = await supabase.from('documents').insert({
      customer_case_id: customerCaseId, doc_type: type, storage_path: path,
      file_name: file.name.slice(0, 200), size_bytes: file.size,
    });
    if (e) await supabase.storage.from('documents').remove([path]); // keep storage and table in step
    setBusy(false);
    if (e) { setError(e.message); return; }
    setFile(null); load(); onChanged?.();
  };

  const open = async (d: Doc) => {
    const { data, error: e } = await supabase.storage.from('documents').createSignedUrl(d.storage_path, 60);
    if (e || !data) { setError(e?.message ?? 'Could not open the file'); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  };

  const remove = async (d: Doc) => {
    if (!window.confirm(`Remove ${d.file_name ?? 'this document'}?`)) return;
    const { error: e } = await supabase.from('documents').delete().eq('id', d.id);
    if (e) { setError(e.message); return; }
    await supabase.storage.from('documents').remove([d.storage_path]);
    load(); onChanged?.();
  };

  return (
    <Stack gap="xs">
      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}
      {docs === null ? <Loader size="sm" /> : docs.length === 0 ? <Text size="sm" c="dimmed">No documents yet.</Text> : (
        <Table>
          <Table.Tbody>
            {docs.map((d) => (
              <Table.Tr key={d.id}>
                <Table.Td><Anchor size="sm" component="button" onClick={() => open(d)}>{d.file_name ?? 'document'}</Anchor></Table.Td>
                <Table.Td><Text size="xs" c="dimmed">{label(d.doc_type)}</Text></Table.Td>
                <Table.Td><Text size="xs" c="dimmed">{new Date(d.created_at).toLocaleDateString()}</Text></Table.Td>
                <Table.Td w={40}>
                  {d.uploaded_by === session?.user.id && (
                    <ActionIcon variant="subtle" color="red" aria-label="Remove" onClick={() => remove(d)}>✕</ActionIcon>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Group align="flex-end" gap="xs">
        <Select label="Type" data={DOC_TYPES} value={type} onChange={setType} w={150} allowDeselect={false} />
        <FileInput label="File (PDF, PNG or JPEG)" placeholder="Choose a file" accept="application/pdf,image/png,image/jpeg"
          value={file} onChange={setFile} clearable style={{ flex: 1, minWidth: 180 }} />
        <Button onClick={upload} loading={busy} disabled={!file}>Upload</Button>
      </Group>
    </Stack>
  );
}

import {
  Alert, Badge, Button, FileButton, Group, Loader, Modal, Stack, Table, Text, Title,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type ImportStatus = 'uploaded' | 'processing' | 'completed' | 'failed';

interface Batch {
  id: string;
  file_name: string | null;
  status: ImportStatus;
  rows_total: number;
  rows_created: number;
  rows_updated: number;
  rows_unchanged: number;
  rows_duplicate: number;
  rows_rejected: number;
  entities_no_region: number;
  created_at: string;
}

interface ImportError {
  row?: number; // absent when the whole file failed
  external_ref?: string | null;
  reasons: string[];
}

const COLUMNS = 'id, file_name, status, rows_total, rows_created, rows_updated, rows_unchanged, '
  + 'rows_duplicate, rows_rejected, entities_no_region, created_at';
const STATUS_COLOR: Record<ImportStatus, string> = {
  uploaded: 'gray', processing: 'blue', completed: 'green', failed: 'red',
};
const CONTENT_TYPE = { csv: 'text/csv', json: 'application/json' };
const MAX_MB = 50;

export function AdminImport() {
  const [batches, setBatches] = useState<Batch[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<{ batch: Batch; errors: ImportError[] } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('import_batches').select(COLUMNS)
      .order('created_at', { ascending: false }).limit(20);
    if (error) setError(`Could not load the imports: ${error.message}`);
    else setBatches(data as unknown as Batch[]);
  }, []);

  useEffect(() => { load(); }, [load]);

  // The import runs in the background: refresh until nothing is pending
  const pending = batches?.some((b) => b.status === 'uploaded' || b.status === 'processing') ?? false;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [pending, load]);

  const upload = async (file: File | null) => {
    if (!file) return;
    setError(null);
    const format = file.name.split('.').pop()?.toLowerCase();
    if (format !== 'csv' && format !== 'json') return setError('Choose a .csv or .json file.');
    if (file.size > MAX_MB * 1024 * 1024) return setError(`The file is larger than ${MAX_MB} MB.`);

    setUploading(true);
    const path = `${crypto.randomUUID()}.${format}`;
    // Set the type explicitly: Windows reports CSV files as Excel files. The
    // Blob is needed because the upload otherwise uses the File's own type.
    const type = CONTENT_TYPE[format];
    const stored = await supabase.storage.from('imports')
      .upload(path, new Blob([file], { type }), { contentType: type });
    const failed = stored.error ?? (await supabase.from('import_batches')
      .insert({ file_path: path, file_name: file.name, file_format: format })).error;
    if (failed) setError(`Upload failed: ${failed.message}`);
    await load();
    setUploading(false);
  };

  const showErrors = async (batch: Batch) => {
    const { data, error } = await supabase.from('import_batches').select('errors').eq('id', batch.id).single();
    if (error) setError(`Could not load the errors: ${error.message}`);
    else setDetails({ batch, errors: data.errors as ImportError[] });
  };

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>Import</Title>
        <FileButton onChange={upload} accept=".csv,.json">
          {(props) => <Button {...props} loading={uploading}>Upload CSV or JSON</Button>}
        </FileButton>
      </Group>
      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}

      {!batches ? <Loader /> : batches.length === 0 ? <Text c="dimmed">No imports yet.</Text> : (
        <Table.ScrollContainer minWidth={900}>
          <Table highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>File</Table.Th><Table.Th>Uploaded</Table.Th><Table.Th>Status</Table.Th><Table.Th />
                <Table.Th>Rows</Table.Th><Table.Th>Created</Table.Th><Table.Th>Updated</Table.Th>
                <Table.Th>Unchanged</Table.Th><Table.Th>Duplicate</Table.Th><Table.Th>Rejected</Table.Th>
                <Table.Th>No region</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {batches.map((b) => (
                <Table.Tr key={b.id}>
                  <Table.Td>{b.file_name ?? '—'}</Table.Td>
                  <Table.Td>{new Date(b.created_at).toLocaleString()}</Table.Td>
                  <Table.Td><Badge color={STATUS_COLOR[b.status]} variant="light" miw="max-content">{b.status}</Badge></Table.Td>
                  <Table.Td>
                    {(b.rows_rejected > 0 || b.status === 'failed') && (
                      <Button size="compact-sm" variant="subtle" onClick={() => showErrors(b)}>View errors</Button>
                    )}
                  </Table.Td>
                  <Table.Td>{b.rows_total}</Table.Td>
                  <Table.Td>{b.rows_created}</Table.Td>
                  <Table.Td>{b.rows_updated}</Table.Td>
                  <Table.Td>{b.rows_unchanged}</Table.Td>
                  <Table.Td>{b.rows_duplicate}</Table.Td>
                  <Table.Td>{b.rows_rejected}</Table.Td>
                  <Table.Td>{b.entities_no_region}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      <Modal opened={!!details} onClose={() => setDetails(null)} size="xl"
        title={`Errors in ${details?.batch.file_name ?? 'import'}`}>
        {details && details.errors.length < details.batch.rows_rejected && (
          <Text size="sm" c="dimmed">
            Showing the first {details.errors.length} of {details.batch.rows_rejected} rejected rows.
          </Text>
        )}
        <Table>
          <Table.Thead>
            <Table.Tr><Table.Th>Row</Table.Th><Table.Th>Reference</Table.Th><Table.Th>Reason</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {details?.errors.map((e, i) => (
              <Table.Tr key={i}>
                <Table.Td>{e.row ?? 'Whole file'}</Table.Td>
                <Table.Td>{e.external_ref ?? '—'}</Table.Td>
                <Table.Td>{e.reasons.join('; ')}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Modal>
    </Stack>
  );
}

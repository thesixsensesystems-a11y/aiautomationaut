import {
  Alert, Badge, Button, FileButton, Group, Loader, Modal, Select, Stack, Switch, Table, Tabs, Text, Textarea,
  TextInput, Title,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import type { PartnerSummary } from '../../components/work/PartnerSummaryCards';
import { supabase } from '../../lib/supabase';

interface Partner { id: string; name: string; email: string; region_id: string | null; active: boolean }
interface Region { id: string; code: string; name: string }
type RegionDraft = { id: string | null; code: string; name: string; geojson: string };

/** All 30 partners and what is on their plate (partner_summary); partners and regions are editable. */
export function AdminPartners() {
  const [rows, setRows] = useState<PartnerSummary[] | null>(null);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editPartner, setEditPartner] = useState<Partner | null>(null);
  const [editRegion, setEditRegion] = useState<RegionDraft | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [s, p, r] = await Promise.all([
      supabase.from('partner_summary').select('*').order('region_code'),
      supabase.from('partners').select('id, name, email, region_id, active'),
      supabase.from('regions').select('id, code, name').order('code'),
    ]);
    const error = s.error ?? p.error ?? r.error;
    if (error) setMsg({ ok: false, text: error.message });
    setRows((s.data as PartnerSummary[] | null) ?? []);
    setPartners((p.data as Partner[] | null) ?? []);
    setRegions((r.data as Region[] | null) ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const savePartner = async () => {
    if (!editPartner) return;
    setBusy(true);
    const { error } = await supabase.rpc('update_partner', {
      p_id: editPartner.id, p_name: editPartner.name, p_email: editPartner.email,
      p_region_id: editPartner.region_id, p_active: editPartner.active,
    });
    setBusy(false);
    if (error) { setMsg({ ok: false, text: error.message }); return; }
    setMsg({ ok: true, text: 'Partner saved. Existing cases and inquiries keep their partner; reassign them if needed.' });
    setEditPartner(null);
    load();
  };

  const openRegion = async (r: Region | null) => {
    if (!r) { setEditRegion({ id: null, code: '', name: '', geojson: '' }); return; }
    const { data } = await supabase.rpc('region_geojson', { p_id: r.id });
    setEditRegion({ id: r.id, code: r.code, name: r.name, geojson: data ? JSON.stringify(data) : '' });
  };

  const saveRegion = async (keepBoundary: boolean) => {
    if (!editRegion) return;
    let geo: unknown = null;
    if (!keepBoundary) {
      try { geo = JSON.parse(editRegion.geojson); } catch { setMsg({ ok: false, text: 'The boundary is not valid GeoJSON.' }); return; }
    }
    setBusy(true);
    const { data, error } = await supabase.rpc('set_region', {
      p_id: editRegion.id, p_code: editRegion.code, p_name: editRegion.name, p_geojson: geo,
    });
    setBusy(false);
    if (error) { setMsg({ ok: false, text: error.message }); return; }
    const moved = (data as { entities_moved: number } | null)?.entities_moved ?? 0;
    setMsg({ ok: true, text: `Region saved. ${moved} entities moved to another region.` });
    setEditRegion(null);
    load();
  };

  const readFile = async (file: File | null) => {
    if (file && editRegion) setEditRegion({ ...editRegion, geojson: await file.text() });
  };

  const partnerOf = (id: string) => partners.find((p) => p.id === id);
  const regionName = (id: string | null) => regions.find((r) => r.id === id);

  return (
    <Stack>
      <div>
        <Title order={3}>Partners</Title>
        <Text c="dimmed" size="sm">Each partner signs in with its own account and sees only the rows on its line.</Text>
      </div>
      {msg && <Alert color={msg.ok ? 'green' : 'red'} withCloseButton onClose={() => setMsg(null)}>{msg.text}</Alert>}
      <Tabs defaultValue="partners">
        <Tabs.List>
          <Tabs.Tab value="partners">Partners</Tabs.Tab>
          <Tabs.Tab value="regions">Regions</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="partners" pt="md">
          {rows === null ? <Loader /> : (
            <Table striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Region</Table.Th>
                  <Table.Th>Partner</Table.Th>
                  <Table.Th>Entities</Table.Th>
                  <Table.Th>Opportunities</Table.Th>
                  <Table.Th>Open cases</Table.Th>
                  <Table.Th>Open inquiries</Table.Th>
                  <Table.Th>Open tasks</Table.Th>
                  <Table.Th>Overdue</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((p) => (
                  <Table.Tr key={p.partner_id}>
                    <Table.Td>{p.region_code ?? '–'}</Table.Td>
                    <Table.Td>
                      <Text size="sm">{p.name} {!p.active && <Badge color="gray" size="xs">inactive</Badge>}</Text>
                      <Text size="xs" c="dimmed">{p.email}</Text>
                    </Table.Td>
                    <Table.Td>{p.entities}</Table.Td>
                    <Table.Td>{p.opportunities}</Table.Td>
                    <Table.Td>{p.open_cases}</Table.Td>
                    <Table.Td>{p.open_inquiries}</Table.Td>
                    <Table.Td>{p.open_tasks}</Table.Td>
                    <Table.Td>{p.overdue_tasks ? <Badge color="red">{p.overdue_tasks}</Badge> : 0}</Table.Td>
                    <Table.Td>
                      <Button size="compact-sm" variant="subtle"
                        onClick={() => { const x = partnerOf(p.partner_id); if (x) setEditPartner({ ...x }); }}>Edit</Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="regions" pt="md">
          <Group justify="space-between" mb="sm">
            <Text size="sm" c="dimmed">
              Temporary test regions. A new boundary moves every entity to the region that now covers it.
            </Text>
            <Button variant="light" onClick={() => openRegion(null)}>Add region</Button>
          </Group>
          <Table striped>
            <Table.Thead>
              <Table.Tr><Table.Th>Code</Table.Th><Table.Th>Name</Table.Th><Table.Th>Partner</Table.Th><Table.Th /></Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {regions.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td>{r.code}</Table.Td>
                  <Table.Td>{r.name}</Table.Td>
                  <Table.Td>{partners.filter((p) => p.region_id === r.id).map((p) => p.name).join(', ') || '–'}</Table.Td>
                  <Table.Td><Button size="compact-sm" variant="subtle" onClick={() => openRegion(r)}>Edit</Button></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Tabs.Panel>
      </Tabs>

      <Modal opened={!!editPartner} onClose={() => setEditPartner(null)} title="Edit partner">
        {editPartner && (
          <Stack>
            <TextInput label="Name" value={editPartner.name}
              onChange={(e) => setEditPartner({ ...editPartner, name: e.currentTarget.value })} />
            <TextInput label="Contact email" description="The sign-in email is changed in Supabase Auth"
              value={editPartner.email} onChange={(e) => setEditPartner({ ...editPartner, email: e.currentTarget.value })} />
            <Select label="Region" clearable searchable value={editPartner.region_id}
              data={regions.map((r) => ({ value: r.id, label: `${r.code} – ${r.name}` }))}
              onChange={(v) => setEditPartner({ ...editPartner, region_id: v })} comboboxProps={{ zIndex: 1000 }} />
            {editPartner.region_id && regionName(editPartner.region_id) && partners.some((p) => p.id !== editPartner.id && p.region_id === editPartner.region_id && p.active) && (
              <Text size="xs" c="orange">Another active partner already has this region; new work goes to the oldest one.</Text>
            )}
            <Switch label="Active" checked={editPartner.active}
              onChange={(e) => setEditPartner({ ...editPartner, active: e.currentTarget.checked })} />
            <Button onClick={savePartner} loading={busy}>Save partner</Button>
          </Stack>
        )}
      </Modal>

      <Modal opened={!!editRegion} onClose={() => setEditRegion(null)} title={editRegion?.id ? 'Edit region' : 'Add region'} size="lg">
        {editRegion && (
          <Stack>
            <Group grow>
              <TextInput label="Code" value={editRegion.code} onChange={(e) => setEditRegion({ ...editRegion, code: e.currentTarget.value })} />
              <TextInput label="Name" value={editRegion.name} onChange={(e) => setEditRegion({ ...editRegion, name: e.currentTarget.value })} />
            </Group>
            <Textarea label="Boundary (GeoJSON Polygon or MultiPolygon, WGS84)" autosize minRows={4} maxRows={10}
              styles={{ input: { fontFamily: 'monospace', fontSize: 12 } }}
              value={editRegion.geojson} onChange={(e) => setEditRegion({ ...editRegion, geojson: e.currentTarget.value })} />
            <FileButton onChange={readFile} accept=".geojson,.json">
              {(props) => <Button {...props} variant="default" size="xs">Load a .geojson file</Button>}
            </FileButton>
            <Group>
              <Button onClick={() => saveRegion(false)} loading={busy}>Save with this boundary</Button>
              {editRegion.id && <Button variant="light" onClick={() => saveRegion(true)} loading={busy}>Save name only</Button>}
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}

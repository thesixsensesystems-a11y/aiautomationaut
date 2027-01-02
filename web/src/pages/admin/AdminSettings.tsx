import { Alert, Button, Card, Group, JsonInput, Loader, Stack, Text, TextInput, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

interface Setting { key: string; value: unknown; description: string | null; updated_at: string }

// Text settings get a plain field (no JSON quotes); everything else is edited as JSON
const isText = (s: Setting) => typeof s.value === 'string';
const shown = (s: Setting) => (isText(s) ? (s.value as string) : JSON.stringify(s.value, null, 2));

// Edited on their own pages
const ELSEWHERE = new Set(['pricing', 'opportunity_threshold']);
const ORDER = ['branding', 'public_site_url', 'public_case_fields', 'email', 'financing', 'import_rules',
  'max_users_per_unit', 'inquiry_due_hours'];

/** All other platform settings (domain, branding, QR page, email, import rule, ...). */
export function AdminSettings() {
  const [settings, setSettings] = useState<Setting[] | null>(null);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('app_settings').select('key, value, description, updated_at');
    if (error) { setMsg({ ok: false, text: error.message }); return; }
    const rows = (data as Setting[]).filter((s) => !ELSEWHERE.has(s.key))
      .sort((a, b) => ((ORDER.indexOf(a.key) + 1 || 99) - (ORDER.indexOf(b.key) + 1 || 99)) || a.key.localeCompare(b.key));
    setSettings(rows);
    setTexts(Object.fromEntries(rows.map((s) => [s.key, shown(s)])));
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (s: Setting) => {
    const key = s.key;
    let value: unknown;
    if (isText(s)) {
      value = texts[key].trim();
      if (key === 'public_site_url') {
        const url = (value as string).replace(/\/+$/, '');
        if (!/^https?:\/\/[^\s/]+(:\d+)?$/.test(url)) {
          setMsg({ ok: false, text: 'public_site_url: enter the site address only, e.g. https://example.com' });
          return;
        }
        value = url;
      }
    } else {
      try { value = JSON.parse(texts[key]); } catch { setMsg({ ok: false, text: `${key}: not valid JSON.` }); return; }
    }
    setBusy(key);
    const { error } = await supabase.from('app_settings').update({ value }).eq('key', key);
    setBusy(null);
    if (error) { setMsg({ ok: false, text: `${key}: ${error.message}` }); return; }
    setMsg({ ok: true, text: key === 'public_site_url'
      ? 'Saved. Regenerate the QR codes so they point to the new address.'
      : key === 'branding' ? 'Saved. Reload the page to see the new design.' : `${key} saved.` });
    await load();
  };

  const regenerate = async () => {
    setBusy('qr');
    const { error } = await supabase.rpc('regenerate_qr_codes');
    setBusy(null);
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'QR codes are being regenerated in the background.' });
  };

  if (!settings) return <Loader />;
  return (
    <Stack>
      <Group justify="space-between">
        <div>
          <Title order={3}>Settings</Title>
          <Text size="sm" c="dimmed">Pilot values; all can be changed later. Pricing and scoring have their own pages.</Text>
        </div>
        <Button variant="light" onClick={regenerate} loading={busy === 'qr'}>Regenerate QR codes</Button>
      </Group>
      {msg && <Alert color={msg.ok ? 'green' : 'red'} withCloseButton onClose={() => setMsg(null)}>{msg.text}</Alert>}
      {settings.map((s) => (
        <Card withBorder key={s.key}>
          <Group justify="space-between" mb={4}>
            <Text fw={600} ff="monospace">{s.key}</Text>
            <Text size="xs" c="dimmed">changed {new Date(s.updated_at).toLocaleString()}</Text>
          </Group>
          {s.description && <Text size="sm" c="dimmed" mb="xs">{s.description}</Text>}
          {isText(s)
            ? <TextInput value={texts[s.key] ?? ''} onChange={(e) => setTexts({ ...texts, [s.key]: e.currentTarget.value })} />
            : <JsonInput autosize minRows={1} maxRows={14} formatOnBlur validationError="Invalid JSON"
                value={texts[s.key] ?? ''} onChange={(v) => setTexts({ ...texts, [s.key]: v })} />}
          <Group mt="xs">
            <Button size="xs" onClick={() => save(s)} loading={busy === s.key}
              disabled={texts[s.key] === shown(s)}>Save</Button>
          </Group>
        </Card>
      ))}
    </Stack>
  );
}

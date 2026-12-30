import {
  Accordion, Alert, Badge, Button, Checkbox, Group, List, Loader, NumberInput, SegmentedControl, Stack, Text, Textarea,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { DOC_TYPES } from '../documents/DocumentList';
import type { ConsentText } from '../inquiry/InquiryForm';
import { money } from '../proposals/types';
import { FinanceHistory } from './FinanceHistory';
import {
  FINANCE_STATUS_COLOR, FINANCE_STATUS_LABEL, FUNDING_LABEL, type FinanceApplication, type FinanceDefaults,
} from './types';

const EDITABLE = ['draft', 'documents_missing'];
const WAITING = ['submitted', 'under_review'];
const docLabel = (t: string) => DOC_TYPES.find((d) => d.value === t)?.label ?? t;

/**
 * The customer's own financing application for one customer case: choose
 * self-funding or financing, the amount, submit with consent. Financing is a
 * simulation: the mock provider answers, nobody makes a real credit decision.
 */
export function CustomerFinance({ customerCaseId, docVersion = 0 }: { customerCaseId: string; docVersion?: number }) {
  const [app, setApp] = useState<FinanceApplication | null | undefined>(undefined);
  const [defaults, setDefaults] = useState<FinanceDefaults | null>(null);
  const [consent, setConsent] = useState<ConsentText | null>(null);
  const [docTypes, setDocTypes] = useState<string[]>([]);
  const [funding, setFunding] = useState<'financing' | 'self_funding'>('financing');
  const [amount, setAmount] = useState<number | string>('');
  const [note, setNote] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    const [a, d, docs] = await Promise.all([
      supabase.from('finance_applications').select('*').eq('customer_case_id', customerCaseId)
        .neq('status', 'cancelled').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.rpc('finance_defaults', { p_customer_case_id: customerCaseId }),
      supabase.from('documents').select('doc_type').eq('customer_case_id', customerCaseId),
    ]);
    const found = (a.data as FinanceApplication | null) ?? null;
    const def = (d.data as FinanceDefaults | null) ?? null;
    setApp(found);
    setDefaults(def);
    setDocTypes(((docs.data as { doc_type: string }[] | null) ?? []).map((x) => x.doc_type));
    setFunding(found?.funding_type ?? 'financing');
    setAmount(found?.requested_amount ?? def?.suggested_amount ?? '');
    setNote(found?.note ?? '');
    setVersion((v) => v + 1);
  }, [customerCaseId]);

  useEffect(() => { load(); }, [load, docVersion]);
  useEffect(() => {
    supabase.rpc('get_consent_text', { p_type: 'finance_application' }).then(({ data }) => setConsent((data as ConsentText | null) ?? null));
  }, []);

  // The provider answers in the background: refresh while it is working
  const waiting = !!app && WAITING.includes(app.status);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [waiting, load]);

  const run = async (what: string, call: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(what); setError(null);
    const { error: e } = await call();
    setBusy(null);
    if (e) setError(e.message); else { setAgreed(false); await load(); }
  };
  const save = () => run('save', () => supabase.rpc('save_finance_application', {
    p_customer_case_id: customerCaseId, p_funding_type: funding,
    p_requested_amount: funding === 'financing' ? Number(amount) || null : null, p_note: note || null,
  }));
  const submit = () => run('submit', async () => {
    const saved = await supabase.rpc('save_finance_application', {
      p_customer_case_id: customerCaseId, p_funding_type: funding,
      p_requested_amount: funding === 'financing' ? Number(amount) || null : null, p_note: note || null,
    });
    if (saved.error) return saved;
    return supabase.rpc('submit_finance_application', {
      p_id: saved.data, p_consent_text_id: funding === 'financing' ? consent?.id : null,
    });
  });
  const cancel = () => {
    if (!app || !window.confirm('Cancel this application?')) return;
    run('cancel', () => supabase.rpc('cancel_finance_application', { p_id: app.id }));
  };

  if (app === undefined || !defaults) return <Loader size="sm" />;
  const cur = defaults.currency;
  const editable = !app || EDITABLE.includes(app.status);
  const missingDocs = defaults.required_documents.filter((d) => !docTypes.includes(d));

  return (
    <Stack gap="sm">
      <Alert color="gray" variant="light">
        Financing in this pilot is a <b>simulation</b> with a test provider. No real credit check or credit decision takes place.
      </Alert>

      {app && (
        <Group gap="xs">
          <Badge size="lg" variant="light" color={FINANCE_STATUS_COLOR[app.status]}>{FINANCE_STATUS_LABEL[app.status]}</Badge>
          <Text size="sm">
            {FUNDING_LABEL[app.funding_type]}{app.requested_amount != null && ` · ${money(app.requested_amount, app.currency)}`}
          </Text>
          {app.provider_ref && <Text size="xs" c="dimmed">ref. {app.provider_ref}</Text>}
          {waiting && <Loader size="xs" />}
        </Group>
      )}
      {app?.status_message && <Text size="sm">Provider: {app.status_message}</Text>}
      {app?.status === 'documents_missing' && (
        <Alert color="orange">Upload the missing documents below, then submit again.</Alert>
      )}

      {editable && (
        <Stack gap="sm">
          <SegmentedControl value={funding} onChange={(v) => setFunding(v as typeof funding)}
            data={[{ value: 'financing', label: 'Request financing' }, { value: 'self_funding', label: 'Self-funding' }]} />
          {funding === 'financing' ? (
            <>
              <NumberInput label={`Requested amount (${cur})`} min={defaults.min_amount} max={defaults.max_amount}
                thousandSeparator="," value={amount} onChange={setAmount}
                description={`Between ${money(defaults.min_amount, cur)} and ${money(defaults.max_amount, cur)}.`
                  + (defaults.accepted_price ? ` Your accepted proposal: ${money(defaults.accepted_price, cur)}.` : '')} />
              <div>
                <Text size="sm" fw={500}>Documents the provider needs</Text>
                <List size="sm" spacing={2}>
                  {defaults.required_documents.map((d) => (
                    <List.Item key={d}>{docTypes.includes(d) ? '✓' : '✗'} {docLabel(d)}</List.Item>
                  ))}
                </List>
                {missingDocs.length > 0 && (
                  <Text size="xs" c="dimmed">Upload them under Documents. Without them the provider answers "documents missing".</Text>
                )}
              </div>
            </>
          ) : (
            <Text size="sm" c="dimmed">You pay without financing. Your partner will agree the next steps with you.</Text>
          )}
          <Textarea label="Note (optional)" autosize minRows={1} maxLength={2000} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          {funding === 'financing' && consent && (
            <Checkbox checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)} label={<Text size="sm">{consent.body}</Text>} />
          )}
          {error && <Alert color="red">{error}</Alert>}
          <Group>
            <Button variant="default" onClick={save} loading={busy === 'save'}>Save draft</Button>
            <Button onClick={submit} loading={busy === 'submit'} disabled={funding === 'financing' && (!agreed || !consent)}>
              {app?.status === 'documents_missing' ? 'Submit again' : 'Submit'}
            </Button>
            {app && <Button variant="subtle" color="red" onClick={cancel} loading={busy === 'cancel'}>Cancel application</Button>}
          </Group>
        </Stack>
      )}

      {app && !editable && (
        <Group>
          {waiting && <Button variant="subtle" color="red" onClick={cancel} loading={busy === 'cancel'}>Cancel application</Button>}
          {error && <Alert color="red">{error}</Alert>}
        </Group>
      )}

      {app && (
        <Accordion variant="contained">
          <Accordion.Item value="h">
            <Accordion.Control><Text size="sm">History</Text></Accordion.Control>
            <Accordion.Panel><FinanceHistory applicationId={app.id} version={version} /></Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      )}
    </Stack>
  );
}

import {
  Accordion, Alert, Anchor, Badge, Button, Card, Checkbox, Group, Loader, Stack, Table, Text, Textarea, Title,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { DocumentList } from '../../components/documents/DocumentList';
import { CustomerFinance } from '../../components/finance/CustomerFinance';
import type { ConsentText } from '../../components/inquiry/InquiryForm';
import { AssumptionList, ScenarioTable } from '../../components/proposals/ScenarioTable';
import {
  CUSTOMER_CASE_STATUS_LABEL, PROPOSAL_STATUS_COLOR, type Proposal,
} from '../../components/proposals/types';
import { supabase } from '../../lib/supabase';

interface MyCase {
  id: string;
  status: string;
  case_number: string | null;
  entity_name: string;
  address: string | null;
  municipality: string | null;
  unit_name: string | null;
  partner_name: string | null;
  partner_email: string | null;
}

interface MyConsent { id: string; given_at: string; consent_texts: { consent_type: string; version: number; body: string } | null }

const CONSENT_LABEL: Record<string, string> = {
  data_processing: 'Use of my details', proposal_acceptance: 'Proposal acceptance', finance_application: 'Financing application',
};

/** The current proposal: choose an option and accept, or decline. */
function Respond({ p, onDone }: { p: Proposal; onDone: () => void }) {
  const [choice, setChoice] = useState<string | null>(p.scenarios.length === 1 ? p.scenarios[0].key : null);
  const [consent, setConsent] = useState<ConsentText | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.rpc('get_consent_text', { p_type: 'proposal_acceptance' }).then(({ data }) => setConsent((data as ConsentText | null) ?? null));
  }, []);

  const answer = async (accept: boolean) => {
    if (!accept && !window.confirm('Decline this proposal? Your partner will contact you about a new one.')) return;
    setBusy(accept ? 'accept' : 'decline'); setError(null);
    const { error: e } = await supabase.rpc('respond_to_proposal', {
      p_id: p.id, p_accept: accept, p_scenario_key: accept ? choice : null,
      p_consent_text_id: accept ? consent?.id : null, p_note: note || null,
    });
    setBusy(null);
    if (e) setError(e.message); else onDone();
  };

  return (
    <Stack gap="sm">
      <Text size="sm">Choose the option you want:</Text>
      <ScenarioTable scenarios={p.scenarios} assumptions={p.assumptions} selected={choice} onSelect={setChoice} />
      <Accordion variant="contained">
        <Accordion.Item value="a">
          <Accordion.Control><Text size="sm">How this was calculated</Text></Accordion.Control>
          <Accordion.Panel><AssumptionList a={p.assumptions} /></Accordion.Panel>
        </Accordion.Item>
      </Accordion>
      {p.note && <Text size="sm">Note from your partner: {p.note}</Text>}
      <Textarea label="Message to your partner (optional)" autosize minRows={1} maxLength={2000}
        value={note} onChange={(e) => setNote(e.currentTarget.value)} />
      {consent && (
        <Checkbox checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)}
          label={<Text size="sm">{consent.body}</Text>} />
      )}
      {error && <Alert color="red">{error}</Alert>}
      <Group>
        <Button onClick={() => answer(true)} loading={busy === 'accept'} disabled={!choice || !agreed || !consent}>
          Accept the chosen option
        </Button>
        <Button variant="default" onClick={() => answer(false)} loading={busy === 'decline'}>Decline</Button>
      </Group>
      <Text size="xs" c="dimmed">
        Accepting records your consent (text version, time and account). It is not a legal signature.
      </Text>
    </Stack>
  );
}

export function CustomerCasePage() {
  const { id = '' } = useParams();
  const [c, setC] = useState<MyCase | null | undefined>(undefined);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [consents, setConsents] = useState<MyConsent[]>([]);
  const [docVersion, setDocVersion] = useState(0);

  const load = useCallback(async () => {
    const [mine, props, cons] = await Promise.all([
      supabase.rpc('my_cases'),
      // RLS: only this customer's proposals, and never drafts
      supabase.from('proposal_overview').select('*').eq('customer_case_id', id).order('version', { ascending: false }),
      supabase.from('consents').select('id, given_at, consent_texts(consent_type, version, body)')
        .eq('customer_case_id', id).order('given_at', { ascending: false }),
    ]);
    setC(((mine.data as MyCase[] | null) ?? []).find((r) => r.id === id) ?? null);
    setProposals((props.data as Proposal[] | null) ?? []);
    setConsents((cons.data as unknown as MyConsent[] | null) ?? []);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  if (c === undefined) return <Loader />;
  if (c === null) return <Alert color="red">Case not found. <Anchor component={Link} to="/customer">Back to my cases</Anchor></Alert>;

  const current = proposals.find((p) => p.status === 'sent' || p.status === 'accepted');
  const earlier = proposals.filter((p) => p !== current);

  return (
    <Stack>
      <Anchor component={Link} to="/customer" size="sm">← My cases</Anchor>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>{c.unit_name}</Title>
          <Text>{c.entity_name}</Text>
          <Text size="sm" c="dimmed">{[c.address, c.municipality].filter(Boolean).join(', ')} · {c.case_number}</Text>
        </div>
        <Badge size="lg" variant="light">{CUSTOMER_CASE_STATUS_LABEL[c.status] ?? c.status}</Badge>
      </Group>

      <Card withBorder>
        <Title order={4} mb="sm">Your proposal</Title>
        {!current ? (
          <Text size="sm" c="dimmed">
            {c.partner_name ?? 'Your partner'} is preparing your personal proposal. You will find it here.
            {c.partner_email && <> Questions? <Anchor href={`mailto:${c.partner_email}`} size="sm">{c.partner_email}</Anchor></>}
          </Text>
        ) : current.status === 'accepted' ? (
          <Stack gap="xs">
            <Alert color="green">
              You accepted proposal v{current.version}
              {current.responded_at ? ` on ${new Date(current.responded_at).toLocaleDateString()}` : ''}. The next step is financing.
            </Alert>
            <ScenarioTable scenarios={current.scenarios} assumptions={current.assumptions} accepted={current.accepted_scenario} />
          </Stack>
        ) : (
          <Stack gap="xs">
            <Group gap="xs">
              <Text size="sm" fw={600}>Version {current.version}</Text>
              {current.sent_at && <Text size="sm" c="dimmed">sent {new Date(current.sent_at).toLocaleDateString()}</Text>}
            </Group>
            <Respond p={current} onDone={load} />
          </Stack>
        )}
      </Card>

      {earlier.length > 0 && (
        <Card withBorder>
          <Title order={4} mb="sm">Earlier versions</Title>
          <Accordion variant="separated">
            {earlier.map((p) => (
              <Accordion.Item key={p.id} value={p.id}>
                <Accordion.Control>
                  <Group gap="xs">
                    <Text size="sm" fw={600}>v{p.version}</Text>
                    <Badge size="sm" color={PROPOSAL_STATUS_COLOR[p.status]}>{p.status === 'superseded' ? 'replaced' : p.status}</Badge>
                    {p.sent_at && <Text size="sm" c="dimmed">{new Date(p.sent_at).toLocaleDateString()}</Text>}
                  </Group>
                </Accordion.Control>
                <Accordion.Panel><ScenarioTable scenarios={p.scenarios} assumptions={p.assumptions} /></Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        </Card>
      )}

      <Card withBorder>
        <Title order={4} mb="sm">Financing</Title>
        <CustomerFinance customerCaseId={c.id} docVersion={docVersion} />
      </Card>

      <Card withBorder>
        <Title order={4} mb="xs">Documents</Title>
        <Text size="xs" c="dimmed" mb="sm">Only you, your partner and the platform admin can see these.</Text>
        <DocumentList customerCaseId={c.id} onChanged={() => { setDocVersion((v) => v + 1); load(); }} />
      </Card>

      <Card withBorder>
        <Title order={4} mb="sm">My consents</Title>
        {consents.length === 0 ? <Text size="sm" c="dimmed">None yet.</Text> : (
          <Table>
            <Table.Tbody>
              {consents.map((k) => (
                <Table.Tr key={k.id}>
                  <Table.Td><Text size="sm">{CONSENT_LABEL[k.consent_texts?.consent_type ?? ''] ?? k.consent_texts?.consent_type}</Text></Table.Td>
                  <Table.Td><Text size="xs" c="dimmed">text version {k.consent_texts?.version}</Text></Table.Td>
                  <Table.Td><Text size="xs" c="dimmed">{new Date(k.given_at).toLocaleString()}</Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Card>
    </Stack>
  );
}

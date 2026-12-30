import {
  Alert, Anchor, Button, Card, Center, Checkbox, Container, Loader, PasswordInput, Radio, Stack, Text,
  TextInput, Title,
} from '@mantine/core';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import type { ConsentText } from '../../components/inquiry/InquiryForm';
import { supabase } from '../../lib/supabase';

interface CaseInfo { case_number: string; slug: string; name?: string; municipality?: string | null; consent: ConsentText | null }
interface Unit { id: string; name: string; external_ref: string; taken: boolean; mine: boolean }

/** Step 1 for a visitor without an account: sign up. */
function SignUp({ slug }: { slug: string }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkEmail, setCheckEmail] = useState(false);
  const next = `/register?case=${encodeURIComponent(slug)}`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const { data, error: err } = await supabase.auth.signUp({
      email, password,
      options: {
        data: { full_name: fullName, phone },
        emailRedirectTo: `${window.location.origin}${next}`,
      },
    });
    setBusy(false);
    if (err) setError(err.message);
    else if (!data.session) setCheckEmail(true); // the project asks for email confirmation first
  };

  if (checkEmail) {
    return (
      <Alert color="blue" title="Check your email">
        We sent a confirmation link to {email}. Open it to continue with your registration.
      </Alert>
    );
  }

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <Text size="sm">Create your account. You will then choose your unit.</Text>
        <TextInput label="Full name" required value={fullName} onChange={(e) => setFullName(e.currentTarget.value)} maxLength={200} />
        <TextInput label="Email" type="email" required value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
        <TextInput label="Phone" value={phone} onChange={(e) => setPhone(e.currentTarget.value)} maxLength={40} />
        <PasswordInput label="Password" description="At least 8 characters" required minLength={8}
          value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
        {error && <Alert color="red">{error}</Alert>}
        <Button type="submit" loading={busy}>Create account</Button>
        <Text size="sm">
          Already have an account? <Anchor component={Link} to={`/login?next=${encodeURIComponent(next)}`}>Sign in</Anchor>
        </Text>
      </Stack>
    </form>
  );
}

/** Step 2 for a signed-in customer: choose the unit and accept the consent. */
function ChooseUnit({ slug, consent }: { slug: string; consent: ConsentText | null }) {
  const navigate = useNavigate();
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [unit, setUnit] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.rpc('get_case_units', { p_slug: slug }).then(({ data, error: err }) => {
      if (err) setError(err.message);
      setUnits((data as Unit[] | null) ?? []);
    });
  }, [slug]);

  const submit = async () => {
    if (!unit || !consent) return;
    setBusy(true); setError(null);
    const { error: err } = await supabase.rpc('register_customer_case', {
      p_slug: slug, p_subunit_id: unit, p_consent_text_id: consent.id,
    });
    setBusy(false);
    if (err) setError(err.message);
    else navigate('/customer');
  };

  if (units === null) return <Loader />;
  if (units.length === 0) return <Alert color="orange">This building has no units to register yet.</Alert>;

  return (
    <Stack gap="sm">
      <Radio.Group label="Which unit is yours?" value={unit} onChange={setUnit}>
        <Stack gap={6} mt={6}>
          {units.map((u) => (
            <Radio key={u.id} value={u.id} disabled={u.taken}
              label={`${u.name}${u.mine ? ' (already yours)' : u.taken ? ' (no more registrations possible)' : ''}`} />
          ))}
        </Stack>
      </Radio.Group>
      {consent && (
        <Checkbox checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)}
          label={<Text size="sm">{consent.body}</Text>} />
      )}
      {error && <Alert color="red">{error}</Alert>}
      <Button onClick={submit} loading={busy} disabled={!unit || !agreed}>Start my personal case</Button>
    </Stack>
  );
}

/** Registration from a case page: /register?case=<slug>. Public. */
export function RegisterPage() {
  const [params] = useSearchParams();
  const slug = params.get('case') ?? '';
  const { session, profile, loading, signOut } = useAuth();
  const [info, setInfo] = useState<CaseInfo | null | undefined>(undefined);

  useEffect(() => {
    supabase.rpc('get_public_case', { p_slug: slug }).then(({ data }) => setInfo((data as CaseInfo | null) ?? null));
  }, [slug]);

  if (info === undefined || loading) return <Center h="100vh"><Loader /></Center>;
  if (info === null) {
    return (
      <Container size="sm" py="xl">
        <Alert color="red" title="Case not found">Open this page from the link or QR code of your building.</Alert>
      </Container>
    );
  }

  return (
    <Container size="sm" py="xl">
      <Stack>
        <div>
          <Text c="dimmed" size="sm">{info.case_number}</Text>
          <Title order={2}>Your personal case{info.name ? ` at ${info.name}` : ''}</Title>
          {info.municipality && <Text c="dimmed">{info.municipality}</Text>}
        </div>
        <Card withBorder>
          {!session ? <SignUp slug={slug} /> : profile?.role !== 'customer' ? (
            <Alert color="orange" title={`Signed in as ${profile?.role ?? 'another account'}`}>
              Only a customer account can register a unit.{' '}
              <Anchor component="button" onClick={signOut}>Sign out</Anchor> to create one.
            </Alert>
          ) : <ChooseUnit slug={slug} consent={info.consent} />}
        </Card>
      </Stack>
    </Container>
  );
}

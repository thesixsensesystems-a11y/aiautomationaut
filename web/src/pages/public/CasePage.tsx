import { Alert, Button, Card, Center, Container, Group, Image, Loader, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { InquiryForm, type ConsentText } from '../../components/inquiry/InquiryForm';
import { qrUrl, supabase } from '../../lib/supabase';

interface PublicCase {
  case_number: string;
  slug: string;
  qr_path: string | null;
  consent: ConsentText | null;
  // only the fields in the public_case_fields setting are present
  name?: string;
  address?: string | null;
  municipality?: string | null;
  region_name?: string | null;
  subunit_count?: number;
  score?: number | null;
  is_opportunity?: boolean | null;
  partner_name?: string | null;
}

const LABELS: [keyof PublicCase, string][] = [
  ['name', 'Name'],
  ['address', 'Address'],
  ['municipality', 'Municipality'],
  ['region_name', 'Region'],
  ['subunit_count', 'Units'],
  ['score', 'Opportunity score'],
  ['partner_name', 'Your partner'],
];

/** The page a QR code opens. Public: no sign-in. */
export function CasePage() {
  const { slug } = useParams();
  const [data, setData] = useState<PublicCase | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.rpc('get_public_case', { p_slug: slug ?? '' }).then(({ data: row, error: rpcError }) => {
      if (rpcError) setError(rpcError.message);
      setData((row as PublicCase | null) ?? null);
    });
  }, [slug]);

  if (data === undefined) return <Center h="100vh"><Loader /></Center>;
  if (error || data === null) {
    return (
      <Container size="sm" py="xl">
        <Alert color="red" title="Case not found">{error ?? 'This page does not exist or is no longer available.'}</Alert>
      </Container>
    );
  }

  const rows = LABELS.filter(([key]) => data[key] !== undefined && data[key] !== null);

  return (
    <Container size="sm" py="xl">
      <Stack>
        <Group justify="space-between" align="flex-start">
          <div>
            <Text c="dimmed" size="sm">{data.case_number}</Text>
            <Title order={2}>{data.name ?? 'Your digital case'}</Title>
          </div>
          {data.qr_path && <Image src={qrUrl(data.qr_path)} w={96} h={96} alt="QR code of this page" />}
        </Group>
        {rows.length > 0 && (
          <Card withBorder>
            <Table>
              <Table.Tbody>
                {rows.map(([key, label]) => (
                  <Table.Tr key={key}>
                    <Table.Th w={180}>{label}</Table.Th>
                    <Table.Td>{String(data[key])}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Card>
        )}
        <Card withBorder>
          <Group justify="space-between">
            <div>
              <Title order={4}>Do you live or work here?</Title>
              <Text size="sm" c="dimmed">Create an account for your own unit and get a personal proposal.</Text>
            </div>
            <Button component={Link} to={`/register?case=${encodeURIComponent(data.slug)}`}>Start my personal case</Button>
          </Group>
        </Card>
        <Card withBorder>
          <Title order={4} mb="sm">Interested? Send us your details</Title>
          <InquiryForm caseSlug={data.slug} consent={data.consent} />
        </Card>
      </Stack>
    </Container>
  );
}

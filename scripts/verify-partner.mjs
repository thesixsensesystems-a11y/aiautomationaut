// Day 6 acceptance check for the partner portal: every one of the 30 partners
// sees only its own data, partners can change only the status of their own
// rows, every change is recorded, and handling an inquiry closes its
// follow-up. Test rows get a unique prefix and are removed afterwards.
//
//   npm run verify:partner          (needs `npm run seed` first)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `vp${Date.now()}-`;
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const newClient = () => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const signIn = async (email) => {
  const c = newClient();
  const { data, error } = await c.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  c.userId = data.user.id;
  return c;
};

const regionInfo = async (code) => (await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng,
         p.id as partner_id, p.email as partner_email
    from regions r join partners p on p.region_id = r.id and p.active
   where r.code = ${code} order by p.created_at limit 1`)[0];
const r01 = await regionInfo('R01');
const r05 = await regionInfo('R05');

const anon = newClient();
const [consent] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;
const submit = async (args) => {
  const { data, error } = await anon.rpc('submit_inquiry', { p_consent_text_id: consent.id, ...args });
  if (error) throw new Error(`submit_inquiry: ${error.message}`);
  return data.inquiry_id;
};
const one = async (table, id) => (await sql`select * from ${sql(table)} where id = ${id}`)[0];
const events = async (table, id) => sql`
  select * from status_events where record_table = ${table} and record_id = ${id} order by changed_at, id`;
const followUp = async (inquiryId) => sql`
  select * from tasks where related_table = 'inquiries' and related_id = ${inquiryId} order by created_at`;

try {
  // --- test data: an opportunity with a case in R01 and two inquiries -------
  const [hot] = await sql`
    insert into entities (external_ref, name, region_id, geom, attributes)
    values (${PREFIX + 'HOT'}, 'Test HOT', ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(${r01.lng}, ${r01.lat}), 4326), '{"building_year": 1950}')
    returning id`;
  await sql`insert into subunits (entity_id, external_ref, name, attributes)
    values (${hot.id}, '1', 'Unit 1', '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}')`;
  const [theCase] = await sql`select * from cases where entity_id = ${hot.id}`;
  check('test case created for the R01 partner', theCase?.partner_id === r01.partner_id);
  const inqA = await submit({ p_name: 'Visitor A', p_email: `${PREFIX}a@example.test`, p_case_slug: theCase.public_slug });
  const inqB = await submit({ p_name: 'Visitor B', p_email: `${PREFIX}b@example.test`, p_lat: r01.lat, p_lng: r01.lng });

  // --- 1. every partner sees only its own data -------------------------------
  const partners = await sql`select p.id, p.email, p.region_id from partners p where p.active order by p.email`;
  check('30 active partners', partners.length === 30, String(partners.length));
  const leaks = [];
  for (const p of partners) {
    const c = await signIn(p.email);
    const [summary, ents, cs, inq, tk, ev] = await Promise.all([
      c.from('partner_summary').select('partner_id'),
      c.from('entities').select('region_id').limit(2000),
      c.from('cases').select('partner_id').limit(2000),
      c.from('inquiries').select('partner_id'),
      c.from('tasks').select('partner_id'),
      c.from('status_events').select('partner_id'),
    ]);
    const bad = [];
    if (summary.data?.length !== 1 || summary.data[0].partner_id !== p.id) bad.push('summary');
    if (ents.data?.some((e) => e.region_id !== p.region_id)) bad.push('entities');
    for (const [name, res] of [['cases', cs], ['inquiries', inq], ['tasks', tk], ['events', ev]]) {
      if (res.error || res.data.some((r) => r.partner_id !== p.id)) bad.push(name);
    }
    if (bad.length) leaks.push(`${p.email}: ${bad.join(',')}`);
    await c.auth.signOut();
  }
  check('each of the 30 partners sees only its own region, cases, inquiries, tasks and history',
    leaks.length === 0, leaks.join('; '));

  const p01 = await signIn(r01.partner_email);
  const p05 = await signIn(r05.partner_email);
  const admin = await signIn('admin@example.test');
  const customer = await signIn('customer1@example.test');

  // --- 2. status change with a note, and the follow-up ----------------------
  const { error: e1 } = await p01.rpc('update_inquiry_status', { p_id: inqA, p_status: 'contacted', p_note: 'Called, visit planned' });
  check('the partner marks its inquiry contacted', !e1 && (await one('inquiries', inqA)).status === 'contacted', e1?.message);
  const evA = await events('inquiries', inqA);
  const last = evA.at(-1);
  check('the change is recorded with the note and who made it',
    last?.old_status === 'assigned' && last.new_status === 'contacted' && last.note === 'Called, visit planned'
      && last.changed_by === p01.userId && last.partner_id === r01.partner_id, JSON.stringify(last));
  const tasksA = await followUp(inqA);
  check('the follow-up task closes automatically', tasksA.length === 1 && tasksA[0].status === 'done', JSON.stringify(tasksA.map((t) => t.status)));
  const taskEv = await events('tasks', tasksA[0]?.id ?? null);
  check('… and that is recorded too', taskEv.at(-1)?.new_status === 'done' && /Automatic/.test(taskEv.at(-1)?.note ?? ''));
  check('the case moves from new to contacted', (await one('cases', theCase.id)).status === 'contacted');
  await p01.rpc('update_inquiry_status', { p_id: inqA, p_status: 'converted' });
  check('a converted inquiry moves the case to in progress', (await one('cases', theCase.id)).status === 'in_progress');

  // --- 3. the guard: only the status --------------------------------------------
  const { error: gEmail } = await p01.from('inquiries').update({ email: 'changed@example.test' }).eq('id', inqB);
  check('a partner cannot change an inquiry\'s details', !!gEmail && (await one('inquiries', inqB)).email === `${PREFIX}b@example.test`);
  const { error: gPartner } = await p01.from('inquiries').update({ partner_id: r05.partner_id }).eq('id', inqB);
  check('a partner cannot hand an inquiry to someone else', !!gPartner && (await one('inquiries', inqB)).partner_id === r01.partner_id);
  const { error: gSlug } = await p01.from('cases').update({ public_slug: 'mine' }).eq('id', theCase.id);
  check('a partner cannot change a case\'s page address', !!gSlug);
  const { error: gNew } = await p01.rpc('update_inquiry_status', { p_id: inqB, p_status: 'new' });
  check('an inquiry cannot go back to new', !!gNew);
  const [taskB] = await followUp(inqB);
  const { error: gCancel } = await p01.rpc('update_task_status', { p_id: taskB.id, p_status: 'cancelled' });
  check('a partner cannot cancel a task', !!gCancel && (await one('tasks', taskB.id)).status === 'open');
  const { error: plainStatus } = await p01.from('cases').update({ status: 'won' }).eq('id', theCase.id);
  check('a status change through the plain table API works and is recorded',
    !plainStatus && (await one('cases', theCase.id)).status === 'won' && (await events('cases', theCase.id)).at(-1)?.new_status === 'won',
    plainStatus?.message);

  // --- 4. other partners -----------------------------------------------------------
  const { error: oStatus } = await p05.rpc('update_inquiry_status', { p_id: inqB, p_status: 'rejected' });
  check('another partner cannot change it', !!oStatus && (await one('inquiries', inqB)).status === 'assigned');
  const { error: oNote } = await p05.rpc('add_note', { p_table: 'inquiries', p_id: inqB, p_note: 'snooping' });
  check('… nor add a note to it', !!oNote);
  const { error: myNote } = await p01.rpc('add_note', { p_table: 'inquiries', p_id: inqB, p_note: 'No answer, try tomorrow' });
  const evB = await events('inquiries', inqB);
  check('the partner adds a note without changing the status',
    !myNote && evB.at(-1)?.note === 'No answer, try tomorrow' && evB.at(-1).old_status === evB.at(-1).new_status, myNote?.message);
  const { data: seenBy05 } = await p05.from('status_events').select('id').eq('record_id', inqB);
  check('another partner cannot read its history', seenBy05?.length === 0);

  // --- 5. admin reassignment -----------------------------------------------------
  const { error: pReassign } = await p01.rpc('reassign_inquiry', { p_id: inqB, p_partner_id: r05.partner_id });
  check('a partner cannot reassign', !!pReassign);
  const { error: aReassign } = await admin.rpc('reassign_inquiry', { p_id: inqB, p_partner_id: r05.partner_id, p_note: 'Partner 01 on holiday' });
  const ib = await one('inquiries', inqB);
  const tb = await followUp(inqB);
  check('the admin reassigns the inquiry', !aReassign && ib.partner_id === r05.partner_id && ib.status === 'assigned', aReassign?.message);
  check('the old follow-up is cancelled and the new partner gets one',
    tb.length === 2 && tb[0].status === 'cancelled' && tb[1].status === 'open' && tb[1].partner_id === r05.partner_id,
    JSON.stringify(tb.map((t) => [t.status, t.partner_id === r05.partner_id])));
  check('the reassignment is recorded with its reason',
    /Partner 01 on holiday/.test((await events('inquiries', inqB)).at(-1)?.note ?? '')
      && /Partner:/.test((await events('inquiries', inqB)).at(-1)?.note ?? ''));
  const { data: now01 } = await p01.from('inquiry_overview').select('id').eq('id', inqB);
  const { data: now05 } = await p05.from('inquiry_overview').select('id').eq('id', inqB);
  check('the new partner sees it, the old one no longer does', now05?.length === 1 && now01?.length === 0);

  // --- 6. screens ----------------------------------------------------------------
  await sql`update tasks set due_at = now() - interval '1 hour' where id = ${tb[1].id}`;
  const { data: overdue } = await p05.from('task_overview').select('overdue, related_label').eq('id', tb[1].id).single();
  check('an open task past its due date shows as overdue', overdue?.overdue === true && overdue.related_label === 'Visitor B');
  const { data: s05 } = await p05.from('partner_summary').select('overdue_tasks, open_inquiries').single();
  check('the partner summary counts it', s05?.overdue_tasks >= 1 && s05.open_inquiries >= 1, JSON.stringify(s05));
  const { data: allSummary } = await admin.from('partner_summary').select('partner_id');
  check('the admin sees all 30 partners', allSummary?.length === 30);
  const views = ['partner_summary', 'task_overview', 'status_events'];
  const custSees = await Promise.all(views.map((v) => customer.from(v).select('*').limit(1)));
  const anonSees = await Promise.all(views.map((v) => anon.from(v).select('*').limit(1)));
  check('a customer and a visitor see none of it',
    custSees.every((r) => !r.data?.length) && anonSees.every((r) => !r.data?.length));
} finally {
  const inq = await sql`select id from inquiries where email like ${PREFIX + '%'}`;
  const inqIds = inq.map((r) => r.id);
  const cases = await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${PREFIX + '%'}`;
  const caseIds = cases.map((r) => r.id);
  const taskIds = inqIds.length ? (await sql`select id from tasks where related_table = 'inquiries' and related_id = any(${inqIds})`).map((r) => r.id) : [];
  const recordIds = [...inqIds, ...caseIds, ...taskIds];
  if (recordIds.length) await sql`delete from status_events where record_id = any(${recordIds})`;
  if (taskIds.length) await sql`delete from tasks where id = any(${taskIds})`;
  if (inqIds.length) {
    await sql`delete from automation_runs where automation = 'AUT-04' and event_key = any(${inqIds.map((id) => `inquiry:${id}`)})`;
    await sql`delete from inquiries where id = any(${inqIds})`;
  }
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);

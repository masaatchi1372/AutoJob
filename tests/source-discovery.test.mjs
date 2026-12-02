import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkspaceDatabase} from '../app/workspaces/database.mjs';
import {AutomationStore} from '../app/automation/store.mjs';
import {WebTasks} from '../app/automation/web-template.mjs';
import {automationTemplate, planInput} from '../app/templates/catalog.mjs';
import {scopedAutomationTools} from '../app/automation/tools.mjs';
import {automationPrompt} from '../app/automation/prompts.mjs';
import {
  COUNTRIES,
  countryLabel,
  parseCountries,
  targetCountries,
  countriesNeedingDiscovery,
  DISCOVERY_OPERATION,
  DISCOVERY_PER_COUNTRY,
  DISCOVERY_REFRESH_MS,
} from '../app/sources/discovery.mjs';

const settle = () => new Promise((resolve) => setImmediate(resolve));

// closing: extra teardown that must run before the database closes.
function store(t, now = () => 1_790_000_000_000, closing = []) {
  const core = new WorkspaceDatabase(':memory:');
  t.after(async () => {
    for (const close of closing) await close();
    core.close();
  });
  return new AutomationStore(core, {now});
}
const workspace = (db, criteria, sources = ['https://www.linkedin.com/jobs/']) =>
  db.create('job-search', {goal: 'Backend engineer roles', criteria, sources});

test('country lists take names or codes and save codes', () => {
  assert.deepEqual(parseCountries('se, es;de / SE'), ['SE', 'ES', 'DE']);
  assert.deepEqual(parseCountries('Sweden, Spain and the Netherlands'), ['SE', 'ES', 'NL']);
  assert.deepEqual(parseCountries('UK; Türkiye / usa'), ['GB', 'TR', 'US']);
  assert.deepEqual(parseCountries('Bosnia and Herzegovina, Trinidad & Tobago'), ['BA', 'TT']);
  assert.deepEqual(parseCountries('SE ES'), ['SE', 'ES']);
  assert.deepEqual(parseCountries(''), []);
  assert.throws(() => parseCountries('Narnia, Sweden'), /not a country: Narnia/);
  assert.throws(() => parseCountries('Berlin (residence)'), /not a country/);
  assert.equal(countryLabel('SE'), '🇸🇪 Sweden');
  assert.ok(COUNTRIES.length > 240 && COUNTRIES.every((c) => c.flag && c.name !== c.code));
  assert.deepEqual(targetCountries({country: 'de', other_countries: 'SE, DE, ES'}), [
    'DE',
    'SE',
    'ES',
  ]);
  assert.deepEqual(
    targetCountries({country: 'Berlin (residence)', other_countries: 'SE'}),
    ['SE'],
    'invalid saved text counts as no country',
  );
});

test('the profile saves picked or written countries as codes', () => {
  const template = automationTemplate('job-search');
  const plan = planInput(template, {
    criteria: {country: 'Germany', other_countries: 'Sweden, spain'},
  });
  assert.equal(plan.criteria.country, 'DE');
  assert.equal(plan.criteria.other_countries, 'SE, ES');
  assert.throws(
    () => planInput(template, {criteria: {other_countries: 'Sweden and Narnia'}}),
    /Further target countries: .*not a country: Narnia/,
  );
  assert.throws(
    () => planInput(template, {criteria: {country: 'Germany, Sweden'}}),
    /Target country: one country/,
  );
  assert.equal(
    planInput(template, {criteria: {country: 'Berlin area'}}, {criteria: {country: 'Berlin area'}})
      .criteria.country,
    'Berlin area',
    'an unchanged value saved before the picker stays',
  );
});

test('discovery is due for countries without a finished, recent discovery', () => {
  const now = 1_790_000_000_000,
    a = {
      criteria: {country: 'DE', other_countries: 'SE, ES, FR, PL'},
      sourceDiscovery: {
        DE: {status: 'done', at: now - 1000},
        SE: {status: 'done', at: now - DISCOVERY_REFRESH_MS - 1},
        ES: {status: 'running', at: now},
        FR: {status: 'failed', at: now - 1000},
      },
    };
  assert.deepEqual(countriesNeedingDiscovery(a, now), ['SE', 'ES', 'PL']);
  assert.deepEqual(
    countriesNeedingDiscovery(a, now, new Set(['ES', 'PL'])),
    ['SE'],
    'a queued or running task is not due again',
  );
});

test('the catalog ranks boards for every target country first', (t) => {
  const db = store(t),
    a = workspace(db, {country: 'DE', other_countries: 'SE'});
  const indeed = db.sourceCatalog(a.id).find((g) => g.name === 'Indeed');
  assert.deepEqual(
    indeed.choices
      .slice(0, 2)
      .map((c) => c.countries[0])
      .sort(),
    ['DE', 'SE'],
  );
});

test('catalog boards are added for a target country once', (t) => {
  const db = store(t),
    a = workspace(db, {country: 'DE', other_countries: 'SE'});
  const added = db.addCatalogSources(a.id, 'SE');
  assert.ok(added.includes('https://se.indeed.com/'));
  assert.deepEqual(db.addCatalogSources(a.id, 'SE'), [], 'nothing is added twice');
});

test('a discovered board is added at once, tagged and left for its trial', (t) => {
  const db = store(t),
    a = workspace(db, {country: 'DE', other_countries: 'SE'});
  const result = db.addDiscoveredSource(a.id, 'run-1', {
    url: 'https://arbetsformedlingen.example/platsbanken',
    name: 'Platsbanken',
    country: 'se',
    reason: 'Public employment service listing most Swedish vacancies.',
  });
  assert.equal(result.added, true);
  const saved = db.get(a.id),
    source = db.sources(a.id).find((s) => s.url === result.url);
  assert.equal(source.name, 'Platsbanken');
  assert.equal(source.discoveredFor, 'SE');
  assert.match(source.discoveryNote, /employment service/);
  assert.equal(source.trialReady, false, 'the first round is a trial');
  assert.deepEqual(saved.sourceDiscovery.SE.found, [result.url]);
  const again = db.addDiscoveredSource(a.id, 'run-1', {
    url: 'https://arbetsformedlingen.example/other-path',
    name: 'Platsbanken',
    country: 'SE',
    reason: 'same site',
  });
  assert.equal(again.added, false, 'one site is one source');
  assert.throws(
    () =>
      db.addDiscoveredSource(a.id, 'run-1', {
        url: 'https://jobs.example.fr/',
        name: 'x',
        country: 'FR',
        reason: '',
      }),
    /FR is not a target country/,
  );
  for (let i = 1; i < DISCOVERY_PER_COUNTRY; i++)
    db.addDiscoveredSource(a.id, 'run-1', {
      url: `https://board${i}.example.se/`,
      name: 'Board ' + i,
      country: 'SE',
      reason: '',
    });
  assert.throws(
    () =>
      db.addDiscoveredSource(a.id, 'run-1', {
        url: 'https://one-too-many.example.se/',
        name: 'x',
        country: 'SE',
        reason: '',
      }),
    /At most 5 boards/,
  );
});

test('a discovery run sees only research tools and its own prompt', () => {
  const template = automationTemplate('job-search'),
    run = {kind: 'run', operation: DISCOVERY_OPERATION, country: 'SE', taskId: 't'},
    names = scopedAutomationTools({run, template, collecting: false}).map((t) => t.name);
  assert.ok(names.includes('research_automation_source'));
  assert.ok(names.includes('add_discovered_source'));
  assert.ok(names.includes('finish_automation_run'));
  assert.equal(names.includes('save_automation_plan'), false);
  assert.equal(names.includes('record_automation_result'), false);
  const scan = scopedAutomationTools({
    run: {kind: 'run', sourceUrl: 'https://x.example/', taskId: 't'},
    template,
    collecting: false,
  }).map((t) => t.name);
  assert.equal(scan.includes('add_discovered_source'), false);
  assert.equal(scan.includes('research_automation_source'), false);
  assert.match(automationPrompt(run), /source discovery task for Sweden \(SE\)/);
});

test('discovery tasks run on idle workers beside source work, two at most', async (t) => {
  let now = 1_790_000_000_000;
  const closing = [],
    db = store(t, () => now, closing),
    a = workspace(db, {
      preferences: 'Backend engineer',
      country: 'DE',
      other_countries: 'SE, ES, PL',
    });
  db.review(a.id);
  db.enable(a.id);
  for (let i = 0; i < 3; i++) db.store.workspaces.workers.add(a.id);
  const launches = [],
    runtime = new WebTasks(db, {
      now: () => now,
      browserReady: () => true,
      launch: async (run) => {
        launches.push(run);
        return {close: async () => {}};
      },
    });
  closing.push(() => runtime.close());
  await runtime.tick();
  await settle();
  const discovery = launches.filter((r) => r.operation === DISCOVERY_OPERATION);
  assert.equal(discovery.length, 2, 'at most two discovery tasks at once');
  assert.ok(
    launches.some((r) => r.sourceUrl),
    'source work starts in the same tick',
  );
  const queued = db.store.workspaces.tasks
    .list(a.id, {states: ['pending']})
    .filter((task) => task.operation === DISCOVERY_OPERATION);
  assert.equal(discovery.length + queued.length, 4, 'one task per target country');
  const saved = db.get(a.id);
  assert.ok(
    saved.sources.includes('https://se.indeed.com/'),
    'the ready boards of each country are added first',
  );
  assert.deepEqual(
    Object.values(saved.sourceDiscovery)
      .map((s) => s.status)
      .sort(),
    ['queued', 'queued', 'running', 'running'],
  );
  // Finishing a discovery records it and frees its worker for the next country.
  const [first] = discovery;
  runtime.report(a.id, first.id, 'completed', 'Added 2 boards');
  await runtime.finish(a.id, 'completed', 'Added 2 boards', first.workerId);
  assert.equal(db.get(a.id).sourceDiscovery[first.country].status, 'done');
  await runtime.tick();
  await settle();
  assert.equal(
    launches.filter((r) => r.operation === DISCOVERY_OPERATION).length,
    3,
    'the next country starts',
  );
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig } from './build-config.ts';
import { createAnalytics, uuidv7 } from './index.ts';

test('no production site token on a preview; explicit blank overrides disable release defaults', () => {
  globalThis.location = { origin: 'https://preview.example' };
  assert.deepEqual(buildConfig('site', { PROD: true }), {});
  assert.deepEqual(buildConfig('manager', { PROD: false }), {});
  globalThis.location.origin = 'https://hypergate.app';
  assert.equal(buildConfig('site', { PROD: true }).host, 'https://us.i.posthog.com');
  assert.equal(buildConfig('manager', { PROD: true, VITE_HYPERGATE_POSTHOG_KEY: '' }).host, undefined);
});

test('only known labels under current consent leave the device; withdrawal rotates identity', () => {
  const values = new Map();
  globalThis.window = { crypto, location: { origin: 'https://hypergate.app', host: 'hypergate.app', pathname: '/docs/audit/', search: '?email=private', hash: '#private' }, localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) } };
  const calls = []; globalThis.fetch = async (...args) => { calls.push(args); };
  const config = {key:'phc_test',host:'https://us.i.posthog.com'};
  const a = createAnalytics('site', config);
  const manager = createAnalytics('manager', config);
  a.pageview('home'); assert.equal(calls.length, 0); assert.equal(values.size, 0);
  a.setConsent('granted'); a.pageview('private-path'); a.track('toString','home'); manager.track('view_opened','settings');
  assert.equal(calls.length, 0);
  a.pageleave('private-path'); a.pageleave('home'); assert.equal(calls.length,0);
  a.track('download_clicked','other'); assert.equal(calls.length,1);
  const [url, options] = calls[0]; const event = JSON.parse(options.body);
  assert.equal(url, `${config.host}/i/v0/e/`); assert.equal(options.referrerPolicy, 'no-referrer'); assert.equal(options.credentials,'omit');
  assert.equal(event.event, 'hypergate_site_download_clicked'); assert.equal(event.properties.value, 'other');
  assert.equal(event.properties.$process_person_profile,false); assert.equal(event.properties.$geoip_disable,true);
  a.setConsent('denied'); a.pageview('home'); a.pageleave('home'); assert.equal(calls.length,1); assert.equal(values.size,1);
  a.setConsent('granted'); a.pageview('home'); assert.notEqual(JSON.parse(calls[1][1].body).properties.distinct_id,event.properties.distinct_id);
});

test('a privacy signal after opt-in withdraws consent and drops the ID', () => {
  const values = new Map();
  globalThis.window = { crypto, location: { origin: 'https://hypergate.app', host: 'hypergate.app', pathname: '/docs/audit/', search: '?email=private', hash: '#private' }, localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) } };
  const a = createAnalytics('site', {key:'phc_test',host:'https://us.i.posthog.com'});
  a.setConsent('granted'); assert.equal(a.consent(), 'granted'); assert.equal(values.size, 2);
  Object.defineProperty(globalThis.navigator, 'globalPrivacyControl', { value: true, configurable: true });
  try {
    assert.equal(a.available(), false);
    assert.equal(a.consent(), 'denied'); assert.equal(values.size, 1);
  } finally { delete globalThis.navigator.globalPrivacyControl; }
  assert.equal(a.consent(), 'denied');
});

function browser(values = new Map()) {
  const calls = [];
  globalThis.window = { crypto, location: { origin: 'https://hypergate.app', host: 'hypergate.app', pathname: '/docs/audit/', search: '?email=private', hash: '#private' }, localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) } };
  globalThis.fetch = async (_url, options) => { calls.push(JSON.parse(options.body)); };
  return { values, calls, make: (scope = 'site') => createAnalytics(scope, {key:'phc_test',host:'https://us.i.posthog.com'}) };
}

test('a visit is a pageview and a pageleave in one session, with a clean address', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_798_000_000_000 });
  const { values, calls, make } = browser();
  const a = make(); a.setConsent('granted');
  a.pageview('docs'); t.mock.timers.tick(12_000); a.track('install_command_copied', 'shell'); a.pageleave('docs'); a.pageleave('docs');
  assert.deepEqual(calls.map(c => c.event), ['$pageview', 'hypergate_site_install_command_copied', '$pageleave']);
  const [view, copy, leave] = calls.map(c => c.properties);
  assert.equal(view.$current_url, 'https://hypergate.app/docs/audit/'); assert.equal(view.$pathname, '/docs/audit/'); assert.equal(view.$host, 'hypergate.app');
  assert.equal(leave.$session_id, view.$session_id); assert.equal(copy.$session_id, view.$session_id);
  assert.equal(leave.$prev_pageview_pathname, '/docs/audit/'); assert.equal(leave.$prev_pageview_duration, 12);
  assert.doesNotMatch(JSON.stringify(calls), /private/);
  assert.equal(make().consent(), 'granted');
  a.setConsent('denied'); assert.deepEqual([...values.values()], ['denied']);
});

test('session IDs are UUIDv7, stamped before the first event, and end after 30 idle minutes or 23 hours', (t) => {
  const start = 1_798_000_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  assert.match(uuidv7(start), /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const { calls, make } = browser(); const a = make(); a.setConsent('granted');
  const id = () => calls.at(-1).properties.$session_id;
  a.pageview('home'); const first = id();
  const stamp = parseInt(first.replaceAll('-', '').slice(0, 12), 16);
  assert.ok(stamp <= start && stamp > start - 3_600_000);
  t.mock.timers.tick(29 * 60_000); a.pageview('home'); assert.equal(id(), first);
  t.mock.timers.tick(31 * 60_000); const sent = calls.length;
  a.pageleave('home'); assert.equal(calls.length, sent, 'a leave after the visit ended is dropped');
  a.pageview('home'); const second = id(); assert.notEqual(second, first);
  for (let i = 0; i < 24 * 3; i++) { t.mock.timers.tick(20 * 60_000); a.track('install_command_copied', 'shell'); }
  assert.notEqual(id(), second, 'an active visit still ends before 24 hours');
});

test('a yes given before visits were recorded is asked again; a no stays a no', () => {
  const old = 'hypergate.analytics.site.v1';
  const yes = browser(new Map([[`${old}.choice`, 'granted'], [`${old}.id`, crypto.randomUUID()]]));
  assert.equal(yes.make().consent(), 'unset'); assert.equal(yes.values.size, 0);
  const no = browser(new Map([[`${old}.choice`, 'denied']]));
  assert.equal(no.make().consent(), 'denied'); assert.equal(no.values.size, 1);
});

test('the desktop Manager sends no session, address or page events', () => {
  const { calls, make } = browser(); const m = make('manager'); m.setConsent('granted');
  m.pageview('home'); m.pageleave('home'); m.track('view_opened', 'settings');
  assert.equal(calls.length, 1);
  assert.equal(Object.keys(calls[0].properties).some(k => /session|url|path|host/.test(k)), false);
});

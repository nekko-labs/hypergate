// Browser-only transport. No SDK, background queue, cookie, DOM inspection or daemon dependency.
const events: Record<'manager' | 'site', Record<string, readonly string[]>> = {
  site: {download_clicked: ['macos','windows','linux','other'], install_command_copied: ['shell']},
  manager: {manager_opened:['manager'], view_opened:['map','apps','agents','tools','people','analytics','settings'], feature_used:['server_added','server_started','server_stopped','server_restarted','agent_connected']},
};
type Choice = 'granted' | 'denied';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// PostHog's Web analytics page reads $pageview and $pageleave, grouped by a UUIDv7 $session_id.
const pages = ['home','releases','docs','terms','privacy'];
const IDLE_MS = 30 * 60_000;
// PostHog drops a session ID stamped after its first event, or over 24 hours before its last.
// Stamping it a minute early and stopping at 23 hours leaves room for a clock that runs fast.
const EARLY_MS = 60_000;
const MAX_MS = 23 * 3_600_000;
export function uuidv7(time: number): string {
  const hex = Math.max(0, Math.floor(time)).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7${window.crypto.randomUUID().slice(15)}`;
}
export function createAnalytics(scope: keyof typeof events, config: {key?:string; host?:string}) {
  // v2 on the site: visits and page addresses go beyond what a v1 yes agreed to, so ask again.
  const prefix = `hypergate.analytics.${scope}.${scope === 'site' ? 'v2' : 'v1'}`;
  const choiceKey = `${prefix}.choice`;
  const idKey = `${prefix}.id`;
  const sessionKey = `${prefix}.session`;
  let view: {session:string; pathname:string; at:number} | null = null;
  // A no to v1 still counts; a yes and its ID are dropped.
  function migrate() {
    if (scope !== 'site') return;
    const old = 'hypergate.analytics.site.v1';
    const choice = window.localStorage.getItem(`${old}.choice`);
    if (choice === null) return;
    if (choice === 'denied' && window.localStorage.getItem(choiceKey) === null) window.localStorage.setItem(choiceKey, 'denied');
    window.localStorage.removeItem(`${old}.choice`);
    window.localStorage.removeItem(`${old}.id`);
  }
  function forget() {
    view = null;
    window.localStorage.removeItem(idKey);
    if (scope === 'site') window.localStorage.removeItem(sessionKey);
  }
  function currentSession(): {id:string; start:number; last:number} | null {
    try {
      const s = JSON.parse(window.localStorage.getItem(sessionKey) ?? 'null');
      const now = Date.now();
      return s && uuidV7.test(s.id) && s.start <= now && now - s.start < MAX_MS && now - s.last < IDLE_MS ? s : null;
    } catch { return null; }
  }
  function touchSession(): string {
    const now = Date.now();
    const s = currentSession() ?? {id: uuidv7(now - EARLY_MS), start: now, last: now};
    window.localStorage.setItem(sessionKey, JSON.stringify({...s, last: now}));
    return s.id;
  }
  function available(): boolean {
    try {
      migrate();
      const nav = navigator as Navigator & {globalPrivacyControl?:boolean; msDoNotTrack?:string};
      if (nav.globalPrivacyControl || [nav.doNotTrack, nav.msDoNotTrack, (window as Window & {doNotTrack?:string}).doNotTrack].some(v => v === '1' || v === 'yes')) {
        // A privacy signal is a withdrawal: drop a saved grant and its ID so reporting can't resume later.
        if (window.localStorage.getItem(choiceKey) === 'granted') { forget(); window.localStorage.setItem(choiceKey, 'denied'); }
        return false;
      }
      return !!config.key?.match(/^phc_[a-zA-Z0-9]+$/) && ['https://us.i.posthog.com','https://eu.i.posthog.com'].includes(config.host ?? '') && !!window.crypto?.randomUUID && window.localStorage.getItem(choiceKey) !== undefined;
    } catch { return false; }
  }
  function consent(): Choice | 'unset' {
    try { migrate(); const v = window.localStorage.getItem(choiceKey); return v === 'granted' || v === 'denied' ? v : 'unset'; } catch { return 'unset'; }
  }
  function setConsent(choice: Choice) {
    try {
      if (choice === 'denied') { forget(); window.localStorage.setItem(choiceKey, choice); }
      else if (choice === 'granted' && available()) { if (!uuid.test(window.localStorage.getItem(idKey) ?? '')) window.localStorage.setItem(idKey, window.crypto.randomUUID()); window.localStorage.setItem(choiceKey, choice); }
    } catch { /* Blocked storage: never fall back to an in-memory tracking ID. */ }
  }
  function send(event:string, properties:Record<string, unknown>) {
    const distinct_id = window.localStorage.getItem(idKey);
    if (!distinct_id || !uuid.test(distinct_id)) return;
    const body = JSON.stringify({api_key:config.key, event, properties:{distinct_id, product:'hypergate', surface:scope, ...properties, $process_person_profile:false, $geoip_disable:true}});
    void fetch(`${config.host}/i/v0/e/`, {method:'POST', body, headers:{'Content-Type':'text/plain;charset=UTF-8'}, credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', keepalive:true}).catch(() => {});
  }
  function track(event:string, value:string) {
    try {
      if (!Object.hasOwn(events[scope], event) || !events[scope][event].includes(value) || !available() || consent() !== 'granted') return;
      send(`hypergate_${scope}_${event}`, {value, ...(scope === 'site' ? {$session_id: touchSession()} : {})});
    } catch { /* Offline/unsupported collection must never affect the product action. */ }
  }
  // The address without its query string or fragment.
  function address(pathname:string) {
    return {$current_url: window.location.origin + pathname, $host: window.location.host, $pathname: pathname};
  }
  function pageview(page:string) {
    try {
      if (scope !== 'site' || !pages.includes(page) || !available() || consent() !== 'granted') return;
      view = {session: touchSession(), pathname: window.location.pathname, at: Date.now()};
      send('$pageview', {value: page, $session_id: view.session, ...address(view.pathname)});
    } catch { /* As above. */ }
  }
  function pageleave(page:string) {
    try {
      const left = view;
      view = null;
      // A tab left open past the end of its visit has no useful time on page.
      if (!left || !pages.includes(page) || !available() || consent() !== 'granted' || currentSession()?.id !== left.session) return;
      touchSession();
      send('$pageleave', {value: page, $session_id: left.session, ...address(left.pathname), $prev_pageview_pathname: left.pathname, $prev_pageview_duration: (Date.now() - left.at) / 1000});
    } catch { /* As above. */ }
  }
  return {available, consent, setConsent, track, pageview, pageleave};
}

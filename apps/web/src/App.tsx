import Markdown from 'markdown-to-jsx';
import { type Approval, type AppRules, type SetAppRuleRequest } from '@hypergate/shared';
import { CloudSetup } from './components/CloudSetup';
import { CloudBridge } from './components/CloudBridge';
import { useEffect, useState, useCallback, useId, useRef, useMemo } from 'react';
import type { ReactNode } from 'react';
import type {
  ServerStatus,
  RegistryEntry,
  GatewayInfo,
  ManagedServerConfig,
  RuntimeKind,
  AnalyticsSummary,
  ToolInfo,
  AgentClientInfo,
  SettingsInfo,
  UpdateSettingsRequest,
  PopularityMap,
  Advice,
  CliStatus,
  CliCatalogEntry,
  CliCheckResult,
  CliInstallOption,
  CliInstallRequest,
  ServerInstallRequest,
  CliJob,
  CliJobAction,
  CliAuthHint,
  StartCliJobRequest,
  AuthorizeCapability,
  CredentialGuideInfo,
  CredentialInfo,
  CredentialRequest,
  NewKeyRequest,
  OAuthAppInfo,
  ConnectShell,
  ConnectTargetStatus,
  ConnectTargetsInfo,
  AgentConnectInfo,
  ConnectResult,
  UpdateInfo,
  UpdateProgress,
  InstallChannel,
  CloseAction,
  InsightsResponse,
  TeamInfo,
  TeamSettings,
  InstructionsHarnessInfo,
  InstructionsStatusResponse,
  ToolUpdatesInfo,
} from '@hypergate/shared';
import {
  CREDENTIAL_CATEGORIES,
  UPDATE_CHECK_INTERVAL_MS,
  TOOL_UPDATE_CHECK_INTERVAL_MS,
  looksSecret,
  mergeCatalogSearch,
  rankSearchResults,
  visibleSearchResults,
  registryConnections,
  resolveRegistryConnection,
  searchGuides,
  buildAppMap,
  rankAddResults,
  serverHasAccount,
  type MapApp,
} from '@hypergate/shared';
import { newKeyApi, api } from './api';
import { keyUse, toolLabel } from './lib/key-use';
import { AdviceNote } from './components/AdviceNote';
import { NekkoLabsChip } from './components/NekkoLabsChip';
import { Dialog } from './components/Dialog';
import { MapView, type MapNeed } from './components/map/MapView';
import { AppPage, AppsList } from './components/map/AppPage';
import { AppMark } from './components/map/AppMark';
import { Discovery } from './components/Discovery';
import { CloseButton, DropdownChevron } from './components/DismissIcons';
import { EmptyState } from './components/EmptyState';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LogConsole } from './components/LogConsole';
import { UpdatesSection } from './components/UpdatesSection';
import { LockdownToggle } from './components/LockdownToggle';
import { ThemeSwitch } from './components/ThemeSwitch';
import { WindowButtons } from './components/WindowButtons';
import { GateMark } from './components/GateMark';
import { ManagerStage } from './components/connect/ManagerStage';
import { connectClient, inShell, onTitleBarMouseDown, shell } from './lib/shell';
import { parseConnectHash, resolveConnectTarget, viewForHash } from './lib/connect-link';
import { SignInPermissions } from './components/servers/SignInPermissions';
import { OAuthAppDialog } from './components/servers/OAuthAppDialog';
import { TokenDialog } from './components/servers/TokenDialog';
import { AgentInstructionsBlock, InstructionsChip, InstructionsFirstOffer, harnessFor, useInstructions, type Instructions } from './components/agents/AgentInstructions';
import { AgentMark } from './components/agents/AgentMark';
import { useToast } from './toast';
import { AmbientPanel } from './components/AmbientPanel';
import { NpmLoginPanel } from './components/NpmLoginPanel';
import { GithubLoginPanel } from './components/GithubLoginPanel';
import { GuideHint } from './components/GuideHint';
import { LoginPrompt } from './components/LoginPrompt';
import { NewKeyPrompt } from './components/NewKeyPrompt';
import { AlertSettings } from './components/AlertSettings';
import { MANAGER_VIEWS, trackManagerFeature, useManagerUsageReports, type ManagerView as View } from './manager-analytics';
type PageSection = 'your-apps' | 'credentials' | 'mcp-servers' | 'cli';
type AnalyticsSection = 'overview' | 'usage-by-server' | 'callers' | 'tools' | 'security' | 'recent-calls';

/** The pages long enough to need their own places to jump to. */
const PAGE_SECTIONS: Partial<Record<View, { id: PageSection; label: string }[]>> = {
  apps: [
    { id: 'your-apps', label: 'Your apps' },
    { id: 'credentials', label: 'Credentials' },
  ],
  tools: [
    { id: 'mcp-servers', label: 'MCP servers' },
    { id: 'cli', label: 'Commands' },
  ],
};
const VIEW_LABELS: Record<View, string> = { map: 'Map', apps: 'Apps', agents: 'Agents', tools: 'Tools', people: 'Team', analytics: 'Analytics', settings: 'Settings' };
const ANALYTICS_SECTIONS: { id: AnalyticsSection; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'usage-by-server', label: 'Usage by server' },
  { id: 'callers', label: "Who's calling" },
  { id: 'tools', label: 'Tool ranking' },
  { id: 'recent-calls', label: 'Recent calls' },
  { id: 'security', label: 'Security' },
];

/**
 * The two hooks the native manager window and this page use to talk.
 *
 * `__hypergateAskClose` is ours, registered by {@link CloseChoice}: the shell
 * calls it instead of closing when it doesn't yet know what the close button
 * should do. `ipc` is wry's, and carries the answer back. Neither exists in a
 * browser, which is exactly why the prompt only ever appears in the app.
 */
interface HypergateWindow extends Window {
  __hypergateAskClose?: () => void;
  ipc?: { postMessage: (message: string) => void };
}

function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const toast = useToast();
  const copy = useCallback((key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(
      () => toast.show('Copied to clipboard', 'success'),
      () => toast.show('Could not copy to clipboard', 'error'),
    );
    setCopied(key);
    setTimeout(() => setCopied(null), 1200);
  }, [toast]);
  return [copied, copy];
}

/**
 * Bring a panel that has just appeared into the view's scroll window. The view
 * only scrolls when the panels have run out of height to give up, but when it
 * does, a form opened by a button press must not land below the fold.
 */
function useRevealOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    // `nearest`, and not smooth: scroll the least that works, in one frame. A
    // window that isn't on screen never runs a smooth scroll to completion.
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return ref;
}

/**
 * Scroll the row marked `data-reveal={key}` into the middle of the list's scroll
 * window. Used when something has just been installed or is installing, so the
 * row that is changing is the one on screen. Returns whether the row existed yet.
 */
function revealRow(key: string): boolean {
  const el = document.querySelector(`[data-reveal="${CSS.escape(key)}"]`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  return true;
}

const fmtNum = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : `${n}`);
const fmtBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};
const fmtRel = (iso?: string): string => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};
const fmtClock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour12: false });

type AgentPresence = { id: 'active' | 'online' | 'offline'; label: 'Active' | 'Online' | 'Offline'; title: string };

const agentPresence = (lastUsed?: string): AgentPresence => {
  if (!lastUsed) return { id: 'offline', label: 'Offline', title: 'No authenticated calls yet' };
  const usedAt = new Date(lastUsed).getTime();
  if (!Number.isFinite(usedAt)) return { id: 'offline', label: 'Offline', title: 'No recent authenticated calls' };
  const age = Math.max(0, Date.now() - usedAt);
  if (age <= 60_000) return { id: 'active', label: 'Active', title: 'Authenticated activity within the last minute' };
  if (age <= 15 * 60_000) return { id: 'online', label: 'Online', title: 'Authenticated activity within the last 15 minutes' };
  return { id: 'offline', label: 'Offline', title: 'No authenticated activity in the last 15 minutes' };
};

/**
 * Open a provider's OAuth sign-in, wherever this page happens to be running.
 *
 * In the desktop app there is no second window to open one into, so the shell
 * takes the URL over IPC and launches the user's real browser — which is where
 * they are already signed in to GitHub, and where they can see the address
 * they are handing a password to. In a browser tab a popup is the polite
 * option: the manager stays visible behind it and closing the popup is
 * obviously the way back.
 */
const reserveAuthWindow = (): Window | null => {
  if ((window as HypergateWindow).ipc) return null;
  const popup = window.open('', 'hypergate-oauth', 'width=600,height=760');
  if (popup) popup.opener = null;
  return popup;
};

const openAuth = (authUrl?: string, popup?: Window | null): void => {
  if (!authUrl) {
    popup?.close();
    return;
  }
  const ipc = (window as HypergateWindow).ipc;
  if (ipc) {
    ipc.postMessage(`open:${authUrl}`);
    return;
  }
  if (popup && !popup.closed) {
    popup.location.assign(authUrl);
    popup.focus();
    return;
  }
  window.open(authUrl, 'hypergate-oauth', 'width=600,height=760,noopener');
};

const RUNTIME_CHIP: Record<string, string> = { docker: '🐳 docker', remote: '☁️ cloud', process: '💻 local' };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Every state the update flow can be in, as one word. The topbar and the
 * Settings row render the same value, so they can never disagree about whether
 * something is downloading.
 */
type UpdateStageUi =
  | 'unknown'      // haven't asked yet
  | 'idle'         // nothing on offer
  | 'checking'
  | 'available'    // there is one, not downloaded
  | 'downloading'
  | 'staged'       // downloaded, waiting to be installed
  | 'installing'
  | 'installed'    // this session came up out of an update
  | 'failed';

export interface Updater {
  info: UpdateInfo | null;
  stage: UpdateStageUi;
  progress: UpdateProgress | null;
  error: string | null;
  check: (force?: boolean) => Promise<void>;
  download: () => Promise<void>;
  install: () => Promise<void>;
  skip: () => Promise<void>;
  unskip: () => Promise<void>;
  dismissResult: () => void;
}

/**
 * The update flow, in one place.
 *
 * Two things here are worth knowing. First, **the check never flashes**: a
 * cached answer comes back in a few milliseconds, and a spinner that appears
 * and vanishes inside one frame reads as a glitch rather than as work, so the
 * checking state is held for a beat whatever the daemon does.
 *
 * Second, **the install outlives the daemon reporting it**. The updater has to
 * stop the daemon to replace its files, so progress polling starts failing
 * mid-install by design; that is treated as "still installing" rather than as
 * an error, and the answer arrives when a daemon comes back and says which
 * version it is.
 */
function useUpdater(gateway: GatewayInfo | null): Updater {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [checking, setChecking] = useState(false);
  const [installed, setInstalled] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!installed) return;
    const timer = window.setTimeout(() => setInstalled(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [installed]);
  // A skip pressed a moment ago, so the offer goes away before the daemon has
  // finished writing the setting down.
  const [skippedNow, setSkippedNow] = useState<string | null>(null);
  // The version that was serving when this page loaded. An install ends when
  // something else answers, and that is the only thing to compare against.
  const bootVersion = useRef<string | undefined>(undefined);

  const check = useCallback(async (force = false) => {
    setChecking(true);
    setError(null);
    // The floor, not a delay: whichever finishes last wins, so a slow daemon is
    // never made slower and a fast one is still legible.
    const [next] = await Promise.all([api.checkUpdate(force).catch(() => null), sleep(500)]);
    if (next) setInfo(next);
    if (force) setSkippedNow(null);
    setChecking(false);
  }, []);

  // What the last update did, asked once. The daemon clears it on read, so a
  // reload doesn't keep congratulating you for the same update.
  useEffect(() => {
    void api.health().then((h) => { bootVersion.current = h.version; }).catch(() => {});
    void api
      .updateResult()
      .then((r) => {
        if (r.ok && r.version) setInstalled(r.version);
        else if (r.version && r.error) setError(r.error);
      })
      .catch(() => {});
    void api.updateProgress().then(setProgress).catch(() => {});
  }, []);

  // Watch a running job. Polling stops when nothing is happening, so the idle
  // manager makes no requests it doesn't need.
  const active = progress?.stage === 'downloading' || progress?.stage === 'installing';
  const installing = progress?.stage === 'installing';
  useEffect(() => {
    if (!active) return;
    let live = true;

    /**
     * Has a *different* daemon come up in place of the one we were talking to?
     *
     * This is the only reliable end to an install, because the install replaces
     * the daemon reporting it: the request may fail (it's down), or succeed
     * against the new build (which knows nothing about the job). Either way the
     * answer is the same question — what version is serving now.
     */
    const replaced = async (): Promise<boolean> => {
      const h = await api.health().catch(() => null);
      return !!h?.version && h.version !== bootVersion.current;
    };

    const tick = async (): Promise<void> => {
      try {
        const p = await api.updateProgress();
        if (!live) return;
        // A new daemon answers happily and reports an idle job, so a successful
        // poll is not proof the install is still running.
        if (installing && (await replaced())) {
          if (live) window.location.reload();
          return;
        }
        if (!live) return;
        setProgress(p);
        if (p.stage === 'staged') void api.update().then(setInfo).catch(() => {});
        if (p.stage === 'error') setError(p.error ?? 'the update failed');
      } catch {
        // Gone quiet mid-install is the install working. Keep showing the
        // installing state and wait for whatever comes back.
        if (live && installing && (await replaced()) && live) window.location.reload();
      }
    };
    const t = setInterval(() => void tick(), 400);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [active, installing]);

  const token = gateway?.token;
  const guard = async (fn: (t: string) => Promise<unknown>): Promise<void> => {
    if (!token) {
      setError('No gateway token — reload the page and try again.');
      return;
    }
    setError(null);
    try {
      await fn(token);
      const next = await api.updateProgress().catch(() => null);
      setProgress(next);
      if (next?.stage === 'staged') void api.update().then(setInfo).catch(() => {});
    } catch {
      setError('The daemon refused the request. Check ~/.hypergate/update.log for what it saw.');
    }
  };

  const download = useCallback(() => guard((t) => api.downloadUpdate(t)), [token]);
  const install = useCallback(() => guard((t) => api.applyUpdate(t)), [token]);

  const skip = useCallback(async () => {
    const v = info?.latest;
    if (!v) return;
    setSkippedNow(v);
    setInfo(await api.updateSettings({ skippedUpdate: v }).then(() => api.update()).catch(() => info));
  }, [info]);

  const unskip = useCallback(async () => {
    setSkippedNow(null);
    setInfo(await api.updateSettings({ skippedUpdate: null }).then(() => api.update()).catch(() => info));
  }, [info]);

  const stage: UpdateStageUi = checking
    ? 'checking'
    : installed
      ? 'installed'
      : progress?.stage === 'downloading'
        ? 'downloading'
        : progress?.stage === 'installing'
          ? 'installing'
          : progress?.stage === 'error' || (error && info?.updateAvailable)
            ? 'failed'
            : !info
              ? 'unknown'
              : info.updateAvailable && info.skipped !== info.latest && skippedNow !== info.latest
                ? info.staged === info.latest
                  ? 'staged'
                  : 'available'
                : 'idle';

  return { info, stage, progress, error, check, download, install, skip, unskip, dismissResult: () => setInstalled(null) };
}

/**
 * Order the catalog like the daemon's sortRegistry, but client-side (we don't
 * bundle @hypergate/core into the browser): recommended entries first — keeping
 * the daemon's authored order (nekko-agent, context7, supabase, linear, figma), then
 * the rest by popularity desc, with a stable fallback to the original order.
 */
function sortCatalog(entries: RegistryEntry[], pop: PopularityMap): RegistryEntry[] {
  const score = (e: RegistryEntry): number => pop[e.id] ?? e.popularity ?? -1;
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const oa = a.e.runtime === 'remote' && a.e.official === true ? 0 : 1;
      const ob = b.e.runtime === 'remote' && b.e.official === true ? 0 : 1;
      if (oa !== ob) return oa - ob;
      const ra = a.e.recommended ? 0 : 1;
      const rb = b.e.recommended ? 0 : 1;
      if (ra !== rb) return ra - rb;
      if (ra === 1) {
        const d = score(b.e) - score(a.e);
        if (d !== 0) return d;
      }
      return a.i - b.i;
    })
    .map((x) => x.e);
}

export function App() {
  const toast = useToast();
  const [view, setView] = useState<View>(() => viewForHash(window.location.hash) ?? 'map');
  const usageReports = useManagerUsageReports(view);
  const [servers, setServers] = useState<ServerStatus[] | null>(null);
  const [registry, setRegistry] = useState<RegistryEntry[]>([]);
  const [registryLoaded, setRegistryLoaded] = useState(false);
  /** Server whose row a `#connect/<id>` link asked to open; cleared once seen. */
  const [connectOpen, setConnectOpen] = useState<string | undefined>();
  /** The app whose page is open, while on Apps. */
  const [openApp, setOpenApp] = useState<string | undefined>();
  const [gateway, setGateway] = useState<GatewayInfo | null>(null);
  const [stats, setStats] = useState<AnalyticsSummary | null>(null);
  const [agents, setAgents] = useState<AgentClientInfo[]>([]);
  const [offline, setOffline] = useState(false);
  const [adding, setAdding] = useState<RegistryEntry | 'custom' | null>(null);
  const [tokenTarget, setTokenTarget] = useState<{ id?: string; name: string; label?: string; url?: string; entry?: RegistryEntry } | null>(null);
  const [oauthApp, setOauthApp] = useState<{ name: string; info: OAuthAppInfo; entry?: RegistryEntry; serverId?: string; hasTokenConnection?: boolean } | null>(null);
  /** The one Add dialog: what it opened searching for, and any entry a link points at. */
  const [addOpen, setAddOpen] = useState<{ query?: string; focusId?: string } | null>(null);
  const [version, setVersion] = useState('');
  const [activeSection, setActiveSection] = useState<PageSection | AnalyticsSection>('your-apps');
  const viewRef = useRef<HTMLElement>(null);

  const refreshAgents = useCallback(() => {
    void api.clients().then(setAgents).catch(() => {});
  }, []);

  // Pending credential requests, held here rather than in the Credentials
  // section because the nav badge and the section have to agree, and because an
  // agent can file one while the user is looking at a different page.
  const [reviewing, setReviewing] = useState(false);
  const [credRequests, setCredRequests] = useState<CredentialRequest[]>([]);
  // Keys agents need that are not stored yet, from the same list.
  const [newKeys, setNewKeys] = useState<NewKeyRequest[]>([]);
  const [openKey, setOpenKey] = useState<string | undefined>();
  const [loginOpen, setLoginOpen] = useState(false);
  const [rules, setRules] = useState<Record<string, AppRules>>();
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [saving, setSaving] = useState(false);
  const master = gateway?.token;
  const revision = useRef(0);
  useEffect(() => {
    if (!master) return;
    const poll = () => {
      const version = ++revision.current;
      void api.approvals(master).then(r => { if (version === revision.current) setApprovals(r.approvals); }).catch(() => {});
      void api.rules(master).then(r => { if (version === revision.current) setRules(r.rules); }).catch(() => {});
    };
    poll();
    const timer = setInterval(poll, 3000);
    window.addEventListener('focus', poll);
    return () => { revision.current++; clearInterval(timer); window.removeEventListener('focus', poll); };
  }, [master]);
  const decide = async (update: SetAppRuleRequest | { id: string; approve: boolean }) => {
    if (!master || saving) return;
    setSaving(true);
    try {
      if ('approve' in update) setApprovals((await api.approvals(master, update)).approvals);
      else setRules((await api.rules(master, update)).rules);
      revision.current++;
    } catch { toast.show('Could not confirm. Check the request and try again.', 'error'); }
    finally { setSaving(false); }
  };
  const waitingKeys = credRequests.length + newKeys.length + approvals.length;
  const refreshCredRequests = useCallback(() => {
    void api.credentialRequests().then((r) => { setCredRequests(r.requests); setNewKeys(r.newKeys ?? []); }).catch(() => {});
  }, []);
  // The review dialog sits above everything, so it steps aside for the form.
  const onKeyFormOpen = useCallback(() => setReviewing(false), []);
  const onKeyFormClosed = useCallback(() => setOpenKey(undefined), []);
  // Pending CLI install requests, held here for the same reasons.
  const [cliRequests, setCliRequests] = useState<CliInstallRequest[]>([]);
  const refreshCliRequests = useCallback(() => {
    void api.cliRequests().then((r) => setCliRequests(r.requests)).catch(() => {});
  }, []);
  // Pending "please add this server" requests, likewise.
  const [serverRequests, setServerRequests] = useState<ServerInstallRequest[]>([]);
  const refreshServerRequests = useCallback(() => {
    void api.serverRequests().then((r) => setServerRequests(r.requests)).catch(() => {});
  }, []);
  useEffect(() => {
    refreshCliRequests();
    refreshServerRequests();
    // Polled, not pushed: the daemon has no channel to the page, and a request
    // is only interesting on a human timescale. 10s is well inside the window
    // where an agent is still waiting to retry.
    const t = setInterval(() => {
      refreshCliRequests();
      refreshServerRequests();
    }, 10_000);
    return () => clearInterval(t);
  }, [refreshCliRequests, refreshServerRequests]);
  useEffect(() => {
    refreshCredRequests();
    // Sooner than the others: a request for a missing key brings this window
    // forward, and the form should be there when it arrives.
    const t = setInterval(refreshCredRequests, 3_000);
    window.addEventListener('focus', refreshCredRequests);
    window.addEventListener('hashchange', refreshCredRequests);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', refreshCredRequests);
      window.removeEventListener('hashchange', refreshCredRequests);
    };
  }, [refreshCredRequests]);

  // The OS's answer about proving who is at the keyboard, which decides whether
  // Reveal is offered at all. Fetched once: it cannot change while we run.
  const [authorize, setAuthorize] = useState<AuthorizeCapability | undefined>();
  useEffect(() => {
    void api.settings().then((s) => setAuthorize(s.authorize)).catch(() => {});
  }, []);

  // The whole update flow: state, the buttons' actions, and the polling that
  // watches a running one. Shared, so the topbar and Settings can't disagree.
  const updater = useUpdater(gateway);
  const { check: checkUpdate } = updater;

  // What the map is drawn from, beyond the lists polled below.
  const [creds, setCreds] = useState<CredentialInfo[]>([]);
  const [clis, setClis] = useState<CliStatus[] | null>(null);
  const refreshInventory = useCallback(() => {
    void api.credentials().then(setCreds).catch(() => {});
    void api.clis().then(setClis).catch(() => {});
  }, []);
  useEffect(() => {
    refreshInventory();
    window.addEventListener('focus', refreshInventory);
    return () => window.removeEventListener('focus', refreshInventory);
  }, [refreshInventory, view, openApp, addOpen === null, waitingKeys, servers?.length]);
  const map = useMemo(
    () => buildAppMap({ servers: servers ?? [], agents, credentials: creds, clis, recent: stats?.recent }),
    [servers, agents, creds, clis, stats],
  );

  // Tool update awareness: CLI and server update badges.
  // The daemon caches for 24h so calling on page load costs nothing after the
  // first time. Results are embedded in api.clis() and api.servers() too; we
  // keep a separate copy here only to drive the nav count badges.
  const [toolUpdates, setToolUpdates] = useState<ToolUpdatesInfo | null>(null);

  // A server that was just added is scrolled to when its row first exists and
  // again once it has settled (ready, errored or waiting for sign-in), so the
  // install can be watched without hunting for the row.
  const pendingReveal = useRef<{ id: string; shown: boolean; led?: boolean } | null>(null);
  const revealServer = useCallback((id: string) => { pendingReveal.current = { id, shown: false }; }, []);

  /** A browser sign-in under way, shown over the page that started it. */
  const [stage, setStage] = useState<{ serverId: string; authUrl?: string }>();
  const [reviewRules, setReviewRules] = useState(false);
  const closeStage = useCallback(() => setStage(undefined), []);

  const refresh = useCallback(async () => {
    try {
      const [s, a, c] = await Promise.all([api.servers(), api.analytics().catch(() => null), api.clients().catch(() => null)]);
      setServers(s);
      if (a) setStats(a);
      if (c) setAgents(c);
      setOffline(false);
      // The browser tab brought this window forward to show one app.
      const target = inShell ? (await api.openTarget().catch(() => null))?.serverId : undefined;
      if (target) { setStage(undefined); revealServer(target); setServers([...s]); }
    } catch {
      setOffline(true);
    }
  }, [revealServer]);

  useEffect(() => {
    void refresh();
    void api.registry().then(setRegistry).catch(() => {}).finally(() => setRegistryLoaded(true));
    void api.gateway().then(setGateway).catch(() => {});
    // The daemon knows its version; a hardcoded chip goes stale every release.
    void api.health().then((h) => setVersion(h.version)).catch(() => {});
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  // `#connect/<id>`: where another app's "Connect X" button lands. Consumed like
  // the credentials link (on mount and on hashchange, then removed). It only
  // opens things: the sign-in and the install stay the person's click.
  const [connectId, setConnectId] = useState<string | undefined>(() => parseConnectHash(window.location.hash));
  useEffect(() => {
    const onHash = () => { const id = parseConnectHash(window.location.hash); if (id) setConnectId(id); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!connectId || servers === null || !registryLoaded) return;
    const target = resolveConnectTarget(connectId, servers, registry);
    history.replaceState(null, '', window.location.pathname + window.location.search);
    setConnectId(undefined);
    if (target.kind === 'server') {
      setConnectOpen(target.id);
      revealServer(target.id);
      setTimeout(() => setConnectOpen(undefined), 6000);
    } else if (target.kind === 'catalog') {
      setView('apps');
      setOpenApp(undefined);
      setAddOpen({ focusId: target.id });
    } else {
      setView('apps');
      setOpenApp(undefined);
      // The credentials link reads the hash, so hand it over in its own form.
      window.location.hash = `#credentials/${encodeURIComponent(target.id)}`;
    }
  }, [connectId, servers, registry, registryLoaded, revealServer]);

  // Any other link into the manager says which page it means.
  useEffect(() => {
    const onHash = () => {
      const next = viewForHash(window.location.hash);
      if (next) { setView(next); setOpenApp(undefined); }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const p = pendingReveal.current;
    const s = p && servers?.find((x) => x.id === p.id);
    if (!p || !s) return;
    // Go to where it lives, once: the person may have moved on by the next poll.
    if (!p.led) {
      p.led = true;
      const app = map.apps.find((a) => a.serverIds.includes(p.id));
      setOpenApp(app?.id);
      setView(app ? 'apps' : 'tools');
    }
    const settled = s.state !== 'starting';
    if (p.shown && !settled) return;
    requestAnimationFrame(() => { revealRow(`server:${p.id}`); });
    p.shown = true;
    if (settled) pendingReveal.current = null;
  }, [servers, map]);

  useEffect(() => {
    void checkUpdate();
    const timer = window.setInterval(() => void checkUpdate(), UPDATE_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [checkUpdate]);

  useEffect(() => {
    void api.checkToolUpdates().then(setToolUpdates).catch(() => {});
    const timer = window.setInterval(
      () => void api.checkToolUpdates().then(setToolUpdates).catch(() => {}),
      TOOL_UPDATE_CHECK_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
  }, []);

  const running = servers?.filter((s) => s.state === 'ready').length ?? 0;
  /** Teammates reached over the team listener live beside agents but are listed apart. */
  const people = agents.filter((a) => a.kind === 'person');
  const machineAgents = agents.filter((a) => a.kind !== 'person');
  const cliUpdateCount = toolUpdates
    ? Object.keys(toolUpdates.items).filter((k) => k.startsWith('cli:') && toolUpdates.items[k].updateAvailable).length
    : 0;
  const serverUpdateCount = toolUpdates
    ? Object.keys(toolUpdates.items).filter((k) => k.startsWith('server:') && toolUpdates.items[k].updateAvailable).length
    : 0;
  const updateCount = cliUpdateCount + serverUpdateCount;

  const openAppPage = (id: string): void => { openView('apps'); if (id) setOpenApp(id); };
  /** Put right what stops an app: fetch the tool it needs, or go to its sign-in. */
  const fixApp = (a: MapApp): void => {
    const missing = a.needs.find((n) => n.missing);
    if (missing) setAddOpen({ query: missing.name });
    else openAppPage(a.id);
  };
  // A person can start connecting an app without an agent asking for it.
  // Keep unfinished connections distinct from requests for permission.
  const connections = map.apps.filter(a => a.problem === 'sign-in');
  const requestTotal = waitingKeys + serverRequests.length + cliRequests.length;
  const reviewTotal = requestTotal + connections.length;
  const reviewLabel = [
    requestTotal && `${requestTotal} ${requestTotal === 1 ? 'request' : 'requests'}`,
    connections.length && `${connections.length} ${connections.length === 1 ? 'connection' : 'connections'}`,
  ].filter(Boolean).join(', ');
  useEffect(() => {
    if (!reviewTotal) setReviewing(false);
  }, [reviewTotal]);
  const needs: MapNeed[] = [
    ...approvals.map(q => ({ key: q.id, title: q.agentName, detail: q.appName + ': ' + q.what, onOpen: () => setReviewing(true) })),
    ...credRequests.map((q) => ({ key: `cred:${q.id}`, title: q.agentName, detail: `Wants to use ${q.credentialName}`, onOpen: () => setReviewing(true) })),
    ...newKeys.map((q) => ({ key: `new:${q.id}`, title: q.agentName, detail: `Needs ${q.name}`, onOpen: () => setReviewing(true) })),
    ...serverRequests.map((q) => ({ key: `srv:${q.id}`, title: q.agentName, detail: `Wants ${q.displayName} added`, onOpen: () => openView('apps') })),
    ...cliRequests.map((q) => ({ key: `cli:${q.id}`, title: q.agentName, detail: `Wants ${q.cliName} installed`, onOpen: () => openView('tools') })),
    ...map.apps.filter((a) => a.problem).map((a) => ({ key: `app:${a.id}`, title: a.name, detail: a.status, select: `app|${a.id}`, mark: <AppMark id={a.id} name={a.name} size={30} warn /> })),
    ...map.tools.filter((t) => t.kind === 'server' && t.problem).map((t) => ({ key: `tool:${t.id}`, title: t.name, detail: t.problem!, select: `tool|${t.id}` })),
  ];
  const requestToken = (server: ServerStatus) => {
    const entry = registry.find((e) => e.id === server.id);
    const tokenConnection = entry && registryConnections(entry).find((connection) => connection.auth === 'token');
    setTokenTarget({ id: server.id, name: server.name, label: entry?.tokenLabel ?? tokenConnection?.tokenLabel, url: entry?.tokenUrl ?? tokenConnection?.tokenUrl });
  };
  const requestOAuthApp = (server: ServerStatus) => {
    void api.oauthApp(server.id).then((info) => setOauthApp({ name: server.name, info, serverId: server.id }));
  };
  const serverRow = (s: ServerStatus) => (
    <ServerRow key={s.id} s={s} agents={agents} token={gateway?.token} forceOpen={connectOpen === s.id}
      onChange={refresh} onToken={requestToken} onOAuthApp={requestOAuthApp} onSignInStarted={setStage} />
  );
  const credentialsSection = (only?: string[]) => (
    <CredentialsSection
      only={only}
      agents={agents}
      token={gateway?.token}
      onAgentsChange={() => { refreshAgents(); refreshInventory(); }}
      authorize={authorize}
      requests={credRequests}
      newKeys={newKeys}
      onAddKey={setOpenKey}
      onRequestsChange={refreshCredRequests}
    />
  );
  const addButton = <button className="btn btn-primary" onClick={() => setAddOpen({})}>Add</button>;
  const shownApp = view === 'apps' ? map.apps.find((a) => a.id === openApp) : undefined;
  const toolServers = (servers ?? []).filter((s) => !serverHasAccount(s, creds));

  // One-click OAuth remains for providers that support it. Token-auth entries
  // take the small credential dialog instead, because the token never belongs
  // in the persisted server config or an API response.
  const quickAddOAuth = useCallback(async (e: RegistryEntry, hasTokenConnection = false) => {
    const popup = reserveAuthWindow();
    setAddOpen(null);
    setAdding(null);
    try {
      const status = await api.add({
        id: e.id, name: e.name, runtime: 'remote', command: '',
        url: e.url, transport: e.transport ?? 'http', auth: 'oauth',
        ...(e.clientId ? { clientId: e.clientId } : {}),
        ...(e.scope ? { scope: e.scope } : {}),
        enabled: true,
      });
      if (!status.authUrl && status.error) {
        await api.remove(e.id).catch(() => {});
        openAuth(undefined, popup);
        toast.show(`${status.error}${hasTokenConnection ? ' Choose API key or token instead.' : ''}`, 'error');
        void refresh();
        return;
      }
      openAuth(status.authUrl, popup);
      revealServer(e.id);
      trackManagerFeature('server_added');
      setStage({ serverId: e.id, authUrl: status.authUrl });
    } catch {
      const existing = servers?.find((server) => server.id === e.id);
      if (existing?.auth === 'oauth') {
        const status = await api.authorize(e.id).catch(() => null);
        openAuth(status?.authUrl, popup);
        if (status?.authUrl) setStage({ serverId: e.id, authUrl: status.authUrl });
        else toast.show(`Could not start sign-in for ${e.name}`, 'error');
      } else if (existing) {
        openAuth(undefined, popup);
        toast.show(`${e.name} is already added. Remove it first to switch connection methods.`, 'error');
      } else {
        openAuth(undefined, popup);
        toast.show(`Could not start sign-in for ${e.name}`, 'error');
      }
    }
    void refresh();
  }, [refresh, revealServer, servers, toast]);

  /**
   * A provider that registers no OAuth client of its own can't be signed into
   * until an app exists, so ask the daemon *before* adding anything: a failed add
   * that gets rolled back is how GitHub used to look like a broken product rather
   * than a two-minute setup step. Only the entries that declare the requirement
   * take this path; everyone else still goes straight to the browser.
   */
  const startOAuth = useCallback(async (e: RegistryEntry, hasTokenConnection = false) => {
    if (!e.oauthApp) { void quickAddOAuth(e, hasTokenConnection); return; }
    const info = await api.oauthApp(e.id).catch(() => null);
    if (info && !info.configured) {
      setAddOpen(null);
      setAdding(null);
      setOauthApp({ name: e.name, info, entry: e, hasTokenConnection });
      return;
    }
    void quickAddOAuth(e, hasTokenConnection);
  }, [quickAddOAuth]);

  const handlePick = useCallback((e: RegistryEntry | 'custom', hasTokenConnection = false) => {
    if (e !== 'custom' && (servers ?? []).some((server) => server.id === e.id)) {
      toast.show(`${e.name} is already added. Remove it first to switch connection methods.`, 'error');
      return;
    }
    if (e !== 'custom' && e.runtime === 'remote' && e.auth === 'oauth') { void startOAuth(e, hasTokenConnection); return; }
    if (e !== 'custom' && e.runtime === 'remote' && e.auth === 'token') {
      setAddOpen(null);
      setAdding(null);
      setTokenTarget({ name: e.name, label: e.tokenLabel, url: e.tokenUrl, entry: e });
      return;
    }
    setAdding(e);
  }, [startOAuth, servers, toast]);

  /**
   * Take the advice. A recommendation that names a curated entry can be acted on
   * here — that is the point of naming it — so the click adds *that* server
   * instead. When the alternative is a CLI, the CLI section is where it lives, so
   * this scrolls there rather than pretending a server row can install a binary.
   */
  const preferInstead = useCallback((advice: Advice) => {
    const prefer = advice.prefer;
    if (!prefer) return;
    if (prefer.kind === 'cli') {
      setAddOpen({ query: prefer.name });
      return;
    }
    const entry = prefer.entryId ? registry.find((e) => e.id === prefer.entryId) : undefined;
    if (!entry) {
      toast.show(`${prefer.name} isn't in the catalog on this version`, 'error');
      return;
    }
    handlePick(entry, registryConnections(entry).some((connection) => connection.auth === 'token'));
  }, [handlePick, registry, toast]);

  const openView = useCallback((next: View) => {
    setReviewRules(false);
    setView(next);
    setOpenApp(undefined);
    requestAnimationFrame(() => viewRef.current?.scrollTo({ top: 0 }));
  }, []);

  const scrollToSection = useCallback((id: PageSection | AnalyticsSection) => {
    document.getElementById(id)?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    });
  }, []);

  useEffect(() => {
    const root = viewRef.current;
    if (!root) return;
    const sectionDefs = view === 'analytics'
      ? ANALYTICS_SECTIONS.filter(({ id }) => Boolean(stats?.totalCalls) || id === 'overview' || id === 'security')
      : PAGE_SECTIONS[view] ?? [];
    const sections = sectionDefs.map(({ id }) => document.getElementById(id)).filter((section): section is HTMLElement => !!section);
    const update = () => {
      const marker = root.getBoundingClientRect().top + Math.min(180, root.clientHeight * 0.28);
      let current = sections[0]?.id as PageSection | AnalyticsSection | undefined;
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= marker) current = section.id as PageSection | AnalyticsSection;
      }
      if (current) setActiveSection(current);
    };
    update();
    root.addEventListener('scroll', update, { passive: true });
    const resize = new ResizeObserver(update);
    sections.forEach((section) => resize.observe(section));
    return () => {
      root.removeEventListener('scroll', update);
      resize.disconnect();
    };
  }, [view, openApp, agents.length, servers?.length, stats]);

  return (
    <div className={inShell ? `app app-shell app-${shell!.platform}` : 'app'}>
      <CloseChoice />
      <LoginPrompt token={gateway?.token} onOpenChange={setLoginOpen} />
      <NewKeyPrompt
        token={gateway?.token}
        requests={newKeys}
        hold={loginOpen}
        openId={openKey}
        onOpen={onKeyFormOpen}
        onClosed={onKeyFormClosed}
        onChange={() => { refreshCredRequests(); refreshAgents(); }}
      />
      {/* In the desktop shell this strip *is* the window's title bar: the mark
          sits in the top-left corner of the window, the controls run to the
          top-right, and the window buttons continue that line rather than
          living in a frame above it. In a browser it is simply the top bar. */}
      <header className="topbar" onMouseDown={onTitleBarMouseDown}>
        <div className="topbar-in">
          <GateMark />
          <span className="wordmark">Hypergate</span>
          <div className="spacer" />
          {reviewTotal > 0 && (
            <button
              type="button"
              className="btn sm request-review"
              title={`Review ${reviewLabel}`}
              aria-label={`Review ${reviewLabel}`}
              aria-haspopup="dialog"
              onClick={() => setReviewing(true)}
            >
              <span className="n-badge" aria-live="polite" aria-atomic="true">{reviewTotal}</span>
              {requestTotal ? 'Review requests' : 'Finish setup'}
            </button>
          )}
          <div className="topbar-tools">
            <VersionBox version={version} u={updater} onOpenUpdates={() => openView('settings')} />
            <ThemeSwitch />
            <ServerHealth offline={offline} gateway={gateway} />
          </div>
          <WindowButtons />
        </div>
      </header>

      {reviewing && reviewTotal > 0 && (
        <dialog
          className="request-dialog"
          aria-label="Requests and connections"
          ref={(node) => { if (node && !node.open) node.showModal(); }}
          onClose={() => setReviewing(false)}
        >
          <form method="dialog" className="row between">
            <strong>Needs your attention</strong>
            <button className="btn sm" autoFocus>Close</button>
          </form>
          {approvals.map(q => <section className="panel rule-review" key={q.id}>
            <b>{q.agentName} wants to {q.kind} in {q.appName}</b>
            <p className="mono">{q.what}</p>
            <pre>{q.detail}</pre>
            <p className="small muted">Only this call. Expires after 50 seconds.</p>
            <div className="row wrap-gap">
              <button className="btn" disabled={saving || !master} onClick={() => void decide({ id: q.id, approve: false })}>Deny</button>
              <button className="btn btn-primary" disabled={saving || !master} onClick={() => void decide({ id: q.id, approve: true })}>Allow once</button>
            </div>
          </section>)}
          {(credRequests.length + newKeys.length > 0) && <PendingRequests requests={credRequests} newKeys={newKeys} onAddKey={setOpenKey} token={gateway?.token} onChange={() => {
            refreshCredRequests();
            refreshAgents();
          }} />}
          {serverRequests.length > 0 && <section className="panel review-group">
            <strong>App requests</strong>
            <div className="list">{serverRequests.map(r => (
              <ServerRequestRow key={r.id} r={r} token={gateway?.token}
                onAnswered={() => { refreshServerRequests(); void refresh(); }} />
            ))}</div>
          </section>}
          {cliRequests.length > 0 && <section className="panel review-group">
            <strong>Tool requests</strong>
            {cliRequests.map(r => <div className="row between wrap-gap" key={r.id}>
              <span>{r.agentName} wants to install <b>{r.cliName}</b></span>
              <button className="btn sm" onClick={() => { setReviewing(false); openView('tools'); }}>Review in Tools</button>
            </div>)}
          </section>}
          {connections.length > 0 && <section className="panel review-group">
            <strong>Finish connecting</strong>
            {connections.map(a => <div className="row between wrap-gap" key={a.id}>
              <span>{a.name} <span className="muted">· {a.status}</span></span>
              <button className="btn sm" onClick={() => { setReviewing(false); openAppPage(a.id); }}>Open {a.name}</button>
            </div>)}
          </section>}
        </dialog>
      )}
      {stage && <ManagerStage key={stage.serverId + (stage.authUrl ?? '')} serverId={stage.serverId} onClose={closeStage} onChange={refresh}
        onReopen={() => openAuth(stage.authUrl)}
        onSignIn={() => {
          const s = servers?.find((x) => x.id === stage.serverId);
          if (s) void authorizeServer(s, requestToken, requestOAuthApp, refresh, toast, setStage);
        }}
        onReview={() => {
          const app = map.apps.find((a) => a.serverIds.includes(stage.serverId));
          if (app) openAppPage(app.id);
          setReviewRules(true);
          closeStage();
        }} />}
      <div className="app-main" hidden={!!stage}>
        <aside className="side-rail">
          <nav className="nav" aria-label="Primary navigation">
            {MANAGER_VIEWS.map((item) => (
              <div className="nav-group" key={item}>
                <button
                  className={view === item ? 'active' : ''}
                  aria-label={VIEW_LABELS[item]}
                  title={view === 'map' ? VIEW_LABELS[item] : undefined}
                  aria-current={view === item ? 'page' : undefined}
                  onClick={() => openView(item)}
                >
                  <NavIcon view={item} />
                  <span className="nav-label">{VIEW_LABELS[item]}</span>
                  {item === 'analytics' && stats && stats.totalCalls > 0 && <span className="n-badge">{fmtNum(stats.totalCalls)}</span>}
                  {item === 'apps' && waitingKeys + serverRequests.length > 0 && <span className="n-badge" title="Agents waiting for an answer">{waitingKeys + serverRequests.length}</span>}
                  {item === 'tools' && (cliRequests.length > 0
                    ? <span className="n-badge" title="Agents waiting for a tool to be installed">{cliRequests.length}</span>
                    : updateCount > 0 && <span className="n-badge" title={`${updateCount} update${updateCount === 1 ? '' : 's'} available`}>{updateCount}</span>)}
                  {item === 'people' && people.length > 0 && <span className="n-badge">{people.length}</span>}
                </button>
                {view === item && !openApp && PAGE_SECTIONS[item] && (
                  <div className="section-nav" aria-label={`${VIEW_LABELS[item]} sections`}>
                    {PAGE_SECTIONS[item].map((section) => (
                      <button
                        key={section.id}
                        className={activeSection === section.id ? 'active' : ''}
                        aria-current={activeSection === section.id ? 'location' : undefined}
                        onClick={() => scrollToSection(section.id)}
                      >
                        {section.label}
                        {/* Keep the section count in sync with the top bar. */}
                        {section.id === 'credentials' && waitingKeys > 0 && (
                          <span className="n-badge" title="Agents waiting for credential access">{waitingKeys}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                {item === 'analytics' && view === 'analytics' && (
                  <div className="section-nav" aria-label="Analytics sections">
                    {ANALYTICS_SECTIONS.filter(({ id }) => Boolean(stats?.totalCalls) || id === 'overview' || id === 'security').map((section) => (
                      <button key={section.id} className={activeSection === section.id ? 'active' : ''} aria-current={activeSection === section.id ? 'location' : undefined} onClick={() => scrollToSection(section.id)}>
                        {section.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </nav>
        </aside>

        <div className="wrap">
          {offline && (
            <div className="banner">
              <b>Can't reach the daemon.</b>{' '}
              <span className="muted">
                Start it from the tray menu (<b>Restart daemon</b>) or with <code>hypergate start</code>. In the repo,{' '}
                <code>npm run daemon</code>. This page reconnects automatically.
              </span>
            </div>
          )}

          <main ref={viewRef} className={`view ${view === 'apps' || view === 'tools' || view === 'agents' ? 'servers-view' : `${view}-view`}`}>
            <ErrorBoundary key={view} surface={`${view} view`}>
              {view === 'map' ? (
                <>
                  <h1 className="sr-only">Map</h1>
                  <MapView
                    rules={rules}
                    map={map}
                    needs={needs}
                    updates={updateCount}
                    loading={servers === null}
                    onAdd={() => setAddOpen({})}
                    onOpenApp={openAppPage}
                    onOpenAgents={() => openView('agents')}
                    onOpenTools={() => openView('tools')}
                    onOpenTeam={() => openView('people')}
                    onFix={fixApp}
                  />
                </>
              ) : view === 'apps' && shownApp ? (
                <AppPage key={shownApp.id + (reviewRules ? ':rules' : '')} initialRules={reviewRules} app={shownApp} onBack={() => openView('apps')} onFix={() => fixApp(shownApp)}
                  onOpenTools={() => openView('tools')} onAgents={() => openView('agents')}
                  agents={machineAgents} servers={(servers ?? []).filter(s => shownApp.serverIds.includes(s.id))}
                  keys={creds.filter(c => shownApp.credentialIds.includes(c.id))} token={master}
                  rules={rules?.[shownApp.id] ?? (rules ? {} : undefined)} saving={saving} decide={decide}
                  onChange={() => { refreshAgents(); refreshInventory(); }} recent={stats?.recent}
                  onSignIn={s => void authorizeServer(s, requestToken, requestOAuthApp, refresh, toast, setStage)}
                  initialServer={connectOpen} onRemoved={() => { void refresh(); refreshInventory(); }}
                  renderPermissions={s => <SignInPermissions s={s} token={gateway?.token} auth={{ reserve: reserveAuthWindow, open: openAuth }} onChange={refresh} />}
                  renderKey={c => <CredentialSettings c={c} token={gateway?.token} authorize={authorize} onChange={refreshInventory} />}
                  renderKeys={() => credentialsSection(shownApp.credentialIds)} />
              ) : view === 'apps' ? (
                <>
                  <section id="your-apps" className="dashboard-section">
                    <div className="pagebar"><h1>Apps</h1>{addButton}</div>
                    {serverRequests.length > 0 && (
                      <div className="panel" style={{ marginBottom: 10 }}>
                        <div className="list">
                          {serverRequests.map((r) => (
                            <ServerRequestRow
                              key={r.id}
                              r={r}
                              token={gateway?.token}
                              onAnswered={() => { refreshServerRequests(); void refresh(); }}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {servers === null ? (
                      <EmptyState glyph="🐈" title="Loading apps…" loading>Talking to the daemon.</EmptyState>
                    ) : map.apps.length === 0 ? (
                      <EmptyState glyph="🐈" title="No apps yet." action={<button className="btn btn-primary" onClick={() => setAddOpen({})}>Add your first app</button>}>
                        Sign in once and every agent you allow can use it.
                      </EmptyState>
                    ) : <AppsList map={map} onOpen={setOpenApp} />}
                  </section>
                  <section id="credentials" className="dashboard-section">{credentialsSection()}</section>
                </>
              ) : view === 'agents' ? (
                <>
                  <div className="pagehead pagehead-actions">
                    <div className="pagehead-copy">
                      <h1>Agents</h1>
                      <div className="summary">
                        <b>{machineAgents.length}</b> agent{machineAgents.length === 1 ? '' : 's'}<span className="sep">·</span>
                        <b>{running}</b> server{running === 1 ? '' : 's'} running
                      </div>
                    </div>
                    <div className="pagehead-meta">{gateway && <GatewayBar gateway={gateway} />}</div>
                  </div>
                  <section id="agents" className="dashboard-section">
                    <ConnectedAgents agents={machineAgents} servers={servers ?? []} onChange={refreshAgents} />
                  </section>
                </>
              ) : view === 'tools' ? (
                <>
                  <div className="pagebar"><h1>Tools</h1>{addButton}</div>
                  <p className="small muted pagebar-sub">Programs and MCP servers on this computer. Anything you sign in to is under Apps.</p>
                  <UpdatesSection
                    servers={servers}
                    token={gateway?.token}
                    toolUpdates={toolUpdates}
                    onFinished={() => { void refresh(); refreshInventory(); void api.checkToolUpdates().then(setToolUpdates).catch(() => {}); }}
                  />
                  <section id="mcp-servers" className="dashboard-section is-short">
                    <div className="section-title">MCP servers</div>
                    {servers === null ? <div className="list-row small muted">Loading servers…</div>
                      : toolServers.length ? <div className="panel"><div className="list">{toolServers.map(s => serverRow(s))}</div></div>
                        : <div className="list-row small muted">None yet. Servers that sign in to something are under Apps.</div>}
                  </section>
                  <section id="cli" className="dashboard-section">
                    <CliSection key={clis === null ? 'loading' : 'ready'} token={gateway?.token} requests={cliRequests} onRequestsChange={refreshCliRequests} />
                  </section>
                </>
              ) : view === 'people' ? (
                <>
                  <div className="pagehead">
                    <div>
                      <h1>Team</h1>
                      <p>Teammates who reach this gateway over team access, each with their own token scoped to the servers and tools you choose.</p>
                    </div>
                  </div>
                  <PeopleSection people={people} servers={servers ?? []} onChange={refreshAgents} onOpenSettings={() => openView('settings')} />
                </>
              ) : view === 'analytics' ? (
                <AnalyticsView stats={stats} servers={servers ?? []} registry={registry} />
              ) : (
                <SettingsView gateway={gateway} version={version} u={updater} usageReports={usageReports} />
              )}
            </ErrorBoundary>
          </main>
        </div>
      </div>

      {addOpen && (
        <AddDialog
          curated={registry}
          installed={(servers ?? []).map((s) => s.id)}
          token={gateway?.token}
          query={addOpen.query}
          focusId={addOpen.focusId}
          adding={adding}
          onPick={handlePick}
          onPrefer={preferInstead}
          onBack={() => setAdding(null)}
          onClose={() => { setAdding(null); setAddOpen(null); }}
          onAdded={(id) => { setAdding(null); setAddOpen(null); revealServer(id); void refresh(); }}
          onCliDone={refreshInventory}
        />
      )}
      {oauthApp && (
        <OAuthAppDialog
          name={oauthApp.name}
          info={oauthApp.info}
          token={gateway?.token}
          onClose={() => setOauthApp(null)}
          onSaved={() => {
            const pending = oauthApp;
            setOauthApp(null);
            toast.show(`${pending.name} sign-in is set up`, 'success');
            // Straight on to the thing the user was trying to do: add
            // the server, or retry the sign-in of one already added.
            if (pending.entry) void quickAddOAuth(pending.entry, pending.hasTokenConnection);
            else if (pending.serverId) {
              const popup = reserveAuthWindow();
              void api.authorize(pending.serverId).then(
                (st) => { openAuth(st.authUrl, popup); if (st.authUrl) setStage({ serverId: st.id, authUrl: st.authUrl }); void refresh(); },
                () => { openAuth(undefined, popup); toast.show(`Could not start sign-in for ${pending.name}`, 'error'); },
              );
            }
          }}
        />
      )}
      {tokenTarget && (
        <TokenDialog
          name={tokenTarget.name}
          label={tokenTarget.label}
          url={tokenTarget.url}
          onClose={() => setTokenTarget(null)}
          onSubmit={async (token) => {
            if (tokenTarget.id) {
              const status = await api.setToken(tokenTarget.id, token);
              if (status.state === 'authorizing') throw new Error('token rejected');
              toast.show(`Connected ${tokenTarget.name}`, 'success');
            } else if (tokenTarget.entry) {
              const e = tokenTarget.entry;
              const status = await api.add({
                id: e.id, name: e.name, runtime: 'remote', command: '',
                url: e.url, transport: e.transport ?? 'http', auth: 'token', token, enabled: true,
              });
              if (status.state === 'authorizing') throw new Error(status.error ?? 'token rejected');
              trackManagerFeature('server_added');
              revealServer(e.id);
              toast.show(`Connected ${e.name}`, 'success');
            }
            setTokenTarget(null);
            void refresh();
          }}
        />
      )}

      {/* Outside `.app-main`, so the rule and its two ends reach the window's
          edges instead of stopping at the 1080px reading column. It is a rail
          the whole window sits on, the mirror of the top bar. */}
      <div className="footer" hidden={!!stage}>
        <div className="footer-in">
          <span>
            Local-first · MIT · made with <Heart /> by Nekko Labs Community
          </span>
          <div className="spacer" style={{ flex: 1 }} />
          {/* Docs live on hypergate.app. The license notices ship with the app
              (public/licenses.html), so they stay reachable offline. */}
          <span className="foot-licenses">
            <a href="https://hypergate.app/docs/" target="_blank" rel="noreferrer">Docs</a>
            {' · '}<a href="/licenses.html" target="_blank" rel="noreferrer">Licenses</a>
          </span>
          <a
            className="foot-gh"
            href="https://github.com/nekko-labs/hypergate"
            target="_blank"
            rel="noreferrer"
            title="nekko-labs/hypergate on GitHub"
            aria-label="Hypergate on GitHub"
          >
            <GitHubMark />
          </a>
        </div>
      </div>
    </div>
  );
}

/**
 * "What should the close button do?" — asked once, in the window being closed.
 *
 * Closing a desktop app usually means *close*, but closing this one could also
 * mean stopping a gateway that other agents are mid-call on. Both readings are
 * reasonable, so the first close asks instead of guessing, and the answer is
 * kept (changeable later in Settings → Startup & desktop).
 *
 * The shell drives it: on a close request with no preference recorded it calls
 * `__hypergateAskClose()` rather than closing, and waits for the answer over
 * wry's IPC channel. In a browser tab neither side exists, so nothing here ever
 * fires — the browser's own close button is the browser's business.
 */
function CloseChoice() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const reply = (message: string): void => (window as HypergateWindow).ipc?.postMessage(message);

  useEffect(() => {
    const w = window as HypergateWindow;
    w.__hypergateAskClose = () => {
      setOpen(true);
      // Tell the shell the question is on screen. It gives up and closes the
      // window if nothing answers — a page that failed to load must not be able
      // to trap it — and that deadline has to stop running the moment there is
      // a human reading the dialog.
      w.ipc?.postMessage('close:asking');
    };
    return () => { delete w.__hypergateAskClose; };
  }, []);

  const decide = async (action: 'tray' | 'quit') => {
    setBusy(true);
    // Save first: if the window is about to go away, the answer must already be
    // on disk, or the next close asks all over again.
    await api.updateSettings({ closeAction: action }).catch(() => {});
    setBusy(false);
    setOpen(false);
    reply(`close:${action}`);
  };

  const cancel = () => {
    setOpen(false);
    reply('close:cancel');
  };

  if (!open) return null;
  return (
    <Dialog
      title={<><GateMark />When you close this window…</>}
      onClose={cancel}
      width={520}
      description={<>Hypergate can stay in the tray with the gateway running, so your agents keep their tools — or shut down completely. We'll remember which you pick; you can change it in <b>Settings → Startup &amp; desktop</b>.</>}
    >
      <div className="modal-choices">
        <button className="choice" disabled={busy} onClick={() => void decide('tray')}>
          <span className="choice-t">Keep running in the tray</span>
          <span className="choice-d small muted">The window closes. The gateway and every managed server stay up.</span>
        </button>
        <button className="choice choice-warn" disabled={busy} onClick={() => void decide('quit')}>
          <span className="choice-t">Quit and stop the server</span>
          <span className="choice-d small muted">Closes the window, stops the gateway, and stops every managed server.</span>
        </button>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn sm btn-ghost" onClick={cancel} disabled={busy}>Don't close</button>
      </div>
    </Dialog>
  );
}

/** A small filled heart, standing in for the word "love" in the footer. */
function Heart() {
  return (
    <svg
      className="heart" viewBox="0 0 24 24" width="12" height="12"
      aria-label="love" role="img" fill="currentColor"
    >
      <path d="M12 21.35 10.55 20.03C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z" />
    </svg>
  );
}

function NavIcon({ view }: { view: View }) {
  if (view === 'map') {
    return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="2.75" /><circle cx="3.75" cy="5" r="1.25" /><circle cx="3.75" cy="15" r="1.25" /><circle cx="16.25" cy="5" r="1.25" /><circle cx="16.25" cy="15" r="1.25" /><path d="M4.8 5.8 7.8 8.200M4.8 14.200l3-2.400M15.2 5.800l-3 2.400M15.2 14.200l-3-2.4" /></svg>;
  }
  if (view === 'apps') {
    return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="3.5" y="3.5" width="5" height="5" rx="1.3" /><rect x="11.5" y="3.5" width="5" height="5" rx="1.3" /><rect x="3.5" y="11.5" width="5" height="5" rx="1.3" /><rect x="11.5" y="11.5" width="5" height="5" rx="1.3" /></svg>;
  }
  if (view === 'agents') {
    return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="3.5" y="6.5" width="13" height="9.5" rx="2.5" /><path d="M10 6.500V3.500M7.5 10.500v1.500M12.5 10.500v1.5" /></svg>;
  }
  if (view === 'tools') {
    return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="4" width="15" height="12" rx="2" /><path d="m5.8 8 2.4 2-2.4 2M10.5 12.500h3.5" /></svg>;
  }
  if (view === 'analytics') {
    return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 15.5V11m6 4.5v-11m6 11V8" /></svg>;
  }
  if (view === 'people') {
    return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="7.5" cy="7" r="2.75" /><path d="M2.5 16c.4-2.8 2.4-4.5 5-4.5s4.6 1.7 5 4.5" /><path d="M12.5 4.6a2.6 2.6 0 0 1 0 4.9M14.5 11.8c1.6.6 2.7 2 3 4.2" /></svg>;
  }
  return <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="3" /><path d="M10 2.5v2m0 11v2m7.5-7.5h-2m-11 0h-2m12.8-5.3-1.4 1.4M6.1 13.9l-1.4 1.4m10.6 0-1.4-1.4M6.1 6.1 4.7 4.7" /></svg>;
}

/** The official GitHub mark — the one footer link that needs no label. */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" focusable="false" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.15 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** Keep the version slot compact; notes and actions belong in the disclosure. */
function VersionBox({ version, u, onOpenUpdates }: { version: string; u: Updater; onOpenUpdates: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const titleId = useId();
  const { info, stage, progress } = u;
  const ready = stage === 'staged';
  const offered = stage === 'available' || ready;
  const busy = stage === 'downloading' || stage === 'installing';
  const failed = stage === 'failed';
  const canOpen = offered || busy || failed;
  const expanded = canOpen && open;
  const latest = info?.latest ?? progress?.version;
  // One word for the whole job, fetch included: it is an update, not a download.
  const label = ready ? 'Ready to update' : offered ? 'Update available' : failed ? 'Update failed' : 'Updating';

  useEffect(() => {
    if (!canOpen) setOpen(false);
  }, [canOpen]);
  useEffect(() => {
    if (!expanded) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setOpen(false);
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [expanded]);

  if (!version) return null;
  const pct = progress?.fraction != null ? Math.round(progress.fraction * 100) : undefined;
  const buttonTitle = latest ? `${label} v${latest}` : label;
  return (
    <div className="verbox" ref={root}>
      {canOpen ? (
        <button ref={trigger} type="button" className={`chip vb-trigger${failed ? ' chip-bad' : ''}`}
          aria-label={buttonTitle} aria-expanded={expanded} aria-controls={panelId} title={buttonTitle}
          onClick={() => setOpen((v) => !v)}>
          <span className="vb-update-icon" aria-hidden="true">{busy ? <Spinner /> : failed ? '!' : '↑'}</span>
          {latest && <b>v{latest}</b>}<span className={latest ? "vb-trigger-label" : undefined}>{label}</span>
          <DropdownChevron />
        </button>
      ) : stage === 'installed' ? (
        <button className="chip chip-done" onClick={u.dismissResult} title="Dismiss">✓ Updated to v{version}</button>
      ) : stage === 'checking' ? (
        <span className="chip vb-busy" role="status"><Spinner /> Checking…</span>
      ) : (
        <button className="chip vb-ver" onClick={() => void u.check(true)} aria-label="Check for updates"
          title={info?.checkedAt ? `v${version} · Last checked ${fmtRel(info.checkedAt)}` : `v${version}`}>
          <span className="vb-current">v{version}</span><span className="vb-check">Check for updates</span>
        </button>
      )}
      {canOpen && (
        <section id={panelId} className="vb-panel no-drag" aria-labelledby={titleId} hidden={!expanded}>
          <header className="vb-panel-head">
            <div><div className="vb-kicker">Hypergate updates</div><h2 id={titleId}>{label}{latest ? ` · v${latest}` : ''}</h2></div>
            <CloseButton label="Close update dropdown" onClick={() => { setOpen(false); trigger.current?.focus(); }} />
          </header>
          {busy && <div className="vb-busy vb-job" role="status">
            <ProgressBar fraction={stage === 'downloading' ? progress?.fraction : undefined} />
            <span>{stage === 'installing' ? 'Restarting' : pct != null ? `${pct}%` : fmtBytes(progress?.received ?? 0)}</span>
          </div>}
          {failed && <p className="vb-error" role="alert">{u.error ?? 'The update failed.'}</p>}
          {latest && <>
            <div className="vb-notes" role="region" aria-label="What’s new" tabIndex={0}>
              <h3>What’s new</h3>
              {info?.releaseNotes ? <ReleaseNotes text={info.releaseNotes} /> : <p>Release notes aren’t available here for this version.</p>}
            </div>
            {info?.releaseUrl && <a className="vb-release-link" href={info.releaseUrl} target="_blank" rel="noreferrer">View full release on GitHub ↗</a>}
          </>}
          {!busy && <footer className="vb-actions">
            {failed ? <>
              {info?.canApply && <button className="btn sm btn-primary" onClick={() => void u.install()}>Retry</button>}
              <button className="btn sm" onClick={() => { setOpen(false); onOpenUpdates(); }}>Details</button>
            </> : <>
              {!info?.canApply ? <button className="btn sm btn-accent" onClick={() => { setOpen(false); onOpenUpdates(); }}>How to update</button>
                : <button className="btn sm btn-primary" onClick={() => void u.install()}
                  title={info.downloadSize && !ready ? fmtBytes(info.downloadSize) : undefined}>{ready ? 'Restart to update' : 'Update'}</button>}
              <button className="btn sm btn-ghost" onClick={() => void u.skip()}>Skip</button>
            </>}
          </footer>}
        </section>
      )}
    </div>
  );
}

/** Keep remote HTML inert and never fetch images from release notes. */
function ReleaseNotes({ text }: { text: string }) {
  return <Markdown options={{
    disableParsingRawHTML: true,
    overrides: {
      h1: { component: 'h4' }, h2: { component: 'h4' }, h3: { component: 'h4' },
      h5: { component: 'h4' }, h6: { component: 'h4' },
      code: ({ children }: React.ComponentProps<'code'>) => <code>{children}</code>,
      img: ({ alt }: { alt?: string }) => <>{alt}</>,
      a: ({ href, children }: React.ComponentProps<'a'>) => href?.startsWith('https://')
        ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>,
    },
  }}>{text}</Markdown>;
}

/** A small indeterminate spinner, for the states that are genuinely waiting. */
function Spinner() {
  return (
    <svg className="spin" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.5" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The bar. Determinate while bytes are arriving, indeterminate once the install
 * starts, because at that point the daemon reporting progress is the thing being
 * replaced — a percentage there would be invented.
 */
function ProgressBar({ fraction }: { fraction?: number }) {
  const known = fraction != null;
  return (
    <span
      className={`vb-bar${known ? '' : ' indet'}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(fraction * 100) : undefined}
    >
      <span className="vb-bar-fill" style={known ? { transform: `scaleX(${Math.max(0.03, fraction)})` } : undefined} />
    </span>
  );
}

/**
 * Whether the thing serving this page is well, and the way to turn it off.
 *
 * It says "server healthy" rather than "daemon up" because that is the question
 * being answered — is the gateway serving? — and because "daemon" is a word for
 * the implementation, not for what the user has running. Stop lives here, on
 * hover, for the same reason the update check lives next to the version: the
 * control belongs beside the state it changes. It stays hidden until you reach
 * for it (and is always visible on touch, where there is no hover), so the one
 * button that ends the session isn't sitting a stray click away.
 */
function ServerHealth({ offline, gateway }: { offline: boolean; gateway: GatewayInfo | null }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // A daemon that went down has nothing left to confirm against.
  useEffect(() => { if (offline) { setConfirming(false); setErr(null); } }, [offline]);

  const stop = async () => {
    if (!gateway?.token) { setErr('No gateway token — reload the page.'); return; }
    setBusy(true);
    setErr(null);
    try {
      await api.shutdown(gateway.token);
      setConfirming(false);
    } catch {
      setErr('The daemon refused the request.');
    }
    setBusy(false);
  };

  if (offline) {
    return (
      <span className="pill pill-errored"><span className="dot" />server offline</span>
    );
  }
  return (
    <span className="healthbox">
      <span className="pill pill-ready"><span className="dot" />server healthy</span>
      {confirming ? (
        <span className="hb-actions">
          <button className="btn sm btn-danger" onClick={() => void stop()} disabled={busy}>
            {busy ? 'Stopping…' : 'Stop it'}
          </button>
          <button className="btn sm btn-ghost" onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
        </span>
      ) : (
        <button
          className="btn sm btn-ghost hb-stop"
          title="Stop the gateway and every managed server"
          onClick={() => setConfirming(true)}
        >
          Stop server
        </button>
      )}
      {err && <span className="small hb-err">{err}</span>}
    </span>
  );
}

/**
 * The gateway endpoint itself: URL + the master token. It sits beside the page
 * title so the server roster remains the first full-width working surface.
 */
function GatewayBar({ gateway }: { gateway: GatewayInfo }) {
  const [copied, copy] = useCopy();
  const [showToken, setShowToken] = useState(false);
  const token = gateway.token ?? '';
  return (
    <div className="gwbar" aria-label="Gateway credentials">
      <div className="gw-field">
        <span className="glabel"><span className="dot-grad" />Gateway</span>
        <span className="url" title={gateway.url}>{gateway.url}</span>
        <button className="btn sm" aria-label="Copy gateway URL" onClick={() => copy('url', gateway.url)}>{copied === 'url' ? 'Copied!' : 'Copy'}</button>
      </div>
      <div className="gw-field">
        <span className="glabel">Token</span>
        <span className="tok" title="Full-access master token">{showToken ? token.slice(0, 12) + '…' : '••••••'}</span>
        <button className="btn sm btn-ghost" aria-pressed={showToken} onClick={() => setShowToken(!showToken)}>{showToken ? 'Hide' : 'Show'}</button>
        <button className="btn sm" aria-label="Copy master token" onClick={() => copy('token', token)}>{copied === 'token' ? 'Copied!' : 'Copy'}</button>
      </div>
    </div>
  );
}

const STATE_PILL: Record<string, string> = {
  ready: 'pill-ready',
  starting: 'pill-starting',
  errored: 'pill-errored',
  stopped: 'pill-stopped',
  authorizing: 'pill-authorizing',
};

/**
 * The two row actions that need no words: cycle it, or throw it away. Both are
 * universally read as icons, and dropping the labels keeps a long action row
 * from pushing the useful controls off the edge. They carry no box either: in
 * a row that already holds pills, chips and a switch, a bordered button is a
 * fourth kind of thing competing for the same glance, so the glyph is the
 * control and the semantic tint (amber = cycle, red = destroy) arrives on
 * hover. Every icon button keeps a title + aria-label so the intent survives
 * without the glyph.
 */
function Icon({ name }: { name: 'restart' | 'trash' }) {
  return (
    <svg
      viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
    >
      {name === 'restart' ? (
        <>
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </>
      ) : (
        <>
          <path d="M3 6h18" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          <path d="M10 11v6M14 11v6" />
        </>
      )}
    </svg>
  );
}

function IconBtn({
  icon, label, tone, onClick, disabled,
}: {
  icon: 'restart' | 'trash'; label: string; tone: 'warn' | 'danger';
  onClick: () => void; disabled?: boolean;
}) {
  return (
    <button className={`btn sm btn-icon btn-${tone}`} title={label} aria-label={label} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  );
}

/** The disclosure caret on an expandable row: a chevron that turns as it opens. */
function Caret({ open }: { open: boolean }) {
  return (
    <svg
      className={`row-caret ${open ? 'open' : ''}`} viewBox="0 0 24 24" width="13" height="13"
      aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"
    >
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

/**
 * A list row that opens.
 *
 * The row itself is the disclosure: everything about the thing lives inside it
 * rather than behind a button per topic (Logs, Agents, Tools: three buttons
 * that each answered "tell me more about this row"). The head stays the
 * summary you scan the list with, and one click anywhere on it swaps in the
 * whole story.
 *
 * The click target is the head, not a wrapping `<button>`: the head holds
 * switches, inputs and links, and interactive content inside a button is
 * neither valid nor navigable. The caret is the real control for the keyboard
 * and for assistive tech; clicking the head is the mouse's shortcut to it.
 */
function ExpandRow({
  open, onToggle, label, head, sub, actions, className, revealKey, animated = false, children,
}: {
  open: boolean;
  onToggle: () => void;
  /** What this row is, for the caret's accessible name. */
  label: string;
  /** The summary: pills, name, chips. */
  head: ReactNode;
  /** Anything that stays under the head in both states (a note, the last log line). */
  sub?: ReactNode;
  /** The controls, kept out of the click target. */
  actions?: ReactNode;
  animated?: boolean;
  /** Extra classes on the row, e.g. a transient highlight from a deep link. */
  className?: string;
  /** Marks the row so something that was just added can be scrolled to (see revealRow). */
  revealKey?: string;
  children: ReactNode;
}) {
  const panelId = useId();
  return (
    <div className={`list-row expandable ${open ? 'open' : ''} ${className ?? ''}`} data-reveal={revealKey}>
      <div className="row-top" onClick={onToggle}>
        <div className="list-head between">
          <div className="row wrap-gap row-ident">
            <button
              className="caret-btn"
              aria-expanded={open}
              aria-controls={panelId}
              aria-label={`${open ? 'Hide' : 'Show'} details for ${label}`}
              onClick={(e) => { e.stopPropagation(); onToggle(); }}
            >
              <Caret open={open} />
            </button>
            {head}
          </div>
          {/* Clicks on a control are about the thing, not about the row. */}
          {actions && <div className="row row-actions" onClick={(e) => e.stopPropagation()}>{actions}</div>}
        </div>
        {sub}
      </div>
      {open && (animated ? (
        <div className="agent-detail-reveal"><div className="agent-detail-clip">
          <RowDetail id={panelId}>{children}</RowDetail>
        </div></div>
      ) : <RowDetail id={panelId}>{children}</RowDetail>)}
    </div>
  );
}

/** The opened half of a row, brought into view when it lands below the fold. */
function RowDetail({ id, children }: { id: string; children: ReactNode }) {
  const reveal = useRevealOnMount<HTMLDivElement>();
  return <div className="row-detail" id={id} ref={reveal}>{children}</div>;
}

/** One labelled section inside an opened row. */
function SignInPermissionsBlock({ s, token, onChange }: { s: ServerStatus; token?: string; onChange: () => void }) {
  const auth = { reserve: reserveAuthWindow, open: openAuth };
  // The block's own heading only appears for a sign-in that has permissions.
  const [has, setHas] = useState(false);
  useEffect(() => {
    let live = true;
    void api.serverPermissions(s.id).then((v) => { if (live) setHas(!!v && v.permissions.length > 0); });
    return () => { live = false; };
  }, [s.id]);
  if (!has) return null;
  return (
    <Block label="Permissions">
      <SignInPermissions s={s} token={token} auth={auth} onChange={onChange} />
    </Block>
  );
}

function Block({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <section className="detail-block">
      <div className="detail-label">{label}</div>
      {children}
    </section>
  );
}

/**
 * A server's stderr, tailed while the row is open.
 *
 * Follows the newest line the way a terminal does, but only while you are
 * already at the bottom: scrolling up to read something is a decision, and a
 * pane that yanks you back two seconds later is unusable.
 */
function LogPane({ lines }: { lines: string[] | null }) {
  if (!lines) return <div className="small muted logs-note" role="status">Reading the log…</div>;
  return <LogConsole lines={lines} />;
}

async function authorizeServer(s: ServerStatus, onToken: (s: ServerStatus) => void, onOAuthApp: (s: ServerStatus) => void,
  onChange: () => void, toast: ReturnType<typeof useToast>, onStarted: (stage: { serverId: string; authUrl?: string }) => void) {
  if (s.runtime === 'remote' && s.state === 'authorizing' && s.auth === 'token') {
    onToken(s);
    return;
  }
  const popup = reserveAuthWindow();
  const st = await api.authorize(s.id).catch(() => null);
  openAuth(st?.authUrl, popup);
  // A grant that still works connects at once, with no page to open.
  if (st?.authUrl || st?.state === 'ready') onStarted({ serverId: s.id, authUrl: st.authUrl });
  else {
    // No URL usually means there was no client to authorize with. That is a
    // setup step, not a failure, so offer it rather than reporting a dead end.
    const info = await api.oauthApp(s.id).catch(() => null);
    if (info?.requirement && !info.configured) onOAuthApp(s);
    else toast.show(`Could not start sign-in for ${s.name}`, 'error');
  }
  onChange();
}

function ServerRow({ s, agents, token, forceOpen, onChange, onToken, onOAuthApp, onSignInStarted }: {
  s: ServerStatus;
  /** A `#connect/<id>` link asked for this row: open it. */
  forceOpen?: boolean;
  agents: AgentClientInfo[];
  token?: string;
  onChange: () => void;
  onToken: (server: ServerStatus) => void;
  /** Open the one-time OAuth app setup for a provider that needs one. */
  onOAuthApp: (server: ServerStatus) => void;
  onSignInStarted: (stage: { serverId: string; authUrl?: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  const [logs, setLogs] = useState<string[] | null>(null);
  const [armed, setArmed] = useState(false);
  const toast = useToast();
  const allowedBy = agents.filter((a) => a.servers === '*' || a.servers.includes(s.id)).length;
  const busy = s.state === 'starting';
  const running = s.state === 'ready' || s.state === 'starting';
  const isRemote = s.runtime === 'remote';
  const authorizing = s.state === 'authorizing';
  const act = async (action: 'start' | 'stop' | 'restart') => {
    try {
      const result = await api.action(s.id, action);
      if (action === 'stop' && result.state === 'stopped') {
        trackManagerFeature('server_stopped');
      } else if (result.state === 'ready') {
        if (action === 'start') trackManagerFeature('server_started');
        if (action === 'restart') trackManagerFeature('server_restarted');
      }
      toast.show(`${action === 'stop' ? 'Stopped' : action === 'restart' ? 'Restarted' : 'Started'} ${s.name}`, 'success');
    } catch {
      toast.show(`Could not ${action} ${s.name}`, 'error');
    }
    onChange();
  };
  const signIn = async () => {
    await authorizeServer(s, onToken, onOAuthApp, onChange, toast, onSignInStarted);
  };

  // Open rows tail the log. The list poll carries the last line for the
  // collapsed rows, but a window onto the output is only worth opening if it
  // keeps up with what the server is saying.
  useEffect(() => {
    if (!open) { setLogs(null); return; }
    let live = true;
    const pull = () => api.logs(s.id).then((r) => { if (live) setLogs(r.logs); }).catch(() => {});
    void pull();
    const t = setInterval(pull, 3000);
    return () => { live = false; clearInterval(t); };
  }, [open, s.id]);

  return (
    <ExpandRow
      open={open}
      onToggle={() => setOpen((v) => !v)}
      label={s.name}
      revealKey={`server:${s.id}`}
      head={
        <>
          <span className={`pill ${STATE_PILL[s.state] ?? 'pill-stopped'}`}><span className="dot" />{s.state}</span>
          <span className="server-name">{s.name}</span>
          <span className="chip">{RUNTIME_CHIP[s.runtime] ?? '💻 local'}</span>
          {isRemote && s.url && <span className="chip mono" title={s.url}>{new URL(s.url).host}</span>}
          <AccountChip s={s} />
          {s.updateAvailable && s.latestVersion && (
            <span className="chip chip-update" title={`v${s.latestVersion} is out. Change the server's pinned version to take it.`}>
              v{s.latestVersion} available
            </span>
          )}
          {/* Counts are facts about the row, not buttons: the row itself is
              what opens, and it opens onto both of these in full. */}
          <span className="row-meta small muted">
            {s.state === 'ready' && <span>{s.tools.length} tool{s.tools.length === 1 ? '' : 's'}</span>}
            {agents.length > 0 && (
              <span
                style={allowedBy === 0 ? { color: 'var(--warning)' } : undefined}
                title="Connected agents allowed to use this server through the gateway"
              >
                {allowedBy === 0 ? 'no agents' : `${allowedBy}/${agents.length} agents`}
              </span>
            )}
          </span>
          {s.restarts > 0 && <span className="chip">{s.restarts} restarts</span>}
        </>
      }
      sub={
        <>
          {authorizing && (
            <p className="small muted row-note">
              {s.auth === 'token' ? <>Paste a new token to reconnect {s.name}.</> : <>Waiting for sign-in. Click <b>Sign in</b> to open {s.name} in your browser.</>}
            </p>
          )}
          {s.error && !authorizing && <p className="small row-note" style={{ color: 'var(--danger)' }}>{s.error}</p>}
          {/* What the server said last, where the Logs button used to be. An
              errored row already carries the sentence that matters; the log
              line under it would be the same news in a duller voice. */}
          {!open && !s.error && s.lastLog && <div className="row-lastlog mono" title={s.lastLog}>{s.lastLog}</div>}
        </>
      }
      actions={
        <>
          {authorizing ? (
            <button className="btn sm btn-primary" onClick={() => void signIn()}>{s.auth === 'token' ? '🔑 Enter token' : '🔐 Sign in'}</button>
          ) : (
            /* Up/down is one bit of state, so it gets one control. It reads as on
               while starting — that is where the click is taking it — and stays
               disabled until the daemon settles, which the state pill narrates. */
            <button
              role="switch"
              aria-checked={running}
              aria-label={running ? `Stop ${s.name}` : `Start ${s.name}`}
              title={running ? `Stop ${s.name}` : `Start ${s.name}`}
              className={`toggle sm toggle-go ${running ? 'on' : ''}`}
              disabled={busy}
              onClick={() => void act(running ? 'stop' : 'start')}
            >
              <span className="knob" />
            </button>
          )}
          {!authorizing && (
            <IconBtn icon="restart" label={`Restart ${s.name}`} tone="warn" onClick={() => void act('restart')} disabled={busy} />
          )}
          {/* Remove takes the sign-in with it, so the trash asks once. Two
              clicks in the same spot, not a modal — the cost of a misclick is
              a re-authorization, not a lost afternoon. */}
          {armed ? (
            <>
              <button
                className="btn sm btn-danger"
                onClick={() => {
                  void api.remove(s.id).then(
                    () => { toast.show(`Removed ${s.name}`, 'success'); onChange(); },
                    () => toast.show(`Could not remove ${s.name}`, 'error'),
                  );
                }}
                title={`Remove ${s.name}${isRemote ? ' and delete its stored sign-in' : ''}`}
              >
                {isRemote ? 'Remove & sign out' : 'Remove'}
              </button>
              <button className="btn sm" onClick={() => setArmed(false)}>Cancel</button>
            </>
          ) : (
            <IconBtn icon="trash" label={`Remove ${s.name}`} tone="danger" onClick={() => setArmed(true)} />
          )}
        </>
      }
    >
      {s.tools.length > 0 && (
        <Block label={<>Tools <span className="dl-count">{s.tools.length}</span></>}>
          <ToolList serverId={s.id} tools={s.toolDetails ?? s.tools.map((name) => ({ name }))} />
        </Block>
      )}
      {isRemote && s.state !== 'authorizing' && (
        <SignInPermissionsBlock s={s} token={token} onChange={onChange} />
      )}
      {agents.length > 0 && (
        <Block label={<>Agents <span className="dl-count">{allowedBy}/{agents.length}</span></>}>
          <ServerAgents server={s} agents={agents} onChange={onChange} />
        </Block>
      )}
      <Block label={<>Logs {isRemote && <span className="dl-note">A cloud server runs on its provider's machine, so it has no local output</span>}</>}>
        <LogPane lines={logs} />
      </Block>
    </ExpandRow>
  );
}

/**
 * Which account a signed-in server is signed in as.
 *
 * "Connected" is only half of what you want to know about a remote server —
 * the other half is *whose* account the agent is acting through, since that is
 * what decides which repos, issues or projects it can see. Shown right on the
 * row, next to the state, because that is where you look when something comes
 * back empty and you start to wonder which account you signed in with.
 *
 * When the provider hands out an opaque token and offers no identity endpoint,
 * this says "signed in" and stops there. That is the honest answer; inventing a
 * name from the server's own title would be worse than admitting we don't know.
 */
function AccountChip({ s }: { s: ServerStatus }) {
  if (!s.signedIn) return null;
  const a = s.account;
  if (!a) {
    return <span className="chip chip-account" title="Signed in — this provider doesn't say which account">👤 signed in</span>;
  }
  // A raw subject id is a UUID as often as not; keep the row readable and put
  // the whole thing in the tooltip.
  const opaque = !a.email && !a.name && a.label.length > 14 && !a.label.includes('@') && !a.label.includes(' ');
  const shown = opaque ? `${a.label.slice(0, 10)}…` : a.label;
  const detail = [a.email, a.name, a.org && `org: ${a.org}`, a.subject && `id: ${a.subject}`]
    .filter(Boolean)
    .join(' · ');
  // `source` is required by the type, but it arrives as parsed JSON from a
  // keychain entry an older build may have written — and a missing field here
  // used to take down the entire page, not just this chip.
  const from = a.source ? ` (from the ${a.source.replace('_', ' ')})` : '';
  return (
    <span className="chip chip-account" title={`Signed in as ${a.label}${detail ? ` — ${detail}` : ''}${from}`}>
      👤 {shown}
      {a.org && <span className="muted"> · {a.org}</span>}
    </span>
  );
}

/**
 * "Agents" panel on a server row: which connected agents may reach *this* server
 * through the gateway, one switch each. The same permission the agent rows edit,
 * read from the server's side, which is how you think about it when you've just
 * added a server and want only one agent to see it.
 *
 * An agent scoped to all servers shows on but says so: turning this server off
 * for it pins it to the servers that exist today (the daemon expands `'*'` into
 * that list), and quietly changing what "all servers" means later would be the
 * worse surprise.
 */
function ServerAgents({ server, agents, onChange }: { server: ServerStatus; agents: AgentClientInfo[]; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const flip = async (agent: AgentClientInfo, allowed: boolean) => {
    setBusy(agent.id);
    setErr(null);
    try {
      await api.setAgentServer(agent.id, server.id, allowed);
    } catch {
      setErr(`Could not change ${agent.name}'s access to ${server.name}.`);
    }
    setBusy(null);
    onChange();
  };
  const anyWildcard = agents.some((a) => a.servers === '*');
  return (
    <div className="perm-panel">
      <div className="small muted">
        Which connected agents may use <b>{server.name}</b> through the gateway. Off means its tools are hidden from
        that agent, and a call to them is refused.
      </div>
      {agents.map((a) => {
        const on = a.servers === '*' || a.servers.includes(server.id);
        return (
          <div key={a.id} className="perm-toggle-row">
            <div className="row" style={{ gap: 8, minWidth: 0 }}>
              <AgentMark id={a.target} name={a.name} small />
              <span className="setting-label">{a.name}</span>
              {a.servers === '*' ? (
                <span className="chip chip-accent">all servers</span>
              ) : (
                <span className="chip">{a.servers.length} server{a.servers.length === 1 ? '' : 's'}</span>
              )}
            </div>
            <button
              role="switch"
              aria-checked={on}
              aria-label={`${a.name} may use ${server.name}`}
              className={`toggle ${on ? 'on' : ''}`}
              disabled={busy === a.id}
              onClick={() => void flip(a, !on)}
            >
              <span className="knob" />
            </button>
          </div>
        );
      })}
      {anyWildcard && (
        <div className="small muted">
          Turning this off for an <b>all servers</b> agent pins that agent to the servers configured right now, so it
          won't automatically pick up ones you add later.
        </div>
      )}
      {err && <div className="small" style={{ color: 'var(--danger)' }}>{err}</div>}
    </div>
  );
}

// ── the credential vault ─────────────────────────────────────────────────────

/**
 * "Credentials": the vault of API keys and access tokens for the CLIs and MCP
 * servers agents use. Values live in the OS keychain and never come back over
 * the API, so every row shows metadata + a masked hint. Rolling and deleting
 * live here; per-agent grants mirror the per-server switches.
 */
function CredentialsSection({ only, agents, token, onAgentsChange, authorize, requests, newKeys, onAddKey, onRequestsChange }: {
  /** On an app's own page: just these keys, without the vault's settings. */
  only?: string[];
  agents: AgentClientInfo[];
  /** Master gateway token — required for every vault mutation. */
  token?: string;
  onAgentsChange: () => void;
  /** What this machine can do about proving who is at the keyboard. */
  authorize?: AuthorizeCapability;
  /** Pending access requests, polled by the parent so the nav badge agrees. */
  requests: CredentialRequest[];
  /** Keys agents need that are not stored yet. */
  newKeys: NewKeyRequest[];
  onAddKey: (requestId: string) => void;
  onRequestsChange: () => void;
}) {
  const [creds, setCreds] = useState<CredentialInfo[] | null>(null);
  const [guides, setGuides] = useState<CredentialGuideInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    void api.credentials().then(setCreds).catch(() => setCreds([]));
    void api.credentialGuides().then(setGuides).catch(() => {});
  }, []);
  // Answering a request for a missing key adds a row from outside this section.
  useEffect(() => { load(); }, [load, newKeys.length]);

  // The credential a deep link asked us to focus. An agent's refusal hands the
  // user a URL, and landing on the page with fifty rows and no idea which one
  // was meant would waste the whole mechanism.
  const focusId = useCredentialDeepLink();
  const shown = only ? creds?.filter((c) => only.includes(c.id)) : creds;

  return (
    <>
      <div className="section-title">
        {only ? 'Keys' : 'Credentials'}
        <span className="rt">
          {!only && creds && creds.length > 0 && (
            <span className="small muted" style={{ marginRight: 8 }}>
              {creds.length} stored · {creds[0].storage === 'keychain' ? 'OS keychain' : 'file store'}
            </span>
          )}
          <button className="btn sm btn-primary" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : '+ Add credential'}</button>
        </span>
      </div>
      {!only && <>
      <p className="small muted section-sub">
        API keys and access tokens for the CLIs and MCP servers your agents use, kept in the OS keychain instead of
        config files. Grant each agent only the keys it needs; an allowed agent runs its commands through{' '}
        <span className="mono">hypergate run</span> instead of stopping to ask you to sign in, and with lockdown off it
        can also fetch a key through the gateway's <span className="mono">hypergate__credential_env</span> tool.
      </p>
      <LockdownToggle token={token} />
      {requests.length + newKeys.length > 0 && (
        <PendingRequests requests={requests} newKeys={newKeys} onAddKey={onAddKey} token={token} onChange={() => { onRequestsChange(); load(); onAgentsChange(); }} />
      )}
      <AmbientPanel token={token} onImported={load} />
      {creds && <GithubLoginPanel token={token} creds={creds} onStored={load} />}
      {creds && <NpmLoginPanel token={token} creds={creds} onStored={load} />}
      </>}
      {adding && <AddCredentialPanel guides={guides} creds={creds ?? []} token={token} onAdded={() => { setAdding(false); load(); onAgentsChange(); }} />}
      <div className="list">
        {!shown ? (
          <div className="list-row small muted">Loading credentials…</div>
        ) : shown.length === 0 ? (
          !adding && (
            <div className="list-row small muted">
              {only ? 'No key stored for this app.' : "No credentials stored yet. Add one and this machine's keys stop living in config files."}
            </div>
          )
        ) : (
          shown.map((c) => (
            <CredentialRow
              key={c.id}
              c={c}
              guides={guides}
              agents={agents}
              token={token}
              authorize={authorize}
              highlight={focusId === c.id}
              onChange={() => { load(); onAgentsChange(); }}
            />
          ))
        )}
      </div>
    </>
  );
}

/**
 * Read `#credentials/<id>/request` once on mount.
 *
 * The link in an agent's refusal has to survive being pasted into a terminal,
 * clicked, and opened in whichever frame the user has (the app window or a
 * browser tab), so it is a plain URL with a hash rather than a custom scheme.
 * The hash is consumed rather than left in place: it is a one-time instruction
 * about where to look, and leaving it would re-highlight the row on every
 * reload for the rest of the session.
 */
function useCredentialDeepLink(): string | undefined {
  const read = (): string | undefined => {
    const m = /^#credentials\/([^/]+)(?:\/request)?$/.exec(window.location.hash);
    return m ? decodeURIComponent(m[1]) : undefined;
  };
  const [id, setId] = useState<string | undefined>(read);
  // A link opened while the manager is already up changes only the hash, and a
  // `#connect/<id>` that fell through to credentials hands its id over this way.
  useEffect(() => {
    const onHash = () => { const next = read(); if (next) setId(next); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!id) return;
    // Scroll the section into view: the deep link's whole job.
    document.getElementById('credentials')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    history.replaceState(null, '', window.location.pathname + window.location.search);
    // The highlight is a pointer, not a state: fade it once it has been seen.
    const t = setTimeout(() => setId(undefined), 6000);
    return () => clearTimeout(t);
  }, [id]);
  return id;
}

/**
 * Agents waiting on a key.
 *
 * This is the half v1.7.0 was missing. Deny-by-default produced a refusal the
 * user never saw, so the agent's only remaining move was to ask them to paste
 * a secret by hand. Now the refusal lands here, naming who asked, for what, and
 * how long they have been stuck, with the two buttons that end it.
 */
function PendingRequests({ requests, newKeys, onAddKey, token, onChange }: {
  requests: CredentialRequest[];
  newKeys: NewKeyRequest[];
  onAddKey: (requestId: string) => void;
  token?: string;
  onChange: () => void;
}) {
  const reveal = useRevealOnMount<HTMLDivElement>();
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  const answer = async (r: CredentialRequest, approve: boolean) => {
    if (!token) return;
    setBusy(r.id);
    try {
      const res = await api.resolveCredentialRequest(r.id, approve, token);
      // Approving asks the OS to confirm a person is present, so a refusal there
      // is an outcome to report, not a failure: the request is still pending and
      // the button can simply be pressed again.
      if (approve && !res.granted && (res.consent === 'denied' || res.consent === 'error')) {
        toast.show(
          res.consent === 'denied'
            ? `Not granted: the confirmation was refused`
            : `Not granted: ${res.detail ?? 'the confirmation did not complete'}`,
          'error',
        );
        setBusy(null);
        return;
      }
      toast.show(
        approve
          ? res.granted
            ? res.consent === 'unavailable'
              ? `${r.agentName} can now fetch ${r.credentialName} (this machine cannot ask for confirmation)`
              : `${r.agentName} can now fetch ${r.credentialName}`
            : `Request cleared, but nothing was granted: the agent or the credential is gone`
          : `Denied ${r.agentName} access to ${r.credentialName}`,
        approve && res.granted ? 'success' : 'info',
      );
      onChange();
    } catch {
      toast.show('Could not answer the request', 'error');
    }
    setBusy(null);
  };

  const dismiss = async (r: NewKeyRequest) => {
    if (!token) return;
    setBusy(r.id);
    if (await newKeyApi.dismiss(r.id, token)) onChange();
    else toast.show('Could not dismiss the request', 'error');
    setBusy(null);
  };
  const count = requests.length + newKeys.length;

  return (
    <div className="panel cred-requests" ref={reveal}>
      <div className="row between wrap-gap" style={{ marginBottom: 6 }}>
        <span className="server-name">
          {count === 1 ? 'An agent is asking for a key' : `${count} requests for keys`}
        </span>
        {requests.length > 0 && (
          <span className="small muted">Approving grants exactly this one credential to exactly this one agent.</span>
        )}
      </div>
      <div className="list">
        {newKeys.map((r) => (
          <div key={r.id} className="list-row">
            <div className="row between wrap-gap">
              <div className="row wrap-gap" style={{ gap: 8, flex: 1, minWidth: 220 }}>
                <span className="pill pill-starting"><span className="dot" />waiting</span>
                <span className="server-name">{r.agentName}</span>
                <span className="small muted">needs a new key</span>
                <span className="chip">{r.name}</span>
                {r.attempts > 1 && <span className="small muted" title="How many times it has asked">asked {r.attempts}×</span>}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn sm btn-primary" disabled={busy === r.id || !token} onClick={() => onAddKey(r.id)}>Add key</button>
                <button className="btn sm" disabled={busy === r.id || !token} onClick={() => void dismiss(r)}>Dismiss</button>
              </div>
            </div>
            {/* Agent-supplied text. Rendered as text, never as markup. */}
            {r.reason && <div className="small" style={{ marginTop: 4 }}>“{r.reason}”</div>}
            <div className="small muted" style={{ marginTop: 3 }}>
              Asked {new Date(r.askedAt).toLocaleTimeString()} · <span className="mono">{r.envVar}</span>
            </div>
          </div>
        ))}
        {requests.map((r) => (
          <div key={r.id} className="list-row">
            <div className="row between wrap-gap">
              <div className="row wrap-gap" style={{ gap: 8, flex: 1, minWidth: 220 }}>
                <span className="pill pill-starting"><span className="dot" />waiting</span>
                <span className="server-name">{r.agentName}</span>
                <span className="small muted">wants</span>
                <span className="chip">{r.credentialName}</span>
                {r.attempts > 1 && (
                  <span className="small muted" title="How many times it has tried since it first asked">
                    tried {r.attempts}×
                  </span>
                )}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  className="btn sm btn-primary"
                  disabled={busy === r.id || !token}
                  onClick={() => void answer(r, true)}
                >
                  {busy === r.id ? 'Granting…' : 'Approve'}
                </button>
                <button className="btn sm" disabled={busy === r.id || !token} onClick={() => void answer(r, false)}>
                  Deny
                </button>
              </div>
            </div>
            {/* Agent-supplied text. Rendered as text, never as markup. */}
            {r.reason && <div className="small" style={{ marginTop: 4 }}>“{r.reason}”</div>}
            <div className="small muted" style={{ marginTop: 3 }}>
              Asked {new Date(r.askedAt).toLocaleTimeString()} · <span className="mono">{r.credentialId}</span>
            </div>
          </div>
        ))}
      </div>
      {!token && (
        <div className="small" style={{ color: 'var(--warning)', marginTop: 6 }}>
          Waiting for the daemon's master token — answering is disabled until it loads.
        </div>
      )}
    </div>
  );
}

/**
 * Which programs this credential is bound to, read-only. Editing stays in the
 * terminal (`hypergate cred programs`), where the OS prompt that guards it
 * under lockdown is already the expected interaction.
 */
function CredentialPrograms({ c }: { c: CredentialInfo }) {
  const explicit = Array.isArray(c.programs);
  const list = explicit ? c.programs! : c.defaultPrograms ?? [];
  return (
    <div className="row wrap-gap" style={{ gap: 6, alignItems: 'center' }}>
      {list.length ? (
        list.map((p) => <span key={p} className="chip mono">{p}</span>)
      ) : (
        <span className="small muted">{explicit ? 'No programs' : 'None by default'}</span>
      )}
      {!explicit && list.length > 0 && <span className="small muted">default, from its guide</span>}
      <span className="small muted">
        Change with <span className="mono">hypergate cred programs {c.id} &lt;program&gt;…</span>
      </span>
    </div>
  );
}

/** Which account a credential belongs to; `hypergate run` picks by the folder's profile. */
function CredentialProfile({ c, token, onChange }: { c: CredentialInfo; token?: string; onChange: () => void }) {
  const [value, setValue] = useState(c.profile ?? '');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const next = value.trim().toLowerCase();
  const save = async () => {
    if (!token) return;
    setBusy(true);
    try {
      await api.setCredentialProfile(c.id, next || null, token);
      toast.show(next ? `${c.name} is now in profile ${next}` : `${c.name} is shared by every profile`, 'success');
      onChange();
    } catch {
      toast.show('Profile names are short lowercase words, like nekko-labs', 'error');
    }
    setBusy(false);
  };
  return (
    <>
      <div className="row wrap-gap" style={{ gap: 8, alignItems: 'center' }}>
        <input
          className="mono"
          style={{ width: 200 }}
          placeholder="none: every folder"
          aria-label={`Profile for ${c.name}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button className="btn sm" disabled={!token || busy || next === (c.profile ?? '')} onClick={() => void save()}>
          Save
        </button>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        Pick which folders use it with <span className="mono">hypergate profile rule github.com/&lt;owner&gt; &lt;profile&gt;</span> (or a path).
      </div>
    </>
  );
}

/** One stored key: replace, place, reveal and bind it. Shared by the vault's rows and an app's page. */
function CredentialSettings({ c, guide: known, token, authorize, onChange }: {
  c: CredentialInfo;
  /** The provider's guide, when the caller has it already. */
  guide?: CredentialGuideInfo;
  token?: string;
  authorize?: AuthorizeCapability;
  onChange: () => void;
}) {
  const [rollValue, setRollValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<CredentialGuideInfo>();
  const toast = useToast();
  const guide = known ?? found;
  useEffect(() => {
    if (known || !c.service) return;
    let live = true;
    void api.credentialGuides().then((all) => { if (live) setFound(all.find((g) => g.service === c.service)); }).catch(() => {});
    return () => { live = false; };
  }, [known, c.service]);

  const roll = async () => {
    if (!token || !rollValue.trim()) return;
    setBusy(true);
    try {
      const r = await api.rollCredential(c.id, rollValue.trim(), token);
      toast.show(
        r.restarted.length
          ? `Replaced ${c.name}'s value, now ${r.hint ?? 'stored'}. Restarted ${r.restarted.join(', ')} onto it`
          : `Replaced ${c.name}'s value, now ${r.hint ?? 'stored'}`,
        'success',
      );
      setRollValue('');
      onChange();
    } catch {
      toast.show(`Could not replace ${c.name}'s value`, 'error');
    }
    setBusy(false);
  };

  return (
    <>
      <Block label={<>Replace the value {guide && <span className="dl-note">make the new key at the provider first, then revoke the old one there</span>}</>}>
        <div className="row wrap-gap" style={{ gap: 8, alignItems: 'center' }}>
          {guide && <GuideHint g={{ ...guide, storedId: c.id }} />}
          <input
            type="password"
            className="mono"
            style={{ flex: 1, minWidth: 200 }}
            placeholder="Paste the new value"
            value={rollValue}
            onChange={(e) => setRollValue(e.target.value)}
            autoComplete="off"
          />
          <button className="btn sm btn-primary" disabled={!token || !rollValue.trim() || busy} onClick={() => void roll()}>
            {busy ? 'Replacing…' : 'Replace'}
          </button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          Same id, grants and references. Servers using it restart onto the new value; agents pick it up on their next fetch.
          From a terminal: <span className="mono">hypergate cred update {c.id}</span>
        </div>
      </Block>
      <Block label={<>Profile <span className="dl-note">the account it belongs to, when you have more than one for a service</span></>}>
        <CredentialProfile key={c.profile ?? ''} c={c} token={token} onChange={onChange} />
      </Block>
      <Block label={<>Reveal the value <span className="dl-note">asks the OS to confirm it is you</span></>}>
        <RevealValue c={c} token={token} authorize={authorize} />
      </Block>
      <Block label={<>Programs <span className="dl-note">under lockdown, hypergate run injects this key only into these</span></>}>
        <CredentialPrograms c={c} />
      </Block>
    </>
  );
}

function CredentialRow({ c, guides, agents, token, authorize, highlight, onChange }: {
  c: CredentialInfo;
  guides: CredentialGuideInfo[];
  agents: AgentClientInfo[];
  token?: string;
  authorize?: AuthorizeCapability;
  /** Briefly mark this row: a deep link sent the user here to find it. */
  highlight?: boolean;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  const toast = useToast();
  const guide = c.service ? guides.find((g) => g.service === c.service) : undefined;
  const rollUrl = guide?.manageUrl ?? guide?.createUrl;
  const allowedBy = c.usedBy.agents.length;

  // A deep link means "this is the one": open it, so the agent switches the
  // user came to flip are already on screen.
  useEffect(() => {
    if (highlight) setOpen(true);
  }, [highlight]);

  return (
    <ExpandRow
      open={open}
      onToggle={() => setOpen((v) => !v)}
      label={c.name}
      className={highlight ? 'cred-focus' : undefined}
      head={
        <>
          <span className="pill pill-ready" title={c.storage === 'keychain' ? 'Value stored in the OS keychain' : 'No OS keychain available — value stored in a file only this user can read'}>
            <span className="dot" />{c.storage === 'keychain' ? '🔐 keychain' : 'file'}
          </span>
          <span className="server-name">{c.name}</span>
          {c.envVar && <span className="chip mono">{c.envVar}</span>}
          {c.service && <span className="chip">{c.service}</span>}
          {c.profile && <span className="chip" title="Profile: the account this credential belongs to">{c.profile}</span>}
          {c.hint && <span className="small muted mono" title="Masked hint — the value never leaves the vault">{c.hint}</span>}
          <span className="row-meta small muted">
            {agents.length > 0 && (
              <span title="Connected agents allowed to fetch this credential">
                {allowedBy === 0 ? 'no agents' : `${allowedBy}/${agents.length} agents`}
              </span>
            )}
            {c.usedBy.servers.length > 0 && (
              <span title="Managed servers whose env is filled from this credential">
                {c.usedBy.servers.length} server{c.usedBy.servers.length === 1 ? '' : 's'}
              </span>
            )}
          </span>
        </>
      }
      actions={
        armed ? (
          <>
            <button
              className="btn sm btn-danger"
              disabled={!token}
              onClick={() => {
                if (!token) return;
                void api.deleteCredential(c.id, token).then(
                  (r) => {
                    const cleaned = [
                      r.servers.length ? `${r.servers.length} server ref${r.servers.length === 1 ? '' : 's'}` : '',
                      r.agents.length ? `${r.agents.length} agent grant${r.agents.length === 1 ? '' : 's'}` : '',
                    ].filter(Boolean).join(' + ');
                    toast.show(`Deleted ${c.name}${cleaned ? ` and cleaned up ${cleaned}` : ''}`, 'success');
                    onChange();
                  },
                  () => toast.show(`Could not delete ${c.name}`, 'error'),
                );
              }}
              title={`Delete ${c.name}, revoke every agent grant, and clear every server reference`}
            >
              Delete everywhere
            </button>
            <button className="btn sm" onClick={() => setArmed(false)}>Cancel</button>
          </>
        ) : (
          <>
            {rollUrl ? (
              <a
                className="btn sm"
                href={rollUrl}
                target="_blank"
                rel="noreferrer"
                onClick={() => setOpen(true)}
                title={`Open ${c.name}'s provider page and replace its value`}
              >
                ↻ Replace value
              </a>
            ) : (
              <button className="btn sm" onClick={() => setOpen(true)} title={`Replace ${c.name}'s value`}>↻ Replace value</button>
            )}
            <IconBtn icon="trash" label={`Delete ${c.name}`} tone="danger" onClick={() => setArmed(true)} />
          </>
        )
      }
    >
      <CredentialSettings c={c} guide={guide} token={token} authorize={authorize} onChange={onChange} />
      {agents.length > 0 && (
        <Block label={<>Agents <span className="dl-count">{allowedBy}/{agents.length}</span></>}>
          <CredentialAgents c={c} agents={agents} token={token} onChange={onChange} />
        </Block>
      )}
      {c.usedBy.servers.length > 0 && (
        <Block label="Used by servers">
          <div className="row wrap-gap" style={{ gap: 6 }}>
            {c.usedBy.servers.map((id) => <span key={id} className="chip mono">{id}</span>)}
          </div>
        </Block>
      )}
      <div className="small muted" style={{ marginTop: 8 }}>
        Added {new Date(c.createdAt).toLocaleDateString()}
        {c.rotatedAt && <> · rolled {new Date(c.rotatedAt).toLocaleDateString()}</>}
        {c.lastUsedAt && <> · last used {new Date(c.lastUsedAt).toLocaleString()}</>}
        {c.note && <> · {c.note}</>}
      </div>
    </ExpandRow>
  );
}

/**
 * The reveal door's UI: the fourth and only way a value comes back out.
 *
 * v1.7.0 had no such thing on purpose, and the omission turned out to be the
 * wrong shape of strict. A user who stored a key and later needed to read it
 * (to paste it somewhere Hypergate does not reach, or just to check *which* key
 * is in there) had one option: go to the provider and roll it. That is a worse
 * outcome for security than showing it, because rolling invalidates whatever
 * else was using the old value and teaches people to keep a copy elsewhere.
 *
 * What makes it safe is not that it is hard to reach, it is that it needs the
 * *person*: the master token proves a local process, an OS consent prompt
 * proves a human. The value is held only in this component's state, is never
 * written anywhere, and is dropped after 30 seconds so a screen left unlocked
 * does not leave a key on it indefinitely.
 */
function RevealValue({ c, token, authorize }: {
  c: CredentialInfo;
  token?: string;
  authorize?: AuthorizeCapability;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const [, copy] = useCopy();
  const toast = useToast();

  // Re-mask on a timer, and count it down out loud so the disappearance is
  // expected rather than startling.
  useEffect(() => {
    if (value === null) return;
    if (left <= 0) {
      setValue(null);
      return;
    }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [value, left]);

  const ask = async () => {
    if (!token) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.revealCredential(c.id, token);
      if (res.ok && res.value !== undefined) {
        setValue(res.value);
        setLeft(30);
      } else if (res.reason === 'unavailable') {
        setErr(res.detail ?? 'This machine has no way to confirm it is you.');
      } else if (res.reason === 'denied') {
        setErr('Not confirmed, so the value stays in the keychain.');
      } else {
        setErr(res.detail ?? 'Could not reveal the value.');
      }
    } catch {
      setErr('Could not reach the daemon.');
    }
    setBusy(false);
  };

  // No consent prompt on this machine means no reveal. Saying so up front beats
  // a button that always fails, and it is deliberately not replaced by a weaker
  // check: a password typed into this page would prove nothing about who typed it.
  if (authorize && !authorize.available) {
    return (
      <div className="small muted">
        Revealing needs an OS confirmation prompt, and this machine has none
        {authorize.detail ? <> ({authorize.detail})</> : null}. The value is still in the{' '}
        {c.storage === 'keychain' ? 'keychain' : 'file store'}, and roll still works.
      </div>
    );
  }

  const method =
    authorize?.method === 'touch-id' ? 'Touch ID' : authorize?.method === 'windows-hello' ? 'Windows Hello' : 'your system password';

  return (
    <>
      {value === null ? (
        <div className="row wrap-gap" style={{ gap: 8, alignItems: 'center' }}>
          <button className="btn sm" disabled={!token || busy} onClick={() => void ask()}>
            {busy ? 'Waiting for confirmation…' : '👁 Reveal'}
          </button>
          <span className="small muted">Confirm with {method}. Every reveal is recorded in Analytics.</span>
        </div>
      ) : (
        <div className="row wrap-gap" style={{ gap: 8, alignItems: 'center' }}>
          <input className="mono" style={{ flex: 1, minWidth: 220 }} readOnly value={value} onFocus={(e) => e.target.select()} />
          <button
            className="btn sm"
            onClick={() => {
              copy(`reveal-${c.id}`, value);
              toast.show('Copied to the clipboard', 'success');
            }}
          >
            Copy
          </button>
          <button className="btn sm" onClick={() => setValue(null)}>Hide</button>
          <span className="small muted" aria-live="polite">hides in {left}s</span>
        </div>
      )}
      {err && <div className="small" style={{ color: 'var(--danger)', marginTop: 6 }}>{err}</div>}
    </>
  );
}

/** Which agents may fetch one credential — deny-by-default, one switch each. */
function CredentialAgents({ c, agents, token, onChange }: {
  c: CredentialInfo;
  agents: AgentClientInfo[];
  token?: string;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const flip = async (agent: AgentClientInfo, allowed: boolean, ask = false) => {
    if (!token) return;
    setBusy(agent.id);
    setErr(null);
    try {
      await api.setAgentCredential(agent.id, c.id, allowed, token, ask);
    } catch {
      setErr(`Could not change ${agent.name}'s access to ${c.name}.`);
    }
    setBusy(null);
    onChange();
  };
  return (
    <div className="perm-panel">
      <div className="small muted">
        <b>{c.name}</b>. A command can do anything this key permits. Ask each time requires OS confirmation for every key handoff, not for later uses of a copy.
      </div>
      {agents.map((a) => {
        const on = a.credentials === '*' || (a.credentials ?? []).includes(c.id);
        return (
          <div key={a.id} className="perm-toggle-row">
            <div className="row" style={{ gap: 8, minWidth: 0 }}>
              <AgentMark id={a.target} name={a.name} small />
              <span className="setting-label">{a.name}</span>
              {a.credentials === '*' && <span className="chip chip-accent">all credentials</span>}
            </div>
            <div className="seg" role="group" aria-label={a.name + ' access to ' + c.name}>
              {['Off', 'Ask each time', 'On'].map((label, i) => {
                const selected = i === (!on ? 0 : a.askCredentials?.includes(c.id) ? 1 : 2);
                return <button key={label} className={selected ? 'active' : ''} aria-pressed={selected} disabled={!!busy || !token}
                  onClick={() => void flip(a, i !== 0, i === 1)}>{label}</button>;
              })}
            </div>
          </div>
        );
      })}
      {err && <div className="small" style={{ color: 'var(--danger)' }}>{err}</div>}
    </div>
  );
}

/**
 * The add flow: search the provider guides, or store your own.
 *
 * Two things changed here after v1.7.0 shipped with eight guides and no search.
 *
 * **Search.** Eight rows are a list; fifty are a haystack. The box matches on
 * name, service, env var, aliases and CLI name, because a user arrives from
 * whichever of those they happen to know: the product ("fly"), the command that
 * just failed ("flyctl"), or the variable an error message named
 * ("FLY_API_TOKEN"). Unsearched, the panel shows categories rather than
 * everything, so the default view stays readable.
 *
 * **"Add your own" is not a provider.** It used to be the last row of the guide
 * list with identical markup, which made the escape hatch look like a
 * fifty-first service. It is now its own block, below the list and past a
 * divider, because it answers a different question: not "which of these" but
 * "none of these".
 */
function AddCredentialPanel({ guides, creds, token, onAdded }: {
  guides: CredentialGuideInfo[];
  creds: CredentialInfo[];
  token?: string;
  onAdded: () => void;
}) {
  const reveal = useRevealOnMount<HTMLDivElement>();
  const [openService, setOpenService] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [custom, setCustom] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customEnv, setCustomEnv] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  // Which category headings are expanded. Collapsed by default: the point of
  // grouping fifty providers is that you see eight lines first.
  const [openCats, setOpenCats] = useState<Set<string>>(new Set());
  const toast = useToast();

  const searching = query.trim().length > 0;
  // `searchGuides` is the same ranking the daemon and its tests use, so the
  // order here is not a second opinion about what "fly" means.
  const results = useMemo(() => (searching ? searchGuides(query, guides) : []), [query, guides, searching]);
  const byCategory = useMemo(
    () =>
      CREDENTIAL_CATEGORIES.map((cat) => ({
        ...cat,
        entries: guides.filter((g) => g.category === cat.id),
      })).filter((c) => c.entries.length > 0),
    [guides],
  );

  const save = async (body: { name: string; service?: string; envVar?: string; kind?: 'api-key' | 'token' | 'other' }) => {
    if (!token || !value.trim()) return;
    setBusy(true);
    try {
      await api.addCredential({ ...body, value: value.trim() }, token);
      toast.show(`Stored ${body.name} in the ${'vault'}`, 'success');
      setValue('');
      setOpenService(null);
      setCustom(false);
      onAdded();
    } catch (e) {
      toast.show(e instanceof Error && e.message === '401' ? 'The daemon refused the master token.' : 'Could not store the credential.', 'error');
    }
    setBusy(false);
  };

  /** One guide, rendered the same whether it came from a search or a category. */
  const guideRow = (g: CredentialGuideInfo) => {
    const stored = g.storedId ? creds.find((c) => c.id === g.storedId) : undefined;
    const isOpen = openService === g.service;
    return (
      <div key={g.service} className="list-row">
        <div className="row between wrap-gap">
          <div className="row wrap-gap" style={{ gap: 8, flex: 1, minWidth: 220 }}>
            <span className="server-name">{g.name}</span>
            <span className="chip mono">{g.envVar}</span>
            {stored && <span className="chip chip-accent" title={`Stored as ${stored.id}`}>✓ stored</span>}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <GuideHint g={g} />
            <button
              className={`btn sm ${isOpen ? '' : 'btn-primary'}`}
              onClick={() => { setOpenService(isOpen ? null : g.service); setCustom(false); setValue(''); }}
            >
              {isOpen ? 'Cancel' : stored ? 'Replace' : 'Store'}
            </button>
          </div>
        </div>
        {g.note && <div className="small muted" style={{ marginTop: 3 }}>{g.note}</div>}
        {isOpen && (
          <div className="row wrap-gap" style={{ gap: 8, marginTop: 8 }}>
            <input
              type="password"
              className="mono"
              style={{ flex: 1, minWidth: 220 }}
              placeholder={`Paste the ${g.name}`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              autoFocus
            />
            <button
              className="btn sm btn-primary"
              disabled={!token || !value.trim() || busy}
              onClick={() => {
                // Replacing an already-stored guide credential is a roll,
                // so references and grants survive the new value.
                if (stored && token) {
                  setBusy(true);
                  void api.rollCredential(stored.id, value.trim(), token)
                    .then(() => { toast.show(`Replaced ${stored.name}'s value`, 'success'); setValue(''); setOpenService(null); onAdded(); })
                    .catch(() => toast.show(`Could not roll ${stored.name}`, 'error'))
                    .finally(() => setBusy(false));
                  return;
                }
                void save({ name: g.name, service: g.service, envVar: g.envVar, kind: g.kind });
              }}
            >
              {busy ? 'Storing…' : stored ? 'Replace' : 'Store'}
            </button>
          </div>
        )}
      </div>
    );
  };

  /** Prefill the custom form from whatever the search failed to find. */
  const storeQueryAsOwn = () => {
    setCustomName(query.trim());
    setCustom(true);
    setOpenService(null);
    setValue('');
  };

  return (
    <div className="panel" ref={reveal}>
      <div className="small muted" style={{ marginBottom: 8 }}>
        Each guide links the provider's own token page or command: create the key there, paste it here, and it goes
        straight into the {guides.length ? 'OS keychain' : 'vault'}. The value is sent once and never shown again.
      </div>
      <input
        className="cred-search"
        type="search"
        placeholder={`Search ${guides.length} providers by name, service, or env var (fly, flyctl, FLY_API_TOKEN…)`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search credential providers"
      />

      {searching ? (
        <div className="list">
          {results.length > 0 ? (
            results.map(guideRow)
          ) : (
            // A dead end is the one place the escape hatch belongs inline: the
            // user has told us exactly what they wanted and we do not have it.
            <div className="list-row">
              <div className="row between wrap-gap">
                <span className="small muted">
                  No provider matches <b>{query.trim()}</b>. Hypergate can still hold the key: a guide only adds the
                  link to the provider's token page.
                </span>
                <button className="btn sm btn-primary" onClick={storeQueryAsOwn}>
                  Store “{query.trim()}” as your own
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="cred-cats">
          {byCategory.map((cat) => {
            const isOpen = openCats.has(cat.id);
            const storedCount = cat.entries.filter((g) => g.storedId).length;
            return (
              <div key={cat.id} className={`cred-cat ${isOpen ? 'open' : ''}`}>
                <button
                  className="cred-cat-head"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setOpenCats((prev) => {
                      const next = new Set(prev);
                      if (next.has(cat.id)) next.delete(cat.id);
                      else next.add(cat.id);
                      return next;
                    })
                  }
                >
                  <span className="tool-caret">{isOpen ? '▾' : '▸'}</span>
                  <span className="setting-label">{cat.label}</span>
                  <span className="dl-count">{cat.entries.length}</span>
                  {storedCount > 0 && <span className="chip chip-accent">{storedCount} stored</span>}
                </button>
                {isOpen && <div className="list">{cat.entries.map(guideRow)}</div>}
              </div>
            );
          })}
        </div>
      )}

      {/*
        Your own credential, deliberately outside the roster above. It is not a
        provider you might pick, it is what you do when none of them fit, so it
        gets its own block rather than a row that looks like the others.
      */}
      <div className={`cred-own ${custom ? 'open' : ''}`}>
        <div className="row between wrap-gap">
          <div style={{ minWidth: 220 }}>
            <div className="row wrap-gap" style={{ gap: 8 }}>
              <span className="server-name">Add your own credential</span>
              <span className="chip">no guide needed</span>
            </div>
            <div className="small muted" style={{ marginTop: 3 }}>
              Any API key or token, named by you. A guide only adds a link to the provider's token page, so anything
              not listed above is stored exactly as securely as everything that is.
            </div>
          </div>
          <button className={`btn sm ${custom ? '' : 'btn-primary'}`} onClick={() => { setCustom((v) => !v); setOpenService(null); setValue(''); }}>
            {custom ? 'Cancel' : 'Add your own'}
          </button>
        </div>
        {custom && (
          <div className="row wrap-gap" style={{ gap: 8, marginTop: 10 }}>
            <input
              style={{ minWidth: 160 }}
              placeholder="Name (e.g. Stripe secret key)"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              autoFocus
            />
            <input
              className="mono"
              style={{ minWidth: 160 }}
              placeholder="ENV_VAR (optional)"
              value={customEnv}
              onChange={(e) => setCustomEnv(e.target.value.toUpperCase())}
            />
            <input
              type="password"
              className="mono"
              style={{ flex: 1, minWidth: 200 }}
              placeholder="Paste the value"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
            />
            <button
              className="btn sm btn-primary"
              disabled={!token || !customName.trim() || !value.trim() || busy}
              onClick={() => void save({ name: customName.trim(), envVar: customEnv.trim() || undefined })}
            >
              {busy ? 'Storing…' : 'Store'}
            </button>
          </div>
        )}
      </div>
      {!token && <div className="small" style={{ color: 'var(--warning)', marginTop: 6 }}>Waiting for the daemon's master token — storing is disabled until it loads.</div>}
    </div>
  );
}

/** Clickable list of a server's tools; each row expands to its description + parameters. */
function ToolList({ serverId, tools }: { serverId: string; tools: ToolInfo[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="tool-list">
      {tools.map((t) => {
        const isOpen = open === t.name;
        return (
          <div key={t.name} className={`tool-item ${isOpen ? 'open' : ''}`}>
            <button className="tool-head" onClick={() => setOpen(isOpen ? null : t.name)}>
              <span className="tool-caret">{isOpen ? '▾' : '▸'}</span>
              <span className="tool-name mono">{serverId}__{t.name}</span>
              {t.description && <span className="tool-desc small muted">{t.description}</span>}
            </button>
            {isOpen && (
              <div className="tool-detail">
                {t.description && <p className="tool-detail-desc">{t.description}</p>}
                <SchemaParams schema={t.inputSchema} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface JsonSchema {
  type?: string;
  properties?: Record<string, { type?: string; description?: string; enum?: unknown[] }>;
  required?: string[];
}
/** Render an MCP tool's inputSchema as a compact parameter list. */
function SchemaParams({ schema }: { schema: unknown }) {
  const s = (schema && typeof schema === 'object' ? schema : {}) as JsonSchema;
  const props = s.properties ?? {};
  const names = Object.keys(props);
  const required = new Set(s.required ?? []);
  if (names.length === 0) return <div className="small muted tool-noparams">No parameters.</div>;
  return (
    <div className="params">
      <div className="params-label small muted">Parameters</div>
      {names.map((name) => {
        const p = props[name] ?? {};
        return (
          <div key={name} className="param-row">
            <span className="param-name mono">{name}</span>
            {p.type && <span className="param-type chip mono">{p.type}</span>}
            {required.has(name) && <span className="param-req">required</span>}
            {p.description && <span className="param-desc small muted">{p.description}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** A labeled on/off switch row. */
function ToggleRow({
  label, desc, checked, disabled, onChange,
}: { label: string; desc: ReactNode; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  const descriptionId = useId();
  return (
    <div className="list-row setting-row">
      <div className="setting-text">
        <div className="setting-label">{label}</div>
        <div className="small muted" id={descriptionId}>{desc}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        aria-describedby={descriptionId}
        className={`toggle ${checked ? 'on' : ''}`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span className="knob" />
      </button>
    </div>
  );
}

/** What actually installs the login item, per platform — stated, not implied. */
const STARTUP_MECHANISM: Record<string, string> = {
  win32: 'A per-user startup entry',
  darwin: 'A per-user LaunchAgent',
  linux: 'An XDG autostart entry',
};

/**
 * What the window's close button does — the same choice the app asks for the
 * first time you close it, kept here so it can be changed without hunting.
 *
 * It is three options rather than a switch because "ask me" is a real state, and
 * hiding it would mean the first-run prompt has no home in Settings afterwards.
 */
function CloseActionRow({ value, busy, onChange }: { value: CloseAction; busy: boolean; onChange: (v: CloseAction) => void }) {
  const opts: [CloseAction, string][] = [
    ['tray', 'Minimize to tray'],
    ['quit', 'Quit & stop the server'],
    ['ask', 'Ask each time'],
  ];
  return (
    <div className="list-row setting-row">
      <div className="setting-text">
        <div className="setting-label">Closing the window</div>
        <div className="small muted">
          {value === 'quit'
            ? 'The close button shuts down the gateway and every managed server.'
            : value === 'tray'
              ? 'The close button hides the window; the gateway and your servers keep running.'
              : "Hypergate will ask the first time you close the window, and remember your answer."}
        </div>
      </div>
      <div className="seg" style={{ flex: 'none' }}>
        {opts.map(([v, label]) => (
          <button key={v} className={value === v ? 'active' : ''} disabled={busy} onClick={() => onChange(v)}>{label}</button>
        ))}
      </div>
    </div>
  );
}

function UsageReportsSettings({ reports }: { reports: NonNullable<ReturnType<typeof useManagerUsageReports>> }) {
  return (
    <>
      <h2 className="section-title">Help the Nekko team</h2>
      <div className="panel"><div className="list">
        <ToggleRow
          label="Share usage reports"
          desc={reports.blocked
            ? 'Nothing is sent while Do Not Track or Global Privacy Control is on.'
            : !reports.available
              ? 'Usage reporting is not available in this build. Nothing is sent.'
              : 'Off by default. You can turn it off any time.'}
          checked={reports.enabled}
          disabled={!reports.available || reports.blocked}
          onChange={reports.setEnabled}
        />
        <div className="list-row usage-reports-copy small muted">
          <p>Share when you open the Hypergate desktop manager, which views you open, and when you complete actions like adding a server.</p>
          <p>Reports never include names, credentials, tool calls, or their inputs and outputs. Your gateway’s Analytics stays on this machine.</p>
          <a href="https://hypergate.app/privacy/" target="_blank" rel="noreferrer">Privacy policy</a>
        </div>
      </div></div>
    </>
  );
}

/** Updates, service/desktop options (run at login, start minimized), stop the daemon. */
function SettingsView({ gateway, version, u, usageReports }: {
  gateway: GatewayInfo | null;
  version: string;
  u: Updater;
  usageReports: ReturnType<typeof useManagerUsageReports>;
}) {
  const checking = u.stage === 'checking';
  const onCheck = (): void => void u.check(true);
  const [s, setS] = useState<SettingsInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void api.settings().then(setS).catch(() => setErr('Could not load settings — is the daemon running?'));
  }, []);

  const update = async (patch: UpdateSettingsRequest, key: string) => {
    setBusy(key);
    setErr(null);
    try {
      setS(await api.updateSettings(patch));
    } catch {
      setErr('Could not save the setting, check the daemon logs.');
    }
    setBusy(null);
  };

  return (
    <>
      <div className="pagehead">
        <div>
          <h1><span className="grad-text">Settings</span></h1>
          <p>How Hypergate runs on this machine. Local-first — these only affect your own device.</p>
        </div>
      </div>

      <CloudSetup master={gateway?.token} onApply={() => { void api.settings().then(setS).catch(() => setErr('Could not refresh settings.')); }} />

      {usageReports && <UsageReportsSettings reports={usageReports} />}

      <div className="section-title" id="updates">
        Updates
        <span className="rt">
          <button className="btn sm" onClick={onCheck} disabled={checking}>
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        </span>
      </div>
      <div className="panel"><div className="list">
        <UpdateRow u={u} version={version} />
      </div></div>

      <div className="section-title">Startup &amp; desktop</div>
      <div className="panel">
        {!s ? (
          <div className="list-row small muted">Loading…</div>
        ) : (
          <div className="list">
            <ToggleRow
              label="Run on startup"
              desc={
                !s.startupSupported
                  ? `Hypergate can't work out what to launch at login on this install, so it won't pretend to. Put \`hypergated\` on your PATH, or install the desktop shell.`
                  : s.startupVia === 'shell'
                    ? `${STARTUP_MECHANISM[s.platform] ?? 'A login item'} launches Hypergate in the tray when you sign in.`
                    : `${STARTUP_MECHANISM[s.platform] ?? 'A login item'} starts the gateway when you sign in. Install the desktop shell to get the tray icon with it.`
              }
              checked={s.runOnStartup}
              disabled={!s.startupSupported || busy === 'runOnStartup'}
              onChange={(v) => void update({ runOnStartup: v }, 'runOnStartup')}
            />
            <ToggleRow
              label="Start minimized"
              desc="Stay in the system tray on launch instead of opening the manager window."
              checked={s.startMinimized}
              disabled={busy === 'startMinimized'}
              onChange={(v) => void update({ startMinimized: v }, 'startMinimized')}
            />
            <CloseActionRow
              value={s.closeAction}
              busy={busy === 'closeAction'}
              onChange={(v) => void update({ closeAction: v }, 'closeAction')}
            />
          </div>
        )}
      </div>
      {err && <p className="small" style={{ color: 'var(--danger)', marginTop: 10 }}>{err}</p>}
      <p className="small muted" style={{ marginTop: 12 }}>
        {s?.startupCommand ? (
          <>Login runs <code>{s.startupCommand}</code>. </>
        ) : null}
        The tray keeps the daemon running in the background — right-click its icon for Open manager / Restart / Quit,
        and double-click it to open the app.
      </p>

      <div className="section-title">Alerts</div>
      <p className="small muted section-sub">
        Hypergate watches for new logins kept outside the vault and for newly installed command-line tools, and tells
        you when one appears. It cannot tell whether you or an agent made the change, so every alert is worth a look.
      </p>
      <div className="panel">
        {s ? <AlertSettings s={s} token={gateway?.token} onChange={setS} /> : <div className="list-row small muted">Loading…</div>}
      </div>

      <TeamAccessSettings token={gateway?.token} />

      <CloudBridge token={gateway?.token} />

      <div className="section-title">
        This daemon
        {version && <span className="rt"><span className="chip">v{version}</span></span>}
      </div>
      <div className="panel"><div className="list">
        <StopDaemon gateway={gateway} />
      </div></div>
    </>
  );
}

const CHANNEL_LABEL: Record<InstallChannel, string> = {
  npm: 'installed with npm',
  installer: 'installed from the native installer',
  repo: 'running from a checkout',
  unknown: 'installed some other way',
};

/**
 * The Updates row: what you're running, what's out there, and the one button
 * that closes the gap when we can do it for you.
 *
 * One-click covers npm installs, signed macOS app bundles and the signed
 * Windows setup (see `updatePlan` in core). Linux system-package installs stay
 * manual, and every channel still explains what it will do.
 */
function UpdateRow({ u, version }: { u: Updater; version: string }) {
  const [copied, copy] = useCopy();
  const { info, stage, progress } = u;

  if (!info) {
    return <div className="list-row small muted">Checking for updates…</div>;
  }

  const busy = stage === 'downloading' || stage === 'installing';
  const skipped = info.skipped && info.skipped === info.latest;

  const headline = busy
    ? `Updating to Hypergate ${progress?.version ?? info.latest}`
    : stage === 'installed'
      ? `Updated to Hypergate ${version}`
      : stage === 'staged'
        ? `Hypergate ${info.latest} is ready: restart to finish updating`
        : info.updateAvailable
          ? `Hypergate ${info.latest} is available`
          : info.latest
            ? `You're on the latest version, v${info.current || version}`
            : 'Update check';

  return (
    <div className="list-row setting-row">
      <div className="setting-text">
        <div className="setting-label">{headline}</div>
        <div className="small muted">
          Running <b>v{info.current || version}</b>
          {info.latest && !info.updateAvailable && <> · latest is <b>v{info.latest}</b></>}
          {' · '}
          {CHANNEL_LABEL[info.channel]}
          {info.downloadSize && info.updateAvailable && <> · {fmtBytes(info.downloadSize)}</>}
          {info.checkedAt && <> · checked {fmtRel(info.checkedAt)}</>}
        </div>
        {!info.latest && (
          <div className="small muted" style={{ marginTop: 4 }}>
            {info.error
              ? `Couldn't reach the update feed (${info.error}). Hypergate never checks on its own, so this is only ever a connection problem, not telemetry.`
              : 'No published release found yet, so there is nothing to compare against. Hypergate only looks when you open this page or press the button, never on its own.'}
          </div>
        )}
        {info.updateAvailable && info.note && <div className="small muted" style={{ marginTop: 4 }}>{info.note}</div>}
        {busy && (
          <div style={{ marginTop: 8, maxWidth: 340 }}>
            <ProgressBar fraction={stage === 'downloading' ? progress?.fraction : undefined} />
            <div className="small muted" style={{ marginTop: 5 }}>
              {stage === 'downloading' ? (
                <>
                  {fmtBytes(progress?.received ?? 0)}
                  {progress?.total ? ` of ${fmtBytes(progress.total)}` : ''}
                </>
              ) : (
                <>
                  Hypergate is stopping, installing, and starting again on its own. This page reconnects when it's back;
                  every step is logged to <code>~/.hypergate/update.log</code>.
                </>
              )}
            </div>
          </div>
        )}
        {skipped && !busy && (
          <div className="small muted" style={{ marginTop: 6 }}>
            You skipped this version. It stays here, and checking again brings it back to the topbar.
          </div>
        )}
        {u.error && <div className="small" style={{ color: 'var(--danger)', marginTop: 6 }}>{u.error}</div>}
        {info.updateAvailable && info.command && !busy && (
          <div className="row wrap-gap" style={{ marginTop: 8 }}>
            <code className="path">{info.command}</code>
            <button className="btn sm" onClick={() => copy('cmd', info.command ?? '')}>{copied === 'cmd' ? 'Copied!' : 'Copy'}</button>
          </div>
        )}
      </div>
      <div className="row" style={{ flex: 'none' }}>
        {info.releaseUrl && info.updateAvailable && (
          <a className="btn sm" href={info.releaseUrl} target="_blank" rel="noreferrer">Release notes</a>
        )}
        {info.updateAvailable && info.canApply && !busy && (
          <>
            {skipped ? (
              <button className="btn sm" onClick={() => void u.unskip()}>Un-skip</button>
            ) : (
              <button className="btn sm btn-ghost" onClick={() => void u.skip()}>Skip</button>
            )}
            <button className="btn btn-primary" onClick={() => void u.install()}>
              {stage === 'staged' ? 'Restart to update' : 'Update'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Stop the daemon from the UI: the one control here that ends the session it is
 * shown in, so it asks twice and then says what happened rather than leaving the
 * page to discover it went offline.
 *
 * The request carries the master gateway token (an agent's scoped token may call
 * tools, not take the runtime down) and the daemon answers before it exits, so a
 * result means the shutdown really was accepted.
 */
function StopDaemon({ gateway }: { gateway: GatewayInfo | null }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const stop = async () => {
    if (!gateway?.token) {
      setErr('No gateway token available. Reload the page and try again.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.shutdown(gateway.token);
      setStopped(r.servers);
      setConfirming(false);
    } catch {
      setErr('The daemon refused the request. Reload the page (the token may have changed) or stop it where it was started.');
    }
    setBusy(false);
  };

  if (stopped !== null) {
    return (
      <div className="list-row">
        <div className="setting-label">Daemon stopped</div>
        <div className="small muted" style={{ marginTop: 4 }}>
          {stopped === 0 ? 'No managed servers were running.' : `${stopped} managed server${stopped === 1 ? '' : 's'} stopped with it.`}{' '}
          Start it again from the tray menu (<b>Restart daemon</b>), by reopening the Hypergate app, or with{' '}
          <code>hypergate start</code>. This page reconnects on its own.
        </div>
      </div>
    );
  }

  return (
    <div className="list-row setting-row">
      <div className="setting-text">
        <div className="setting-label">Stop the daemon</div>
        <div className="small muted">
          Shuts down the gateway and every managed MCP server on this machine. Connected agents lose their tools until
          it starts again; nothing is deleted, and enabled servers come back with it.
        </div>
        {err && <div className="small" style={{ color: 'var(--danger)', marginTop: 6 }}>{err}</div>}
      </div>
      {confirming ? (
        <div className="row" style={{ flex: 'none' }}>
          <button className="btn sm btn-ghost" onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
          <button className="btn btn-danger" onClick={() => void stop()} disabled={busy}>
            {busy ? 'Stopping…' : 'Yes, stop it'}
          </button>
        </div>
      ) : (
        <button className="btn btn-danger" style={{ flex: 'none' }} onClick={() => setConfirming(true)}>Stop daemon</button>
      )}
    </div>
  );
}

function AnalyticsView({ stats, servers, registry }: { stats: AnalyticsSummary | null; servers: ServerStatus[]; registry: RegistryEntry[] }) {
  const hasData = !!stats && stats.totalCalls > 0;
  const successRate = stats && stats.totalCalls > 0 ? Math.round(((stats.totalCalls - stats.totalErrors) / stats.totalCalls) * 100) : 100;
  const maxSeries = stats ? Math.max(1, ...stats.series.map((b) => b.calls)) : 1;
  const maxServer = stats ? Math.max(1, ...stats.servers.map((s) => s.calls)) : 1;
  const maxClient = stats ? Math.max(1, ...stats.clients.map((c) => c.calls)) : 1;
  const toolRanking = stats ? stats.servers.flatMap((server) => server.tools.map((tool) => ({ ...tool, label: toolLabel(server.serverId, tool.tool), server: server.name }))).sort((a, b) => b.calls - a.calls) : [];
  const keys = keyUse(stats);
  const maxTool = Math.max(1, ...toolRanking.map((tool) => tool.calls));
  const risks = [
    ...(stats ? [
      ...stats.servers.filter((server) => server.calls > 4 && server.errors / server.calls >= 0.2).map((server) => ({ severity: 'high', label: 'Elevated error rate', detail: `${server.name} is failing ${Math.round((server.errors / server.calls) * 100)}% of calls.` })),
      ...stats.servers.filter((server) => server.bytesOut > Math.max(1024 * 1024, stats.bytesOut / Math.max(1, stats.servers.length) * 3)).map((server) => ({ severity: 'medium', label: 'Unusually high data out', detail: `${server.name} has sent ${fmtBytes(server.bytesOut)}.` })),
      ...stats.servers.flatMap((server) => server.tools.filter((tool) => tool.calls > 0 && tool.errors === tool.calls).map((tool) => ({ severity: 'high', label: 'Tool only fails', detail: `${tool.tool} on ${server.name} has no successful calls.` }))),
    ] : []),
    ...servers.filter((server) => registry.some((entry) => entry.id === server.id && entry.official === false)).map((server) => ({ severity: 'medium', label: 'Community server configured', detail: `${server.name} is published by a community namespace.` })),
    ...servers.filter((server) => server.runtime === 'remote' && (!server.auth || server.auth === 'none')).map((server) => ({ severity: 'medium', label: 'Remote server without auth', detail: `${server.name} has no configured authentication.` })),
  ];
  // What the gateway itself saw: blocked keys, refusals, first destructive
  // calls, bursts. Re-read whenever the call count moves.
  const [insights, setInsights] = useState<InsightsResponse | null>(null);
  useEffect(() => { void api.insights().then(setInsights).catch(() => {}); }, [stats?.totalCalls]);
  const [copiedPrompt, copyPrompt] = useCopy();
  const REVIEW_PROMPT = 'Use hypergate__audit_review and tell me what my agents did in the last day and whether anything needs my attention.';

  return (
    <>
      <div className="pagehead">
        <div>
          <h1><span className="grad-text">Analytics</span> &amp; visibility</h1>
          <p>Every tool call routed through the gateway, counted here — which server, which client, how much data. Local-first: nothing leaves your machine.</p>
        </div>
        {stats && <div className="summary">since <b>{fmtRel(stats.since)}</b></div>}
      </div>

      {/* The pitch belongs to the empty state: once the numbers are there they
          make the case themselves, and the height is worth more to the lists. */}
      {!hasData && (
        <div className="callout">
          <span className="ic">🔎</span>
          <div>
            <div className="t">Why route through Hypergate? You get an audit trail for free.</div>
            <div className="d">Point agents at one gateway and Hypergate records every call — per server, per client, per byte — so you can see exactly what your tools are doing. No dashboards to wire up, no data leaving localhost.</div>
          </div>
        </div>
      )}

      <section id="overview" className="dashboard-section analytics-section">
      <div className="metricbar">
        <div className="metric accent"><div className="m-val">{fmtNum(stats?.totalCalls ?? 0)}</div><div className="m-label">tool calls</div></div>
        <div className="metric"><div className="m-val">{successRate}<span className="u">%</span></div><div className="m-label">success rate</div></div>
        <div className="metric"><div className="m-val">{stats?.clients.length ?? 0}</div><div className="m-label">clients</div></div>
        <div className="metric"><div className="m-val">{fmtBytes(stats?.bytesIn ?? 0)}</div><div className="m-label">data in</div></div>
        <div className="metric"><div className="m-val">{fmtBytes(stats?.bytesOut ?? 0)}</div><div className="m-label">data out</div></div>
      </div>
      {keys.shown + keys.used > 0 && (
        <p className="small muted key-use">
          Keys: <b>{fmtNum(keys.used)}</b> used by a command, not shown to the agent. <b>{fmtNum(keys.shown)}</b> shown to an agent.
        </p>
      )}

      {hasData ? (
        <>
          <div className="spark-wrap">
            <div className="small muted" style={{ marginBottom: 2 }}>Calls · last 24h</div>
            <div className="spark">
              {stats!.series.map((b, i) => (
                <div
                  key={i}
                  className={`spark-bar ${b.calls === 0 ? 'empty' : ''}`}
                  style={{ height: `${Math.max(4, (b.calls / maxSeries) * 100)}%` }}
                  title={`${new Date(b.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — ${b.calls} calls`}
                />
              ))}
            </div>
            <div className="spark-axis"><span>24h ago</span><span>now</span></div>
          </div>

          <section id="usage-by-server" className="analytics-section">
            <div className="section-title">Usage by server</div>
            <div className="panel"><div className="list">
              {stats!.servers.map((s) => (
                <div key={s.serverId} className="list-row">
                  <div className="row between wrap-gap">
                    <div><span className="server-name">{s.name}</span> <span className="small muted">{s.serverId}</span></div>
                    <div className="u-metrics">
                      <span><b>{fmtNum(s.calls)}</b> calls</span>
                      <span><b>{s.avgMs}</b>ms avg</span>
                      <span style={{ color: s.errors ? 'var(--danger)' : undefined }}><b>{s.errors}</b> err</span>
                      <span><b>{fmtBytes(s.bytesIn)}</b> in</span>
                      <span><b>{fmtBytes(s.bytesOut)}</b> out</span>
                    </div>
                  </div>
                  <div className="bar-track" style={{ marginTop: 9 }}><div className="bar-fill" style={{ width: `${(s.calls / maxServer) * 100}%` }} /></div>
                  <div className="u-sub">
                    {s.tools.slice(0, 6).map((t) => <span key={t.tool} className="chip mono" title={t.tool}>{toolLabel(s.serverId, t.tool)} ·{t.calls}</span>)}
                    <span style={{ marginLeft: 'auto' }}>{s.clients.length} client{s.clients.length === 1 ? '' : 's'} · last {fmtRel(s.lastUsed)}</span>
                  </div>
                </div>
              ))}
            </div></div>
          </section>

          <section id="callers" className="analytics-section">
          <div className="section-title">Who's calling</div>
          <div className="panel"><div className="list">
            {stats!.clients.map((c) => (
              <div key={c.client} className="list-row">
                <div className="row between wrap-gap"><div className="server-name">{c.client}</div><div className="u-metrics"><span><b>{fmtNum(c.calls)}</b> calls</span><span><b>{fmtBytes(c.bytesIn + c.bytesOut)}</b> data</span><span className="muted">{fmtRel(c.lastUsed)}</span></div></div>
                <div className="bar-track" style={{ marginTop: 9 }}><div className="bar-fill" style={{ width: `${(c.calls / maxClient) * 100}%` }} /></div>
              </div>
            ))}
          </div></div>
          </section>

          <section id="tools" className="analytics-section">
          <div className="section-title">Tool usage ranking</div>
          <div className="panel"><div className="list">
            {toolRanking.map((tool) => (
              <div key={`${tool.server}-${tool.tool}`} className="list-row">
                <div className="row between wrap-gap"><div><span className={tool.label === tool.tool ? 'server-name mono' : 'server-name'} title={tool.tool}>{tool.label}</span><span className="small muted"> · {tool.server}</span></div><div className="u-metrics"><b>{fmtNum(tool.calls)}</b> calls · <span className={tool.errors ? 'danger' : 'muted'}>{tool.errors} errors</span></div></div>
                <div className="bar-track" style={{ marginTop: 9 }}><div className="bar-fill" style={{ width: `${(tool.calls / maxTool) * 100}%` }} /></div>
              </div>
            ))}
          </div></div>
          </section>

          <section id="recent-calls" className="analytics-section">
          <div className="section-title">Recent calls</div>
          <div className="panel"><div className="feed">
            {stats!.recent.map((e, i) => (
              <div key={i} className="feed-row">
                <span className="f-time">{fmtClock(e.at)}</span>
                <span className="f-call">{e.serverId}__{e.tool} <span className="f-client">· {e.client}</span></span>
                <span className="f-meta">
                  <span className={`ok-dot ${e.ok ? 'ok' : 'err'}`} title={e.ok ? 'ok' : e.error} />
                  {e.ms}ms · {fmtBytes(e.bytesIn + e.bytesOut)}
                </span>
              </div>
            ))}
          </div></div>
          </section>
        </>
      ) : stats === null ? (
        <EmptyState glyph="📡" title="Loading analytics…" loading>
          Reading the gateway's local call log. This stays on your machine.
        </EmptyState>
      ) : (
        <EmptyState glyph="📡" title="No calls yet.">
          Connect an agent to the gateway and start a server. Every tool call it makes will appear here — with the caller, latency, and data volume.
        </EmptyState>
      )}
      </section>
      <section id="security" className="analytics-section">
        <div className="section-title">
          Security
          <span className="rt">
            {insights && <span className="small">{insights.blocked} blocked · {insights.destructive} writes · last 24h</span>}
          </span>
        </div>
        <div className="callout review-callout">
          <div className="ic" aria-hidden="true">✦</div>
          <div>
            <div className="t">Ask your own agent to review this</div>
            <div className="d">
              Hypergate flags what matters by fixed rules; an agent connected with access to all servers can read the full log through{' '}
              <code className="mono">hypergate__audit_review</code> and explain it. No AI runs inside Hypergate.
            </div>
          </div>
          <button className="btn sm btn-accent" onClick={() => copyPrompt('review', REVIEW_PROMPT)}>{copiedPrompt === 'review' ? 'Copied!' : 'Copy prompt'}</button>
        </div>
        <div className="panel insights-panel"><div className="list">
          {!insights ? (
            <div className="list-row small muted">Reading the audit log…</div>
          ) : insights.insights.length === 0 ? (
            <div className="list-row"><span className="chip chip-official">✓ Nothing stands out</span><span className="small muted" style={{ marginLeft: 8 }}>No blocked keys, refusals, bursts or first-time writes in the last 24 hours.</span></div>
          ) : insights.insights.map((i) => (
            <div key={i.id} className={`list-row insight insight-${i.severity}`}>
              <div className="row between wrap-gap">
                <div className="insight-head">
                  <span className={`chip ${i.severity === 'high' ? 'chip-danger' : i.severity === 'medium' ? 'chip-warning' : ''}`}>{i.severity}</span>
                  <span className="server-name">{i.title}</span>
                </div>
                <span className="small muted">{fmtRel(i.at)}</span>
              </div>
              <div className="small muted insight-detail">{i.detail}</div>
            </div>
          ))}
        </div></div>
        <div className="detail-label" style={{ marginTop: 16 }}>Configuration</div>
        <div className="panel"><div className="list">
          {risks.length === 0 ? <div className="list-row"><span className="chip chip-official">✓ No risks detected</span><span className="small muted">Usage and configured servers look calm.</span></div> : risks.map((risk, i) => (
            <div key={`${risk.label}-${i}`} className="list-row"><div className="row between wrap-gap"><div><span className={`chip ${risk.severity === 'high' ? 'chip-danger' : 'chip-warning'}`}>{risk.severity}</span><span className="server-name" style={{ marginLeft: 8 }}>{risk.label}</span></div><span className="small muted">{risk.detail}</span></div></div>
          ))}
        </div></div>
      </section>
    </>
  );
}

function AddServer({ entry, token, onAdded }: { entry: RegistryEntry | null; token?: string; onAdded: (id: string) => void }) {
  const reveal = useRevealOnMount<HTMLElement>();
  const [runtime, setRuntime] = useState<RuntimeKind>(entry?.runtime ?? 'process');
  const [name, setName] = useState(entry?.name ?? '');
  const [command, setCommand] = useState(entry?.command ?? '');
  const [args, setArgs] = useState((entry?.args ?? []).join(' '));
  const [image, setImage] = useState(entry?.image ?? '');
  const [env, setEnv] = useState((entry?.requires ?? []).map((k) => `${k}=`).join('\n'));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(!entry);
  const [creds, setCreds] = useState<CredentialInfo[]>([]);
  const toast = useToast();
  useEffect(() => {
    void api.credentials().then(setCreds).catch(() => {});
  }, []);
  // A required key with nothing typed is still satisfied when the vault already
  // holds a credential that answers to that env var — it fills in by reference.
  const vaultFor = (key: string): CredentialInfo | undefined => creds.find((c) => c.envVar === key);
  const typedValue = (key: string): string => env.split('\n').find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1).trim() ?? '';
  const missingRequired = (entry?.requires ?? []).some((key) => !typedValue(key) && !vaultFor(key));
  const willVault = token ? env.split('\n').some((line) => {
    const i = line.indexOf('=');
    return i > 0 && line.slice(i + 1).trim() && looksSecret(line.slice(0, i).trim());
  }) : false;

  const submit = async () => {
    setErr(null);
    setBusy(true);
    const id = (entry?.id ?? (name || command)).replace(/[^a-z0-9-]/gi, '-').toLowerCase() + (entry ? '' : `-${Date.now() % 1000}`);
    const envObj: Record<string, string> = {};
    for (const line of env.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0 && line.slice(i + 1).trim()) envObj[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    const displayName = name || entry?.name || command;
    // Secret-looking values go into the vault and the config carries a
    // reference; a required key left blank fills from an existing credential
    // that answers to that env var. Plain settings stay plain env.
    const plainEnv: Record<string, string> = {};
    const credentialRefs: Record<string, string> = {};
    for (const [key, value] of Object.entries(envObj)) {
      if (token && looksSecret(key)) {
        const existing = vaultFor(key);
        try {
          if (existing) {
            // Same env var, new value: that is a roll, not a second copy.
            if (value !== undefined) await api.rollCredential(existing.id, value, token);
            credentialRefs[key] = existing.id;
          } else {
            const made = await api.addCredential({ name: `${displayName} ${key}`, value, envVar: key, service: entry?.id }, token);
            credentialRefs[key] = made.id;
          }
          continue;
        } catch {
          /* vault unavailable → fall back to plain env rather than losing the add */
        }
      }
      plainEnv[key] = value;
    }
    for (const key of entry?.requires ?? []) {
      if (envObj[key] === undefined && !credentialRefs[key]) {
        const existing = vaultFor(key);
        if (existing) credentialRefs[key] = existing.id;
      }
    }
    const cfg: ManagedServerConfig = {
      id,
      name: displayName,
      runtime,
      command,
      args: args.trim() ? args.trim().split(/\s+/) : [],
      env: Object.keys(plainEnv).length ? plainEnv : undefined,
      credentialRefs: Object.keys(credentialRefs).length ? credentialRefs : undefined,
      image: runtime === 'docker' ? image.trim() || entry?.image : undefined,
      enabled: true,
    };
    try {
      await api.add(cfg);
      trackManagerFeature('server_added');
      toast.show(`Added ${cfg.name} — starting…`, 'success');
      onAdded(cfg.id);
    } catch (e) {
      setErr(e instanceof Error && e.message === '409' ? 'A server with that id already exists.' : 'Could not add the server, check the daemon logs.');
      toast.show(`Could not add ${cfg.name}`, 'error');
    }
    setBusy(false);
  };

  return (
    <section className="panel panel-scroll" style={{ marginTop: 14, padding: 18 }} ref={reveal}>
      <div className="row between">
        <b>{entry ? `Add ${entry.name}` : 'Add a custom server'}</b>
      </div>
      {entry && <p className="small muted" style={{ margin: '6px 0 0' }}>{entry.description}</p>}

      {entry && !advanced && (
        <>
          <div className="simple-add-fields">
            {(entry.requires ?? []).length > 0 ? (entry.requires ?? []).map((key) => (
              <label className="field" key={key}>
                {key}
                <input className="mono" value={env.split('\n').find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1) ?? ''} onChange={(e) => setEnv((current) => {
                  const lines = current.split('\n').filter((line) => !line.startsWith(`${key}=`));
                  return [...lines, `${key}=${e.target.value}`].join('\n');
                })} placeholder={vaultFor(key) ? `Using “${vaultFor(key)!.name}” from the vault` : 'Required value'} />
              </label>
            )) : <div className="small muted">Ready to add with the registry defaults.</div>}
            {willVault && (
              <div className="small muted" style={{ marginTop: 6 }}>
                🔐 Secret-looking values are stored in the credential vault and referenced — never written to
                servers.json.
              </div>
            )}
          </div>
          <div className="row between" style={{ marginTop: 14 }}>
            <span className="small" style={{ color: 'var(--danger)' }}>{err}</span>
            <div className="row">
              <button className="btn sm btn-ghost" onClick={() => setAdvanced(true)}>Advanced</button>
              <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || missingRequired}>{busy ? 'Adding…' : 'Add'}</button>
            </div>
          </div>
        </>
      )}
      {advanced && <div className="row" style={{ marginTop: 14, flexWrap: 'wrap', gap: 14 }}>
        <label className="field">
          Isolation
          <div className="seg">
            <button className={runtime === 'process' ? 'active' : ''} onClick={() => setRuntime('process')} title="Sandboxed child process — zero dependencies, lightest">💻 Local</button>
            <button className={runtime === 'docker' ? 'active' : ''} onClick={() => setRuntime('docker')} title="Container per server — strongest isolation, needs Docker">🐳 Docker</button>
          </div>
        </label>
        <label className="field" style={{ flex: 1, minWidth: 140 }}>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={entry?.name ?? 'my-server'} />
        </label>
      </div>}
      {advanced && runtime === 'docker' && (
        <label className="field" style={{ marginTop: 12 }}>
          Image
          <input className="mono" value={image} onChange={(e) => setImage(e.target.value)} placeholder="ghcr.io/org/mcp-server:latest" />
        </label>
      )}
      {advanced && <div className="row" style={{ marginTop: 12, flexWrap: 'wrap', gap: 14 }}>
        <label className="field" style={{ minWidth: 140 }}>
          {runtime === 'docker' ? 'Command (optional — image entrypoint if blank)' : 'Command'}
          <input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder={runtime === 'docker' ? '(entrypoint)' : 'npx'} />
        </label>
        <label className="field" style={{ flex: 1, minWidth: 220 }}>
          Arguments
          <input className="mono" value={args} onChange={(e) => setArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-filesystem ." />
        </label>
      </div>}
      {advanced && <label className="field" style={{ marginTop: 12 }}>
        Environment &amp; secrets (one KEY=value per line, never logged)
        <textarea value={env} onChange={(e) => setEnv(e.target.value)} rows={Math.max(2, env.split('\n').length)} />
      </label>}
      {advanced && <div className="row between" style={{ marginTop: 14 }}>
        <span className="small" style={{ color: 'var(--danger)' }}>{err}</span>
        <button className="btn btn-primary" onClick={() => void submit()} disabled={(runtime === 'docker' ? !image && !command : !command) || busy}>{busy ? 'Adding…' : 'Add & start'}</button>
      </div>}
    </section>
  );
}

/**
 * The two-word version of the row's verdict. Derived from the advice so the chip
 * and the sentence under it can never disagree; falls back to the raw `official`
 * flag for a daemon too old to send advice at all.
 */
function trustChip(e: RegistryEntry): { label: string; chipClass: string } | undefined {
  switch (e.advice?.kind) {
    case 'recommended':
    case 'official':
      return { label: '✓ Official', chipClass: 'chip-official' };
    case 'verified':
      return { label: '◑ Verified publisher', chipClass: 'chip-verified' };
    case 'community':
      return { label: 'Community', chipClass: '' };
    // `superseded` is a community server we *can* name a publisher for, so it
    // keeps the Community chip the row used to carry: "Unverified" over a note
    // naming the publisher is the contradiction the chip exists to remove.
    case 'superseded':
      return { label: 'Community', chipClass: '' };
    case 'deprecated':
      return { label: 'Deprecated', chipClass: 'chip-danger' };
    case 'unverified':
      return { label: 'Unverified', chipClass: '' };
    default:
      return e.official === true
        ? { label: '✓ Official', chipClass: 'chip-official' }
        : e.official === false
          ? { label: 'Community', chipClass: '' }
          : undefined;
  }
}

/** One catalog row (curated or registry-search result) with an Add button. */
function CatalogRow({
  e,
  onPick,
  onPrefer,
  highlight,
  added = false,
}: {
  e: RegistryEntry;
  added?: boolean;
  onPick: (e: RegistryEntry, hasTokenConnection?: boolean) => void;
  onPrefer?: (advice: Advice) => void;
  /** A `#connect/<id>` link points here. */
  highlight?: boolean;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!highlight) return;
    // After the panel's own scroll-into-view, which runs once this row has mounted.
    const t = setTimeout(() => rowRef.current?.scrollIntoView({ block: 'center' }), 150);
    return () => clearTimeout(t);
  }, [highlight]);
  const options = registryConnections(e);
  const [selectedId, setSelectedId] = useState(options[0]?.id);
  const selected = resolveRegistryConnection(e, selectedId);
  const selectedOption = options.find((option) => option.id === selectedId) ?? options[0];
  const runnable = selected.runnable !== false;
  const oauth = selected.runtime === 'remote' && selected.auth === 'oauth';
  const token = selected.runtime === 'remote' && selected.auth === 'token';
  const trust = trustChip(e);
  return (
    <div ref={rowRef} className={highlight ? 'list-row cred-focus' : 'list-row'}>
      <div className="row between wrap-gap">
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="row wrap-gap" style={{ gap: 8 }}>
            {e.recommended && <span className="rec-star" title="Recommended">★</span>}
            <span className="server-name">{e.name}</span>
            <NekkoLabsChip e={e} />
            {/* The chip is the verdict in two words, so it comes from the same
                verdict as the sentence below it. Before, the chip read the raw
                `official` namespace flag and could say "Official" over a note
                explaining the publisher is merely verified. */}
            {trust && (
              <span className={`chip ${trust.chipClass}`} title={e.publisher ? `Publisher: ${e.publisher}` : trust.label}>{trust.label}</span>
            )}
            <span className="chip">{RUNTIME_CHIP[selected.runtime] ?? '💻 local'}</span>
            {oauth && <span className="chip chip-accent">🔐 OAuth</span>}
            {token && <span className="chip chip-accent">🔑 Token</span>}
            {selected.source === 'registry' && <span className="chip chip-accent">registry</span>}
            {(selected.requires ?? []).map((r) => <span key={r} className="chip mono">{r}</span>)}
          </div>
          {e.description && <div className="small muted" style={{ marginTop: 3 }}>{e.description}</div>}
          <AdviceNote advice={e.advice} publisher={e.publisher} onPrefer={onPrefer} />
          {selectedOption?.description && <div className="small muted" style={{ marginTop: 3 }}>{selectedOption.description}</div>}
          {selected.note && <div className="small" style={{ marginTop: 3, color: 'var(--warning)' }}>{selected.note}</div>}
          {options.length > 1 && (
            <div className="seg" role="radiogroup" aria-label={`${e.name} connection method`} style={{ marginTop: 8, maxWidth: '100%', flexWrap: 'wrap' }}>
              {options.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={option.id === selectedId ? 'active' : ''}
                  role="radio"
                  aria-checked={option.id === selectedId}
                  onClick={() => setSelectedId(option.id)}
                  title={option.description}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="row">
          {e.homepage && <a className="small muted" href={e.homepage} target="_blank" rel="noreferrer">docs</a>}
          <button className="btn btn-catalog-add" onClick={() => onPick(selected, registryConnections(e).some((connection) => connection.auth === 'token'))} disabled={!runnable || added} title={runnable ? '' : selected.note ?? 'Not locally runnable'}>
            {added ? 'Added' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * One search for everything that can be added. An app and a tool are asked for
 * the same way, by name, so the person never has to know which list it is in.
 */
function AddDialog({ curated, installed, token, query = '', focusId, adding, onPick, onPrefer, onBack, onClose, onAdded, onCliDone }: {
  curated: RegistryEntry[];
  /** Ids already set up here, so their rows say so instead of offering a second. */
  installed: string[];
  token?: string;
  query?: string;
  /** A `#connect/<id>` link points at this entry: scroll to it and mark it. */
  focusId?: string;
  /** The entry being filled in, when it needs more than one click. */
  adding: RegistryEntry | 'custom' | null;
  onPick: (e: RegistryEntry | 'custom', hasTokenConnection?: boolean) => void;
  onPrefer?: (advice: Advice) => void;
  onBack: () => void;
  onClose: () => void;
  onAdded: (id: string) => void;
  onCliDone: () => void;
}) {
  const [q, setQ] = useState(query);
  const [browse, setBrowse] = useState(!query && !focusId);
  useEffect(() => { setQ(query); if (query || focusId) setBrowse(false); }, [query, focusId]);
  const [results, setResults] = useState<RegistryEntry[] | null>(null);
  const [cliResults, setCliResults] = useState<CliCatalogEntry[] | null>(null);
  const [cliCatalog, setCliCatalog] = useState<CliCatalogEntry[]>([]);
  const [searching, setSearching] = useState(false);
  // Bumped when an install finishes, so the row that changed says so.
  const [jobTick, setJobTick] = useState(0);
  const seq = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  // Opening Add is a request to search, so the cursor goes in the box. After the
  // dialog's own focus, which runs once this has mounted.
  useEffect(() => {
    if (adding || browse) return;
    const t = setTimeout(() => searchInput.current?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(t);
  }, [adding, browse]);

  // Popularity is fetched here, only when the dialog is opened, so the daemon
  // never reaches out on boot. The recommended set shows first instantly
  // (authored order); the rest re-sort by popularity once it arrives.
  const [pop, setPop] = useState<PopularityMap>({});
  useEffect(() => { if (!browse) void api.popularity().then(setPop).catch(() => {}); }, [browse]);
  useEffect(() => { if (!browse) void api.cliCatalog().then(setCliCatalog).catch(() => {}); }, [jobTick, browse]);
  const sortedCurated = useMemo(() => sortCatalog(curated, pop), [curated, pop]);

  const lastQuery = useRef('');
  useEffect(() => {
    const text = q.trim();
    // Bump first: a request still in flight for the old query must not bring the
    // list back after it was cleared.
    const mine = ++seq.current;
    // A finished install re-asks the same words; keep the rows (and the log
    // under one of them) on screen while it does.
    if (lastQuery.current !== text) { setResults(null); setCliResults(null); }
    lastQuery.current = text;
    if (!text || browse) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      const live = <T,>(set: (v: T) => void) => (v: T) => { if (mine === seq.current) set(v); };
      void Promise.allSettled([
        api.searchRegistry(text).catch(() => []).then(live(setResults)),
        api.searchClis(text).catch(() => []).then(live(setCliResults)),
      ]).then(() => { if (mine === seq.current) setSearching(false); });
    }, 300);
    return () => clearTimeout(t);
  }, [q, jobTick, browse]);

  const onJobDone = useCallback(() => { setJobTick((n) => n + 1); onCliDone(); }, [onCliDone]);
  const text = q.trim();
  const found = useMemo(
    () => visibleSearchResults(q, results ? rankSearchResults(sortCatalog(mergeCatalogSearch(sortedCurated, results, q), pop)) : null) ?? [],
    [q, results, sortedCurated, pop],
  );
  const ranked = useMemo(() => rankAddResults(text, found, cliResults ?? []), [text, found, cliResults]);
  const row = (e: RegistryEntry) => (
    <CatalogRow key={`s:${e.id}`} e={e} added={installed.includes(e.id)} onPick={onPick} onPrefer={onPrefer} highlight={focusId === e.id} />
  );
  const missing = cliCatalog.filter((c) => !c.installed);

  return (
    <Dialog title="Add an app or a tool" onClose={onClose} width={760}>
      {adding ? (
        <>
          <button className="btn sm btn-ghost" onClick={onBack}>Back to search</button>
          <AddServer entry={adding === 'custom' ? null : adding} token={token} onAdded={onAdded} />
        </>
      ) : browse ? (
        <Discovery curated={curated} renderRoute={row} onSearch={value => { setQ(value); setBrowse(false); }} />
      ) : (
        <>
          <button className="btn sm btn-ghost" onClick={() => { setBrowse(true); setQ(''); }}>Discover apps</button>
          <div className="catalog-search">
            <span className="cs-ic" aria-hidden="true">🔎</span>
            <input
              ref={searchInput}
              aria-label="Search apps and tools"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search apps and tools (github, slack, uv…)"
            />
            {searching && <span className="small muted" role="status">searching…</span>}
            {q && <button className="btn sm btn-ghost" onClick={() => { setQ(''); searchInput.current?.focus(); }}>Clear</button>}
          </div>
          <div className="add-list">
            {text ? (
              ranked.length > 0 ? (
                <div className="list">{ranked.map((m) => (m.kind === 'server'
                  ? row(found.find((e) => e.id === m.id)!)
                  : <CliInstallRow key={`c:${m.id}`} c={cliResults!.find((c) => c.id === m.id)!} token={token} onJobDone={onJobDone} />))}</div>
              ) : (
                <div className="list-row small muted">{searching ? 'Searching…' : `Nothing called “${text}”.`}</div>
              )
            ) : (
              <>
                <div className="list">{sortedCurated.map(row)}</div>
                {missing.length > 0 && <><h3>Tools for this computer</h3><div className="list">{missing.map((c) => <CliInstallRow key={c.id} c={c} token={token} onJobDone={onJobDone} />)}</div></>}
              </>
            )}
            {!searching && (
              <div className="list-row">
                <div className="row between wrap-gap">
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <span className="server-name">Something else</span>
                    <div className="small muted" style={{ marginTop: 3 }}>Any MCP server, by command (local) or image (Docker).</div>
                  </div>
                  <button className="btn" onClick={() => onPick('custom')}>Configure</button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

/**
 * How a client gets wired up, in three words for a picker card. `cli` isn't
 * here because a CLI's card says something more useful — whether we can see it
 * on this machine.
 */
const METHOD_LABEL: Record<string, string> = {
  config: 'Config file',
  manual: 'In-app setup',
  guide: 'Setup guide',
};

/**
 * The agent catalog: which harness are you connecting?
 *
 * "+ Add agent" asks this first, because it is the question that decides
 * everything after it — the name, and the one way that client gets connected.
 * The old flow asked for a name instead and then showed every client we know as
 * a row of tabs under the agent, which put the choice in the wrong place: an
 * agent called "Cursor" has no use for Claude Code's install command.
 */
function AgentPicker({
  targets, agents, busy, error, onPick, onCustom, onClose,
}: {
  targets: ConnectTargetStatus[];
  agents: AgentClientInfo[];
  busy: string | null;
  error: string | null;
  onPick: (t: ConnectTargetStatus) => void;
  onCustom: () => void;
  onClose?: () => void;
}) {
  const [guide, setGuide] = useState<ConnectTargetStatus | null>(null);
  const guideCard = useRef<HTMLButtonElement>(null);
  const returningFromGuide = useRef(false);
  useEffect(() => {
    if (!guide && returningFromGuide.current) {
      guideCard.current?.focus();
      returningFromGuide.current = false;
    }
  }, [guide]);
  return (
    <div className="agent-picker">
      <div className="row between">
        <div>
          <b>Which agent are you connecting?</b>
          <div className="small muted" style={{ marginTop: 3 }}>
            Each connected agent gets its own token — scoped to every server to start with, and revocable on its own.
          </div>
        </div>
        {onClose && <CloseButton label="Close agent picker" onClick={onClose} />}
      </div>
      {guide ? (
        <section className="connect-panel" aria-label={`${guide.name} setup guide`}>
          <div className="conn-head">
            <AgentMark id={guide.id} small />
            <span className="conn-title">Connect an agent in {guide.name}</span>
            {guide.homepage && <a className="small muted conn-docs" href={guide.homepage} target="_blank" rel="noreferrer">{guide.name} docs ↗</a>}
          </div>
          <div className="conn-body small muted">{guide.hint}</div>
          <button className="btn sm" style={{ marginTop: 10 }} autoFocus onClick={() => { returningFromGuide.current = true; setGuide(null); }}>Back to agents</button>
        </section>
      ) : <div className="ag-grid">
        {targets.map((t) => {
          const added = t.method !== 'guide' && agents.some((a) => a.target === t.id || (!a.target && a.name === t.name));
          const detected = t.method === 'cli' && t.found;
          const loading = busy === t.id;
          const state = loading
            ? 'Connecting…'
            : added
              ? 'Connected'
              : detected
                ? `Ready${t.version ? ` · v${t.version}` : ''}`
                : t.method === 'cli'
                  ? 'CLI not found'
                  : METHOD_LABEL[t.method];
          const tone = loading ? 'loading' : added ? 'connected' : detected ? 'ready' : t.method;
          return (
            <button
              key={t.id}
              className={`ag-card ${detected ? 'ag-found' : ''} ${added ? 'ag-added' : ''}`}
              disabled={loading}
              title={added ? `${t.name} is already connected — opens its instructions again` : t.hint}
              ref={t.method === 'guide' ? guideCard : undefined}
              onClick={() => t.method === 'guide' ? setGuide(t) : onPick(t)}
            >
              <AgentMark id={t.id} />
              <span className="ag-copy">
                <span className="ag-line">
                  <span className="ag-name">{t.name}</span>
                  <span className={`ag-state ${tone}`}><span className="ag-state-dot" />{state}</span>
                </span>
                <span className="ag-blurb small muted">{t.blurb ?? t.hint}</span>
              </span>
              <span className="ag-go" aria-hidden="true">›</span>
            </button>
          );
        })}
        <button className="ag-card ag-custom" onClick={onCustom}>
          <AgentMark />
          <span className="ag-copy">
            <span className="ag-line">
              <span className="ag-name">Custom agent</span>
              <span className="ag-state manual"><span className="ag-state-dot" />Custom setup</span>
            </span>
            <span className="ag-blurb small muted">Anything else that speaks MCP. You name it, and pick what it may reach.</span>
          </span>
          <span className="ag-go" aria-hidden="true">›</span>
        </button>
      </div>}
      {error && <div className="small" style={{ color: 'var(--danger)', marginTop: 10 }}>{error}</div>}
    </div>
  );
}

/**
 * "Connected agents" — the one place an agent gets connected. Each row is a
 * scoped gateway token with its per-server permissions, and its own Connect
 * panel showing that client's own way in: one click to have Hypergate run its
 * `mcp add`, the exact command if you'd rather run it yourself, the snippet for
 * its config file, or the endpoint to paste into its settings.
 */
function ConnectedAgents({ agents, servers, onChange }: { agents: AgentClientInfo[]; servers: ServerStatus[]; onChange: () => void }) {
  /** The catalog is open (from "+ Add agent"), or the custom-agent form is. */
  const [picking, setPicking] = useState(false);
  const [custom, setCustom] = useState<AgentClientInfo | 'new' | null>(null);
  /** Agent whose Connect panel is open, which client it opened on, and whether to install straight away. */
  const [connect, setConnect] = useState<{ id: string; target?: string; run?: boolean } | null>(null);
  const [targets, setTargets] = useState<ConnectTargetsInfo | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { void api.connectTargets().then(setTargets).catch(() => {}); }, []);
  const ins = useInstructions();
  const detected = detectedNotConnected(targets?.targets ?? [], ins.status, agents);

  /** A harness with no catalog entry (Codex, OpenCode): it connects as a custom agent carrying its name. */
  const addNamed = useCallback(async (name: string, key: string) => {
    setAdding(key);
    setErr(null);
    const agent = await api.addClient({ name, servers: '*' }).catch(() => null);
    setAdding(null);
    if (!agent) { setErr(`Could not create the ${name} agent — check the daemon logs.`); return; }
    onChange();
    setConnect({ id: agent.id });
  }, [onChange]);

  // Pick a known agent: create its scoped token and go straight to how it gets
  // connected. Re-picking one you already have reopens it rather than stacking
  // a duplicate — the catalog is a way in, not an "add another".
  const addKnown = useCallback(async (t: ConnectTargetStatus) => {
    setAdding(t.id);
    setErr(null);
    const existing = agents.find((a) => a.target === t.id) ?? agents.find((a) => !a.target && a.name === t.name);
    const agent = existing ?? (await api.addClient({ name: t.name, servers: '*', target: t.id }).catch(() => null));
    setAdding(null);
    if (!agent) {
      setErr(`Could not create the ${t.name} agent — check the daemon logs.`);
      return;
    }
    setPicking(false);
    onChange();
    // A detected CLI is genuinely one click: create, install, show the outcome.
    setConnect({ id: agent.id, target: t.id, run: !existing && t.method === 'cli' && t.found });
  }, [agents, onChange]);

  const picker = (onClose?: () => void) => (
    <AgentPicker
      targets={targets?.targets ?? []}
      agents={agents}
      busy={adding}
      error={err}
      onPick={(t) => void addKnown(t)}
      onCustom={() => { setPicking(false); setCustom('new'); }}
      onClose={onClose}
    />
  );

  return (
    <>
      <div className="section-title">
        Connected agents
        <span className="rt">
          <button
            className={`btn sm ${picking ? '' : 'btn-accent'}`}
            onClick={() => { setPicking((v) => !v); setCustom(null); setErr(null); }}
          >
            {picking ? 'Close' : '+ Add agent'}
          </button>
        </span>
      </div>
      <InstructionsFirstOffer ins={ins} />
      {agents.length === 0 && detected.length === 0 && !picking && !custom && (
        <EmptyState glyph="🔌" title="No agents connected yet.">
          Add an agent to give it access to the gateway.
        </EmptyState>
      )}
      <div className="agent-cards">
        {agents.map((a) => (
          <AgentRow
            key={a.id}
            agent={a}
            servers={servers}
            connect={connect?.id === a.id ? connect : null}
            onConnect={() => setConnect(connect?.id === a.id ? null : { id: a.id })}
            onChange={onChange}
            ins={ins}
          />
        ))}
        {detected.map((d) => (
          <DetectedAgentCard key={d.key} detected={d} ins={ins} busy={adding !== null}
            connecting={adding !== null && (adding === d.key || adding === d.target?.id)}
            onConnect={() => void (d.target ? addKnown(d.target) : addNamed(d.name, d.key))} />
        ))}
      </div>
      {picking && <PickerRow>{picker()}</PickerRow>}
      {err && !picking && <div role="alert" className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{err}</div>}
      {custom && (
        <AgentEditor
          agent={custom === 'new' ? null : custom}
          servers={servers}
          onClose={() => setCustom(null)}
          onSaved={(saved, created) => {
            setCustom(null);
            onChange();
            // A brand-new agent isn't connected to anything yet — go straight to how.
            if (created) setConnect({ id: saved.id });
          }}
        />
      )}
    </>
  );
}

interface DetectedAgent {
  key: string;
  name: string;
  /** What gave it away: a CLI on PATH, or its config folder. */
  found: string;
  /** The catalog entry it connects through, when there is one. */
  target?: ConnectTargetStatus;
  /** Its global instruction file, when it has one. */
  harness?: InstructionsHarnessInfo;
}

/** Connection setup state is separate from recent MCP activity. */
function AgentConnectionStatus({ connected }: { connected: boolean }) {
  return <span className={`agent-connection ${connected ? 'is-connected' : ''}`}
    title={connected ? 'A gateway connection is configured; this does not indicate recent activity.' : undefined}><span className="dot" aria-hidden="true" />
    {connected ? 'Connected' : 'Detected, not connected'}
  </span>;
}

function DetectedAgentCard({ detected: d, ins, busy, connecting, onConnect }: {
  detected: DetectedAgent; ins: Instructions; busy: boolean; connecting: boolean; onConnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  const h = d.harness;
  return (
    <ExpandRow open={open} onToggle={() => setOpen((v) => !v)} label={d.name} className="agent-card" animated
      head={<><AgentMark id={d.target?.id} name={d.name} /><span className="ag-copy"><span className="server-name">{d.name}</span>
        <AgentConnectionStatus connected={false} /></span></>}>
      <Block label="Connect">
        <div className="row wrap-gap">
          <span className="small muted">{d.found}</span>
          <button className="btn sm btn-accent" disabled={busy} onClick={onConnect}>{connecting ? 'Connecting…' : 'Connect'}</button>
        </div>
      </Block>
      {h && <Block label="Instructions"><AgentInstructionsBlock h={h} ins={ins} /></Block>}
    </ExpandRow>
  );
}

/**
 * Agents this machine has that no connected agent stands for: a catalog CLI on
 * PATH, or a harness whose config folder exists. One row per thing, so a
 * harness that serves a detected CLI (Gemini) is folded into that CLI's row.
 */
function detectedNotConnected(
  targets: ConnectTargetStatus[],
  status: InstructionsStatusResponse | null,
  agents: AgentClientInfo[],
): DetectedAgent[] {
  const connected = (t: { id: string; name: string }) => agents.some((a) => a.target === t.id || (!a.target && a.name === t.name));
  const out: DetectedAgent[] = [];
  const covered = new Set<string>();
  for (const t of targets) {
    if (t.method !== 'cli' || !t.found || connected(t)) continue;
    const harness = harnessFor(status, { target: t.id, name: t.name });
    if (harness) covered.add(harness.id);
    out.push({ key: t.id, name: t.name, found: `CLI found${t.version ? ` · v${t.version}` : ''}`, target: t, harness });
  }
  for (const h of status?.harnesses ?? []) {
    if (!h.detected || covered.has(h.id)) continue;
    const viaTarget = h.targets.some((id) => agents.some((a) => a.target === id));
    const viaName = agents.some((a) => !a.target && a.name.trim().toLowerCase() === h.name.toLowerCase());
    if (viaTarget || viaName) continue;
    // Connect through the entry this machine can actually use, if it has one.
    const own = h.targets.map((id) => targets.find((t) => t.id === id)).filter((t): t is ConnectTargetStatus => !!t);
    const target = own.find((t) => t.found && t.method !== 'cli') ?? own[0];
    out.push({ key: `harness-${h.id}`, name: h.name, found: 'config folder found', target, harness: h });
  }
  return out;
}

/** The agent picker's roster row, which scrolls itself into view when it opens. */
function PickerRow({ children }: { children: ReactNode }) {
  const reveal = useRevealOnMount<HTMLDivElement>();
  return (
    <div className="list-row agent-picker-row" ref={reveal}>
      {children}
    </div>
  );
}

/**
 * A custom agent's name, edited where it is shown.
 *
 * There is no Edit button any more: for an agent you named, the name *is* the
 * control — click it and type. For one picked from the catalog there is nothing
 * to edit (it is Cursor, and calling it something else would only make the row
 * lie about whose token it is), so that name renders as text and the daemon
 * refuses the rename too.
 */
function AgentName({ agent, onChange }: { agent: AgentClientInfo; onChange: () => void }) {
  const [value, setValue] = useState(agent.name);
  const [failed, setFailed] = useState(false);
  // The list is re-polled every couple of seconds; follow a name that changed
  // underneath us rather than pinning the stale one in the box.
  useEffect(() => setValue(agent.name), [agent.name]);

  const commit = async () => {
    const next = value.trim();
    if (!next || next === agent.name) { setValue(agent.name); setFailed(false); return; }
    try {
      await api.updateClient(agent.id, { name: next });
      setFailed(false);
      onChange();
    } catch {
      setFailed(true);
      setValue(agent.name);
    }
  };

  return (
    <input
      className={`agent-name-input ${failed ? 'bad' : ''}`}
      value={value}
      aria-label="Agent name"
      title={failed ? 'That rename did not save — check the daemon logs' : 'Click to rename'}
      size={Math.max(6, value.length)}
      // The row opens when you click it; clicking into the name is asking to
      // type, not to open the row.
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') { setValue(agent.name); e.currentTarget.blur(); }
      }}
    />
  );
}

function AgentPresenceBadge({ lastUsed }: { lastUsed?: string }) {
  const presence = agentPresence(lastUsed);
  return (
    <span className={`agent-presence agent-presence-${presence.id}`} title={presence.title}>
      <span className="agent-presence-led" aria-hidden="true" />
      {presence.label}
    </span>
  );
}

function AgentConnectDisclosure({
  agent, connect,
}: {
  agent: AgentClientInfo;
  connect: { id: string; target?: string; run?: boolean } | null;
}) {
  const [open, setOpen] = useState(!!connect);
  const panelId = useId();
  useEffect(() => { if (connect) setOpen(true); }, [connect]);
  const verb = agent.lastUsed ? 'Reconnect' : 'Connect';

  return (
    <div className={`connect-disclosure ${open ? 'open' : ''}`}>
      <button
        className="connect-disclosure-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="connect-disclosure-caret"><Caret open={open} /></span>
        <span className="connect-disclosure-copy">
          <strong>{verb} {agent.name}</strong>
          <span>Client setup and connection instructions</span>
        </span>
      </button>
      {open && (
        <div id={panelId} className="connect-disclosure-panel">
          <AgentConnect agent={agent} initialTarget={connect?.target} autoRun={connect?.run} />
        </div>
      )}
    </div>
  );
}

function AgentRow({
  agent, servers, connect, onConnect, onChange, teamUrl, ins,
}: {
  agent: AgentClientInfo;
  servers: ServerStatus[];
  connect: { id: string; target?: string; run?: boolean } | null;
  onConnect: () => void;
  onChange: () => void;
  /** For a person: the team listener's URL, when team access is on. */
  teamUrl?: string;
  /** Instruction-file status. Agents only: a person has no harness. */
  ins?: Instructions;
}) {
  const person = agent.kind === 'person';
  const harness = ins && !person ? harnessFor(ins.status, agent) : undefined;
  const [copied, copy] = useCopy();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** Opened by hand. A quick-connect from the picker opens it from outside. */
  const [opened, setOpened] = useState(false);
  const open = opened || !!connect;
  const all = agent.servers === '*';
  const ids = agent.servers === '*' ? [] : agent.servers;
  /** Ids the agent still lists but that no longer exist, shown so they can be cleared. */
  const orphaned = ids.filter((id) => !servers.some((s) => s.id === id));
  const allowed = all ? servers.length : servers.filter((s) => ids.includes(s.id)).length;
  const [permErr, setPermErr] = useState<string | null>(null);
  const flip = async (serverId: string, allowedNow: boolean) => {
    setBusy(serverId);
    setPermErr(null);
    try {
      await api.setAgentServer(agent.id, serverId, allowedNow);
    } catch {
      setPermErr('Could not change that permission. Check the daemon logs.');
    }
    setBusy(null);
    onChange();
  };
  const toggle = () => {
    // A row the picker opened is closed by clearing that, or it would spring
    // straight back open on the next render.
    if (connect) { onConnect(); setOpened(false); return; }
    setOpened((v) => !v);
  };
  const reach = all ? (
    <span className="chip chip-accent" title="Including any server added later">all servers</span>
  ) : servers.length === 0 ? (
    <span className="small muted">no servers configured yet</span>
  ) : allowed === 0 ? (
    <span className="chip" style={{ color: 'var(--danger)' }}>blocked, no servers</span>
  ) : (
    <span className="small muted">can use {allowed}/{servers.length} servers</span>
  );
  const activity = <><AgentPresenceBadge lastUsed={agent.lastUsed} />
    <span className="small muted agent-last-used">{agent.lastUsed ? `used ${fmtRel(agent.lastUsed)}` : 'never used'}</span></>;
  const remove = <IconBtn icon="trash" label={`Remove ${agent.name}`} tone="danger" onClick={() => { void api.removeClient(agent.id).then(onChange); }} />;
  return (
    <ExpandRow
      open={open}
      onToggle={toggle}
      label={agent.name}
      className={person ? undefined : 'agent-card'}
      animated={!person}
      head={person ? (
        <>
          <span className="ag-mark small person-mark" aria-hidden="true">
            {agent.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')}
          </span>
          <AgentName agent={agent} onChange={onChange} />{reach}
        </>
      ) : (
        <><AgentMark id={agent.target} name={agent.name} /><span className="ag-copy"><span className="server-name">{agent.name}</span>
          <AgentConnectionStatus connected /></span></>
      )}
      actions={person ? <>{activity}{remove}</> : undefined}
    >
      {!person && <div className="agent-detail-summary row wrap-gap">
        {agent.target ? <span className="chip" title="Added from the agent catalog">official</span> : <AgentName agent={agent} onChange={onChange} />}
        {reach}{activity}
        {harness && !harness.current && <InstructionsChip h={harness} />}
        {remove}
      </div>}
      <Block label="Token">
        <div className="row wrap-gap">
          <span className="tok mono">{show ? agent.token : '••••••••••••••••'}</span>
          <button className="btn sm btn-ghost" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
          <button className="btn sm" onClick={() => copy(`tok-${agent.id}`, agent.token)}>{copied === `tok-${agent.id}` ? 'Copied!' : 'Copy token'}</button>
        </div>
      </Block>

      {/* Permissions are editable right here: one click per server, no dialog.
          The chips are the state and the control at once, so "what may this
          agent reach" and "change it" are the same place. */}
      <Block label="Can use">
        <div className="perm-row">
          {all && <span className="chip chip-accent" title="Including any server added later">all servers</span>}
          {servers.length === 0 ? (
            <span className="small muted">no servers configured yet</span>
          ) : (
            servers.map((s) => {
              const on = all || ids.includes(s.id);
              return (
                <button
                  key={s.id}
                  className={`chip chip-toggle ${on ? 'on' : 'off'}`}
                  aria-pressed={on}
                  disabled={busy === s.id}
                  title={on ? `Click to block ${s.name} for ${agent.name}` : `Click to allow ${s.name} for ${agent.name}`}
                  onClick={() => void flip(s.id, !on)}
                >
                  {on ? '✓' : '✕'} {s.name}
                </button>
              );
            })
          )}
          {orphaned.map((id) => (
            <button
              key={id}
              className="chip chip-toggle on"
              aria-pressed
              disabled={busy === id}
              title="This server is no longer configured. Click to drop it from the list"
              onClick={() => void flip(id, false)}
            >
              ✓ {id} <span className="muted">(gone)</span>
            </button>
          ))}
          {!all && ids.length === 0 && (
            <span className="chip" style={{ color: 'var(--danger)' }}>blocked, no servers</span>
          )}
          {permErr && <span className="small" style={{ color: 'var(--danger)' }}>{permErr}</span>}
        </div>
      </Block>

      <ToolPermissions agent={agent} servers={servers} onChange={onChange} />

      {/* Its harness's global instruction file: setup while there is something
          to do, a one-line status once the block is in. */}
      {harness && ins && (
        <Block label="Instructions">
          <AgentInstructionsBlock h={harness} ins={ins} />
        </Block>
      )}

      {person ? (
        <Block label="Connect">
          {teamUrl ? (
            <div className="conn-fields">
              <div className="conn-field">
                <span className="small muted">URL</span>
                <code className="mono">{teamUrl}</code>
                <button className="btn sm" onClick={() => copy(`url-${agent.id}`, teamUrl)}>{copied === `url-${agent.id}` ? 'Copied!' : 'Copy'}</button>
              </div>
              <div className="conn-field">
                <span className="small muted">Header</span>
                <code className="mono">Authorization: Bearer ••••••</code>
                <button className="btn sm" onClick={() => copy(`hdr-${agent.id}`, `Authorization: Bearer ${agent.token}`)}>{copied === `hdr-${agent.id}` ? 'Copied!' : 'Copy'}</button>
              </div>
              <span className="small muted">Send both to {agent.name} privately. Their agent adds an HTTP MCP server with this URL and header.</span>
            </div>
          ) : (
            <span className="small muted">Team access is off, so this token only works on this machine. Turn it on in Settings to share the gateway.</span>
          )}
        </Block>
      ) : (
        <AgentConnectDisclosure agent={agent} connect={connect} />
      )}
    </ExpandRow>
  );
}

/**
 * Tool-level permissions inside an agent's (or person's) allowed servers.
 *
 * One switch for read-only mode, then each allowed server's tools as chips that
 * are both the state and the control, like the server chips above. Read-only is
 * the server's own claim (`readOnlyHint`), and the copy says so: Hypergate can
 * enforce it, not verify it.
 */
function ToolPermissions({ agent, servers, onChange }: { agent: AgentClientInfo; servers: ServerStatus[]; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openServer, setOpenServer] = useState<string | null>(null);
  const readOnly = agent.tools?.readOnly === true;
  const blocked = new Set(agent.tools?.blocked ?? []);
  const reachable = servers.filter((s) => agent.servers === '*' || agent.servers.includes(s.id));
  const change = async (key: string, req: { readOnly?: boolean; tool?: string; allowed?: boolean }) => {
    setBusy(key);
    setErr(null);
    try {
      await api.setAgentTools(agent.id, req);
    } catch {
      setErr('Could not change that permission. Check the daemon logs.');
    }
    setBusy(null);
    onChange();
  };
  const limits = (readOnly ? 1 : 0) + blocked.size;
  return (
    <Block label="Tools">
      <div className="tool-perm">
        <div className="setting-row tool-perm-ro">
          <div className="setting-text">
            <div className="tool-perm-title">Read-only tools only</div>
            <div className="small muted">
              Only tools their server declares read-only. That is the server's own claim; Hypergate enforces it but cannot verify it.
            </div>
          </div>
          <button
            className={`toggle sm ${readOnly ? 'on' : ''}`}
            role="switch"
            aria-checked={readOnly}
            aria-label={`Read-only tools only for ${agent.name}`}
            disabled={busy === 'ro'}
            onClick={() => void change('ro', { readOnly: !readOnly })}
          >
            <span className="knob" />
          </button>
        </div>
        {reachable.length > 0 && (
          <div className="tool-perm-servers">
            {reachable.map((s) => {
              const details: ToolInfo[] = s.toolDetails ?? s.tools.map((name) => ({ name }));
              const off = details.filter((t) => blocked.has(`${s.id}__${t.name}`) || (readOnly && t.annotations?.readOnlyHint !== true)).length;
              const isOpen = openServer === s.id;
              return (
                <div key={s.id} className="tool-perm-server">
                  <button className="tool-perm-head" aria-expanded={isOpen} onClick={() => setOpenServer(isOpen ? null : s.id)}>
                    <Caret open={isOpen} />
                    <span className="tool-perm-name">{s.name}</span>
                    <span className="small muted">
                      {details.length - off}/{details.length} tools
                    </span>
                  </button>
                  {isOpen && (
                    <div className="perm-row tool-perm-chips">
                      {details.length === 0 && <span className="small muted">This server reports no tools yet.</span>}
                      {details.map((t) => {
                        const full = `${s.id}__${t.name}`;
                        const ro = t.annotations?.readOnlyHint === true;
                        const hiddenByMode = readOnly && !ro;
                        const on = !blocked.has(full) && !hiddenByMode;
                        return (
                          <button
                            key={full}
                            className={`chip chip-toggle ${on ? 'on' : 'off'}`}
                            aria-pressed={on}
                            disabled={busy === full || hiddenByMode}
                            title={
                              hiddenByMode
                                ? `${t.name} is not declared read-only, so read-only mode hides it`
                                : on
                                  ? `Click to block ${t.name} for ${agent.name}`
                                  : `Click to allow ${t.name} for ${agent.name}`
                            }
                            onClick={() => void change(full, { tool: full, allowed: !on })}
                          >
                            {on ? '✓' : '✕'} {t.name}
                            {!ro && <span className="tool-perm-flag" title="Not declared read-only: may change things">writes</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {limits === 0 && reachable.length > 0 && <span className="small muted">Every tool of every allowed server.</span>}
        {err && <span className="small" style={{ color: 'var(--danger)' }}>{err}</span>}
      </div>
    </Block>
  );
}

/**
 * People: teammates who reach this gateway over the opt-in team listener.
 *
 * A person is scoped exactly like an agent (servers, then tools) but has no
 * harness to connect; they get a URL and a token, and only while team access
 * is on. Their token is refused for the vault, installs and the audit log.
 */
function PeopleSection({
  people, servers, onChange, onOpenSettings,
}: {
  people: AgentClientInfo[];
  servers: ServerStatus[];
  onChange: () => void;
  onOpenSettings: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [team, setTeam] = useState<TeamInfo | null>(null);
  useEffect(() => { void api.team().then(setTeam).catch(() => {}); }, [people.length]);
  const add = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setErr(null);
    // A person starts with no servers: sharing is opted into server by server.
    const made = await api.addClient({ name: n, servers: [], kind: 'person' }).catch(() => null);
    setBusy(false);
    if (!made) { setErr('Could not add that person. Check the daemon logs.'); return; }
    setName('');
    setAdding(false);
    onChange();
  };
  return (
    <>
      <div className="section-title">
        Team members
        <span className="rt">
          <button className={`btn sm ${adding ? '' : 'btn-accent'}`} onClick={() => { setAdding((v) => !v); setErr(null); }}>
            {adding ? 'Close' : '+ Invite a person'}
          </button>
        </span>
      </div>
      <div className={`team-status ${team?.listening ? 'on' : ''}`}>
        <span className="team-status-dot" aria-hidden="true" />
        {team?.listening ? (
          <span>Team access is on at <code className="mono">{team.url}</code>. People's tokens work there; nothing else does.</span>
        ) : (
          <span>Team access is off: only this machine can reach the gateway.{' '}
            <button className="btn sm btn-ghost" onClick={onOpenSettings}>Set up team access</button>
          </span>
        )}
      </div>
      {adding && (
        <div className="panel panel-form">
          <div className="row wrap-gap">
            <input
              autoFocus
              placeholder="Their name, e.g. Ada"
              value={name}
              aria-label="Person's name"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void add(); }}
            />
            <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={() => void add()}>Add person</button>
            <span className="small muted">They start with no servers. Allow the ones you want to share.</span>
          </div>
          {err && <div className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{err}</div>}
        </div>
      )}
      {people.length > 0 ? (
        <div className="panel"><div className="list">
          {people.map((p) => (
            <AgentRow key={p.id} agent={p} servers={servers} connect={null} onConnect={() => {}} onChange={onChange} teamUrl={team?.url} />
          ))}
        </div></div>
      ) : !adding ? (
        <div className="panel"><div className="empty">
          <b>No one else yet.</b>
          <div className="small">Invite a teammate to give them their own token, scoped to the servers and tools you choose.</div>
        </div></div>
      ) : null}
    </>
  );
}

/**
 * Settings > Team access: the one switch that opens a port to the network.
 *
 * Off by default. On, a second listener on the address chosen here serves the
 * gateway alone, to people's tokens alone. A Tailscale address is offered first
 * because the listener is plain HTTP and Tailscale encrypts the hop.
 */
function TeamAccessSettings({ token }: { token?: string }) {
  const [t, setT] = useState<TeamInfo | null>(null);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, copy] = useCopy();
  useEffect(() => {
    void api.team().then((info) => {
      setT(info);
      setHost(info.host || info.addresses[0]?.address || '');
      setPort(String(info.port));
    }).catch(() => setErr('Could not load team access settings.'));
  }, []);
  const save = async (patch: Partial<TeamSettings>) => {
    if (!token) { setErr('No gateway token, reload the page.'); return; }
    setBusy(true);
    setErr(null);
    try {
      setT(await api.setTeam(token, patch));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save team access.');
    }
    setBusy(false);
  };
  const chosen = t?.addresses.find((a) => a.address === host);
  return (
    <>
      <div className="section-title">Team access</div>
      <p className="small muted section-sub">
        Share this gateway with teammates. When on, Hypergate also listens on one network address you pick, and that
        address answers only the MCP gateway and only to the tokens of people you add under Team. Your
        agents' tokens, the vault and this manager stay on this machine.
      </p>
      <div className="panel">
        {!t ? (
          <div className="list-row small muted">{err ?? 'Loading…'}</div>
        ) : (
          <div className="list">
            <div className="list-row">
              <div className="setting-row">
                <div className="setting-text">
                  <div className="setting-label">Share the gateway with people</div>
                  <div className="small muted">
                    {t.listening && t.url ? (
                      <>Listening at <code className="mono">{t.url}</code>{' '}
                        <button className="btn sm btn-ghost" onClick={() => copy('team-url', t.url!)}>{copied === 'team-url' ? 'Copied!' : 'Copy'}</button>
                      </>
                    ) : t.error ? (
                      <span style={{ color: 'var(--danger)' }}>Could not listen: {t.error}</span>
                    ) : (
                      'Off. Only this machine can reach the gateway.'
                    )}
                  </div>
                </div>
                <button
                  className={`toggle ${t.enabled ? 'on' : ''}`}
                  role="switch"
                  aria-checked={t.enabled}
                  aria-label="Share the gateway with people"
                  disabled={busy || (!t.enabled && !host)}
                  onClick={() => void save({ enabled: !t.enabled, host, port: Number(port) })}
                >
                  <span className="knob" />
                </button>
              </div>
            </div>
            <div className="list-row">
              <div className="row wrap-gap team-fields">
                <label className="field">
                  Address
                  <select value={host} onChange={(e) => setHost(e.target.value)} disabled={busy}>
                    {t.addresses.length === 0 && <option value="">No network address found</option>}
                    {t.addresses.map((a) => (
                      <option key={a.address} value={a.address}>
                        {a.address} ({a.tailscale ? 'Tailscale, recommended' : a.iface})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Port
                  <input className="mono" value={port} inputMode="numeric" size={6} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} disabled={busy} />
                </label>
                {(host !== t.host || Number(port) !== t.port) && t.enabled && (
                  <button className="btn btn-primary" disabled={busy || !host} onClick={() => void save({ host, port: Number(port) })}>Apply</button>
                )}
              </div>
              <div className="small muted" style={{ marginTop: 8 }}>
                {chosen?.tailscale
                  ? 'Tailscale encrypts traffic between devices on your tailnet, so tokens are not readable on the way.'
                  : 'This listener is plain HTTP. On a shared network a token can be read in transit; prefer a Tailscale address where you can.'}
              </div>
              {err && <div className="small" style={{ color: 'var(--danger)', marginTop: 6 }}>{err}</div>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

const SHELL_LABEL: Record<ConnectShell, string> = { powershell: 'PowerShell', cmd: 'cmd.exe', bash: 'bash / zsh' };

/**
 * The connect panel for one agent: how *this* client gets connected.
 *
 * An agent added from the catalog knows what it is, so this shows one client's
 * instructions and nothing else. (It used to show a tab per client under every
 * agent, which offered Cursor's config file under an agent called "Claude Code"
 * — six wrong answers surrounding the right one.) A custom agent is the only
 * case where we genuinely don't know, so that one gets a client chooser.
 *
 * Whatever the route, the exact command or snippet is on screen — quoted for the
 * shell you're actually in — so the button is a shortcut, not a black box.
 */
function AgentConnect({ agent, initialTarget, autoRun }: { agent: AgentClientInfo; initialTarget?: string; autoRun?: boolean }) {
  const [info, setInfo] = useState<AgentConnectInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<string | undefined>(initialTarget);
  const [shell, setShell] = useState<ConnectShell | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectResult | null>(null);
  /** A deep link was handed to the OS; the outcome belongs to the other app now. */
  const [launched, setLaunched] = useState(false);
  const [copied, copy] = useCopy();
  const verb = agent.lastUsed ? 'Reconnect' : 'Connect';
  /** Guards the quick-connect auto-install so a re-render can't fire it twice. */
  const ran = useRef(false);

  const run = useCallback(async (targetId: string) => {
    setBusy(true);
    setResult(null);
    const r = await api.connect(agent.id, targetId).catch(() => null);
    if (r?.ok) trackManagerFeature('agent_connected');
    setResult(r ?? { ok: false, target: targetId, command: '', output: '', error: 'The daemon could not run the command.' });
    setBusy(false);
  }, [agent.id]);

  useEffect(() => {
    setFailed(false);
    void api
      .connectInfo(agent.id)
      .then((i) => {
        setInfo(i);
        setShell((s) => s ?? i.defaultShell);
        // An official agent has exactly one answer; a custom one starts on the
        // client this machine actually has.
        setTab((t) => t ?? i.target ?? i.targets.find((x) => x.method === 'cli' && x.found)?.id ?? i.targets[0]?.id);
        if (autoRun && initialTarget && !ran.current) {
          ran.current = true;
          void run(initialTarget);
        }
      })
      .catch(() => setFailed(true));
  }, [agent.id, autoRun, initialTarget, run]);

  if (failed) return <div className="connect-panel small" style={{ color: 'var(--danger)' }}>Could not load connect options — is the daemon still running?</div>;
  if (!info || !shell) return <div className="connect-panel small muted">Loading connect options…</div>;

  const t = info.targets.find((x) => x.id === (info.target ?? tab));
  return (
    <div className="connect-panel">
      <div className="conn-head">
        {info.target ? (
          <span className="conn-title">{verb} {t?.name ?? info.target}</span>
        ) : (
          <label className="conn-pick small muted">
            This agent's client
            <select
              className="client-select"
              value={tab ?? ''}
              onChange={(e) => { setTab(e.target.value); setResult(null); }}
            >
              {info.targets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.method === 'cli' && x.found ? ' · detected' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {t?.homepage && (
          <a className="small muted conn-docs" href={t.homepage} target="_blank" rel="noreferrer">docs ↗</a>
        )}
      </div>

      {t && (
        <div className="conn-body">
          {t.hint && <div className="small muted">{t.hint}</div>}
          {t.note && <div className="small" style={{ color: 'var(--warning)', marginTop: 6 }}>{t.note}</div>}

          {t.method === 'cli' ? (
            <>
              <div className="row wrap-gap" style={{ marginTop: 10 }}>
                <button className="btn btn-primary" disabled={!t.found || busy} onClick={() => void run(t.id)}>
                  {busy ? `${verb}ing…` : `${verb} ${t.name}`}
                </button>
                {t.found ? (
                  <span className="small muted">
                    Runs the command below and registers it as <code>{info.entryName}</code>, replacing any earlier entry of that name.
                  </span>
                ) : (
                  <span className="small" style={{ color: 'var(--warning)' }}>
                    <code>{t.command}</code> isn't on your PATH{t.install ? <> — install with <code>{t.install}</code></> : null}.
                  </span>
                )}
              </div>
              <div className="shellbar">
                <span className="small muted">or run it yourself in</span>
                <div className="seg">
                  {info.shells.map((s) => (
                    <button key={s} className={shell === s ? 'active' : ''} onClick={() => setShell(s)}>{SHELL_LABEL[s]}</button>
                  ))}
                </div>
                <div className="spacer" style={{ flex: 1 }} />
                <button className="btn sm" onClick={() => copy('cmd', t.commands?.[shell] ?? '')}>{copied === 'cmd' ? 'Copied!' : 'Copy command'}</button>
              </div>
              <pre className="snippet">{t.commands?.[shell]}</pre>
              {/* No CLI on this machine is not a dead end when we know the file. */}
              {!t.found && t.snippet && (
                <>
                  <div className="row wrap-gap" style={{ marginTop: 10 }}>
                    <span className="small muted">or write it yourself into</span>
                    <code className="path">{t.configPath ?? `${t.name}'s MCP config`}</code>
                    <div className="spacer" style={{ flex: 1 }} />
                    <button className="btn sm" onClick={() => copy('snip', t.snippet ?? '')}>{copied === 'snip' ? 'Copied!' : 'Copy snippet'}</button>
                  </div>
                  <pre className="snippet">{t.snippet}</pre>
                </>
              )}
            </>
          ) : t.method === 'deeplink' && t.deepLink ? (
            /* The client connects itself: one button that brings it forward,
               and the file to write by hand if it isn't installed here. */
            <>
              <div className="row wrap-gap" style={{ marginTop: 10 }}>
                <button className="btn btn-primary" onClick={() => { setLaunched(true); connectClient('nekko-agent', t.deepLink!); }}>
                  {verb} {t.name}
                </button>
                <span className="small muted">
                  Opens {t.name} and asks it to connect. It confirms with you there, and gets its own scoped token, so this
                  link carries no credential.
                </span>
              </div>
              {launched && (
                <div className="conn-result ok">
                  <b>✓ Handed to {t.name}.</b>
                  <span className="small"> Finish in its window; this agent goes online once it does.</span>
                </div>
              )}
              <div className="row wrap-gap" style={{ marginTop: 10 }}>
                <span className="small muted">or, if {t.name} isn't on this machine yet, write it into</span>
                <code className="path">{t.configPath ?? `${t.name}'s MCP config`}</code>
                <div className="spacer" style={{ flex: 1 }} />
                <button className="btn sm" onClick={() => copy('snip', t.snippet ?? '')}>{copied === 'snip' ? 'Copied!' : 'Copy snippet'}</button>
              </div>
              <pre className="snippet">{t.snippet}</pre>
            </>
          ) : t.method === 'manual' ? (
            /* No file to write and no CLI to run: this client keeps its MCP list
               in its own UI, so hand over exactly the two values it will ask for. */
            <>
              <div className="conn-fields">
                <div className="conn-field">
                  <span className="small muted">Server URL</span>
                  <code className="path">{info.url}</code>
                  <button className="btn sm" onClick={() => copy('url', info.url)}>{copied === 'url' ? 'Copied!' : 'Copy'}</button>
                </div>
                <div className="conn-field">
                  <span className="small muted">Header</span>
                  <code className="path">Authorization: Bearer {(t.token ?? '').slice(0, 8)}…</code>
                  <button className="btn sm" onClick={() => copy('hdr', `Authorization: Bearer ${t.token ?? ''}`)}>
                    {copied === 'hdr' ? 'Copied!' : 'Copy'}
                  </button>
                </div>
                <div className="conn-field">
                  <span className="small muted">Token only</span>
                  <code className="path">{(t.token ?? '').slice(0, 8)}••••••</code>
                  <button className="btn sm" onClick={() => copy('tok', t.token ?? '')}>{copied === 'tok' ? 'Copied!' : 'Copy'}</button>
                </div>
              </div>
              <div className="small muted" style={{ marginTop: 8 }}>
                Transport is streamable HTTP. Name the entry <code>{info.entryName}</code> so a later re-connect replaces it.
              </div>
            </>
          ) : (
            <>
              {t.configPath && (
                <div className="row wrap-gap" style={{ marginTop: 10 }}>
                  <span className="small muted">Paste into</span>
                  <code className="path">{t.configPath}</code>
                  <div className="spacer" style={{ flex: 1 }} />
                  <button className="btn sm" onClick={() => copy('snip', t.snippet ?? '')}>{copied === 'snip' ? 'Copied!' : 'Copy snippet'}</button>
                </div>
              )}
              <pre className="snippet">{t.snippet}</pre>
            </>
          )}

          {result && (
            <div className={`conn-result ${result.ok ? 'ok' : 'err'}`}>
              <b>{result.ok ? `✓ Connected — ${info.entryName} is registered.` : result.error ?? 'That did not work.'}</b>
              {result.ok && <span className="small"> Restart the client if it was already running.</span>}
              {result.output && <pre className="snippet">{result.output}</pre>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AgentEditor({
  agent, servers, onClose, onSaved,
}: {
  agent: AgentClientInfo | null;
  servers: ServerStatus[];
  onClose: () => void;
  /** `created` is true for a brand-new agent, which still needs connecting. */
  onSaved: (saved: AgentClientInfo, created: boolean) => void;
}) {
  const reveal = useRevealOnMount<HTMLElement>();
  const [name, setName] = useState(agent?.name ?? '');
  const [all, setAll] = useState(agent ? agent.servers === '*' : true);
  const [sel, setSel] = useState<Set<string>>(new Set(agent && agent.servers !== '*' ? agent.servers : []));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (id: string) => {
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (!name.trim()) { setErr('Give the agent a name.'); return; }
    setErr(null);
    setBusy(true);
    const scoped: '*' | string[] = all ? '*' : [...sel];
    try {
      const saved = agent
        ? await api.updateClient(agent.id, { name: name.trim(), servers: scoped })
        : await api.addClient({ name: name.trim(), servers: scoped });
      onSaved(saved, !agent);
    } catch {
      setErr('Could not save the agent, check the daemon logs.');
    }
    setBusy(false);
  };

  return (
    <section className="panel panel-scroll" style={{ marginTop: 14, padding: 18 }} ref={reveal}>
      <div className="row between">
        <b>{agent ? `Edit ${agent.name}` : 'Add a custom agent'}</b>
        <CloseButton label="Close agent editor" onClick={onClose} />
      </div>
      <p className="small muted" style={{ margin: '6px 0 0' }}>
        For a client that isn't in the catalog. You name it, and you can rename it later from its row.
      </p>
      <label className="field" style={{ marginTop: 14, maxWidth: 320 }}>
        Agent name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. research-bot" />
      </label>

      <div className="field" style={{ marginTop: 14 }}>
        Allowed servers
        <label className="perm-check" style={{ marginTop: 6 }}>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          <span><b>All servers</b> <span className="small muted">— including any added later</span></span>
        </label>
        {!all && (
          <div className="perm-list">
            {servers.length === 0 && <div className="small muted">No servers yet — add a server first, then scope this agent to it.</div>}
            {servers.map((s) => (
              <label key={s.id} className="perm-check">
                <input type="checkbox" checked={sel.has(s.id)} onChange={() => toggle(s.id)} />
                <span>{s.name} <span className="small muted mono">{s.id}</span></span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="row between" style={{ marginTop: 14 }}>
        <span className="small" style={{ color: 'var(--danger)' }}>{err}</span>
        <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>{busy ? 'Saving…' : agent ? 'Save' : 'Create agent'}</button>
      </div>
    </section>
  );
}

/**
 * "Command-line tools": which CLIs are installed on this machine (many MCP
 * servers need one — `uvx` for Python servers, `docker` for the Docker runtime,
 * `flyctl` for Fly, `nekko-agent` for the Nekko Agent server) plus a quick search to
 * check any command. Local + shell-free; nothing leaves the machine.
 *
 * This lists what you *have*. It used to list all 22 tools we know of and mark
 * the absent ones "missing", which read as a fault report — as though the app
 * wanted them and something had gone wrong — when the honest meaning was only
 * "we have heard of this and you have not installed it". Nobody needs a
 * standing list of software they don't own. The ones you don't have are a
 * suggestion, so they live behind "Install a tool", where they are an offer
 * rather than a complaint.
 */
function CliSection({ token, requests, onRequestsChange }: {
  token?: string;
  requests: CliInstallRequest[];
  onRequestsChange: () => void;
}) {
  const [clis, setClis] = useState<CliStatus[] | null>(null);
  const [open, setOpen] = useState(true);
  const [offering, setOffering] = useState(false);
  const [catalog, setCatalog] = useState<CliCatalogEntry[] | null>(null);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CliCatalogEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [check, setCheck] = useState<CliCheckResult | null>(null);
  // Bumped when a job finishes, so an open search re-asks and the row that was
  // just installed (or removed) flips its state instead of showing a stale offer.
  const [jobTick, setJobTick] = useState(0);
  const seq = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  // A CLI that just finished installing is scrolled to once its row is in the list.
  const pendingReveal = useRef<string | null>(null);

  const refreshClis = useCallback(() => {
    // Which managers this machine has is no longer asked for separately: the
    // daemon answers it per install route, so the catalog carries the answer
    // and the two can never disagree about whether a route can run here.
    void api.clis().then(setClis).catch(() => setClis([]));
  }, []);
  useEffect(() => {
    refreshClis();
  }, [refreshClis]);

  // A finished install/uninstall changes both lists; the catalog only reloads
  // if it was ever opened.
  const onJobDone = useCallback((job?: CliJob) => {
    if (job?.status === 'succeeded' && job.action !== 'uninstall') pendingReveal.current = job.cliId;
    refreshClis();
    setJobTick((t) => t + 1);
    setCatalog((was) => {
      if (was) void api.cliCatalog().then(setCatalog).catch(() => {});
      return was;
    });
  }, [refreshClis]);

  // The lookup: what could I install that answers to this? Two things happen per
  // query and they answer different questions — the catalogs say what the tool
  // *is* and whether it is the one the provider recommends, the PATH probe says
  // whether this exact command is already here. Debounced together, one
  // generation at a time, so a slow npm reply can't overwrite a newer query.
  useEffect(() => {
    const query = q.trim();
    setCheck(null);
    // Bump first, so a lookup still in flight cannot bring the list back after
    // the box was cleared.
    const mine = ++seq.current;
    if (!query) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      void api
        .checkCli(query)
        .then((r) => { if (mine === seq.current) setCheck(r); })
        .catch(() => { /* the catalog result is the useful half */ });
      void api
        .searchClis(query)
        .then((r) => { if (mine === seq.current) setResults(r); })
        .catch(() => { if (mine === seq.current) setResults([]); })
        .finally(() => { if (mine === seq.current) setSearching(false); });
    }, 350);
    return () => clearTimeout(t);
    // jobTick: a finished install/uninstall re-asks the same query.
  }, [q, jobTick]);

  // The browse list is the same data the search draws on, so it loads on first
  // open rather than with the page.
  const openOffer = useCallback(() => {
    setOffering((v) => !v);
    searchInput.current?.focus({ preventScroll: true });
    if (!catalog) void api.cliCatalog().then(setCatalog).catch(() => setCatalog([]));
  }, [catalog]);

  useEffect(() => {
    const id = pendingReveal.current;
    if (!id || !clis?.some((c) => c.id === id && c.found)) return;
    pendingReveal.current = null;
    requestAnimationFrame(() => { revealRow(`cli:${id}`); });
  }, [clis]);

  const installed = (clis ?? []).filter((c) => c.found);
  const query = q.trim().toLowerCase();
  const matches = (c: CliStatus): boolean =>
    !query || c.name.toLowerCase().includes(query) || c.command.toLowerCase().includes(query) || c.description.toLowerCase().includes(query);
  const filtered = installed.filter(matches);
  const available = (catalog ?? []).filter((c) => !c.installed);
  // A command found on PATH that no catalog row covers still earns a row: it is
  // the honest answer to "have I got this?" for anything at all, catalogued or not.
  const covered = (results ?? []).some((r) => r.command.toLowerCase() === query) || installed.some((c) => c.command.toLowerCase() === query);
  const showAdhoc = !!check?.found && !covered;
  const entryFor = (id: string): CliCatalogEntry | undefined =>
    (catalog ?? []).find((e) => e.id === id) ?? (results ?? []).find((e) => e.id === id);
  const loadCatalog = useCallback(() => {
    if (!catalog) void api.cliCatalog().then(setCatalog).catch(() => setCatalog([]));
  }, [catalog]);

  return (
    <>
      <div className="section-title">
        Command-line tools
        <span className="rt">
          {clis && <span className="small muted" style={{ marginRight: 8 }}>{installed.length} detected</span>}
          <button className="btn sm" onClick={() => setOpen((v) => !v)}>{open ? 'Hide' : 'Show'}</button>
        </span>
      </div>
      {requests.length > 0 && (
        <div className="panel"><div className="list">
          {requests.map((r) => (
            <CliRequestRow key={r.id} r={r} token={token} onAnswered={onRequestsChange} onJobDone={onJobDone} />
          ))}
        </div></div>
      )}
      {open && (
        <>
          <div className="catalog-search cli-search">
            <span className="cs-ic" aria-hidden="true">🔎</span>
            <input
              ref={searchInput}
              aria-label="Find or check a CLI tool"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Find a tool to install, or check one you have (playwright, docker, jq…)"
            />
            {searching && <span className="small muted">searching…</span>}
            {q && <button className="btn sm btn-ghost" onClick={() => { setQ(''); searchInput.current?.focus(); }}>Clear</button>}
          </div>
          <div className="panel"><div className="list">
            {!clis ? (
              <div className="list-row small muted">Detecting installed tools…</div>
            ) : (
              <>
                {showAdhoc && <CliCheckRow name={q.trim()} result={check} checking={false} />}
                {filtered.map((c) => (
                  <CliRow key={c.id} c={c} token={token} entry={entryFor(c.id)} onOpenManage={loadCatalog} onJobDone={onJobDone} />
                ))}
                {!query && filtered.length === 0 && <div className="list-row small muted">No known tools detected on your PATH yet.</div>}
              </>
            )}
          </div></div>
          {query && (
            <div style={{ marginTop: 12 }}>
              <div className="small muted" style={{ marginBottom: 6 }}>
                Available to install: the curated set first, then Homebrew core, then the npm registry.
              </div>
              <div className="list">
                {results === null ? (
                  <div className="list-row small muted">Looking up “{q.trim()}”…</div>
                ) : results.length === 0 ? (
                  <div className="list-row small muted">
                    No installable tool found for “{q.trim()}” on npm or in Homebrew core.
                    {check && !check.found && <> It isn’t on your PATH either.</>}
                  </div>
                ) : (
                  results.map((c) => <CliInstallRow key={c.id} c={c} token={token} onJobDone={onJobDone} />)
                )}
              </div>
            </div>
          )}
          {!query && (
            <div className="row between wrap-gap" style={{ marginTop: 12 }}>
              <span className="small muted">Search above for any tool, or browse the ones Hypergate knows how to use.</span>
              <button className="btn sm" onClick={openOffer}>{offering ? 'Close' : 'Install a tool'}</button>
            </div>
          )}
          {!query && offering && (
            <div className="list" style={{ marginTop: 10 }}>
              {catalog === null ? (
                <div className="list-row small muted">Loading the catalog…</div>
              ) : available.length === 0 ? (
                <div className="list-row small muted">You already have every tool in the curated set.</div>
              ) : (
                available.map((c) => <CliInstallRow key={c.id} c={c} token={token} onJobDone={onJobDone} />)
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}

const CLI_CHANNEL_CHIP: Record<string, string> = { curated: 'curated', npm: 'npm', brew: 'Homebrew' };

/**
 * Run one CLI lifecycle job and follow it to the end. Polls at the update
 * cadence (400ms) only while a job is live; the returned `job` snapshot drives
 * the status line and the log pane.
 */
function useCliJob(token: string | undefined, onDone?: (job: CliJob) => void) {
  const toast = useToast();
  const [job, setJob] = useState<CliJob | null>(null);
  const [starting, setStarting] = useState(false);
  const doneFor = useRef<string | null>(null);

  useEffect(() => {
    if (!job || job.status !== 'running') return;
    let live = true;
    const t = setInterval(() => {
      void api.cliJob(job.id).then((j) => { if (live) setJob(j); }).catch(() => {});
    }, 400);
    return () => { live = false; clearInterval(t); };
  }, [job?.id, job?.status]);

  useEffect(() => {
    if (!job || job.status === 'running' || doneFor.current === job.id) return;
    doneFor.current = job.id;
    const action = job.action === 'reauth' ? 'setup' : job.action;
    if (job.status === 'succeeded') toast.show(`${job.name}: ${action} finished`, 'success');
    else if (job.status === 'failed') toast.show(`${job.name}: ${action} failed${job.error ? `: ${job.error}` : ''}`, 'error');
    onDone?.(job);
  }, [job, onDone, toast]);

  const start = useCallback(async (body: StartCliJobRequest, name: string) => {
    if (!token) { toast.show('The daemon is not reachable yet.', 'error'); return; }
    setStarting(true);
    try {
      setJob(await api.startCliJob(body, token));
    } catch {
      toast.show(`Could not start the ${body.action} for ${name}. Is another job for it running?`, 'error');
    } finally {
      setStarting(false);
    }
  }, [token, toast]);

  const kill = useCallback(() => {
    if (job && token) void api.killCliJob(job.id, token).catch(() => {});
  }, [job, token]);

  const dismiss = useCallback(() => setJob(null), []);
  return { job, starting, start, kill, dismiss };
}

/** Keep a row on screen while its job runs: scroll it into view when a job starts. */
function useScrollOnJob<T extends HTMLElement>(job: CliJob | null) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (job) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [job?.id]);
  return ref;
}

/** The live (or finished) job under a row: status, the exact command, the log, and Stop. */
function CliJobPane({ job, onKill, onDismiss }: { job: CliJob; onKill: () => void; onDismiss: () => void }) {
  const running = job.status === 'running';
  const activity: Record<CliJobAction, string> = {
    install: 'installing…',
    uninstall: 'uninstalling…',
    repair: 'repairing…',
    upgrade: 'upgrading…',
    reauth: 'setting up…',
  };
  return (
    <div style={{ marginTop: 8 }}>
      <div className="row between wrap-gap" style={{ marginBottom: 6 }}>
        <span className="row" style={{ gap: 8 }}>
          {running ? (
            <span className="pill pill-starting"><span className="dot" />{activity[job.action]}</span>
          ) : job.status === 'succeeded' ? (
            <span className="pill pill-ready"><span className="dot" />done</span>
          ) : (
            <span className="pill pill-errored"><span className="dot" />{job.status}</span>
          )}
          <code className="mono small">{job.command}</code>
        </span>
        <span className="row" style={{ gap: 6 }}>
          {running && <button className="btn sm btn-warn" onClick={onKill}>Stop</button>}
          {!running && <button className="btn sm btn-ghost" onClick={onDismiss}>Dismiss</button>}
        </span>
      </div>
      {job.error && !running && <div className="small" style={{ color: 'var(--danger)', marginBottom: 6 }}>{job.error}</div>}
      {job.lines.length > 0 ? <LogConsole lines={job.lines} /> : running ? <div className="small muted">Waiting for output…</div> : null}
    </div>
  );
}

function CliSetupStep({
  auth,
  busy,
  copied,
  copyKey,
  automatic = false,
  status,
  onCopy,
  onRun,
}: {
  auth: NonNullable<CliCatalogEntry['auth']>;
  busy: boolean;
  copied: string | null;
  copyKey: string;
  automatic?: boolean;
  status?: CliJob['status'];
  onCopy: () => void;
  onRun: () => void;
}) {
  const message =
    status === 'succeeded'
      ? 'Account setup finished. This CLI is ready to use.'
      : status === 'running'
        ? 'Account setup is running.'
        : status === 'failed' || status === 'killed'
          ? 'Account setup did not finish. Try again, or copy the command to your terminal.'
          : automatic && auth.runnable
            ? 'Next: Hypergate starts account setup automatically.'
            : auth.runnable
              ? 'Set up the account this CLI will use.'
              : 'Next: finish account setup in your terminal.';
  return (
    <div className="cli-installs">
      <div className="small muted">{message}</div>
      <span className="cli-install">
        <span className="small muted">setup</span>
        <code className="mono">{auth.command}</code>
        {auth.runnable && (
          <button className="btn sm" disabled={busy} onClick={onRun}>
            {status === 'succeeded' ? 'Run again' : status === 'failed' || status === 'killed' ? 'Try again' : 'Run'}
          </button>
        )}
        <button className="btn sm btn-ghost" onClick={onCopy}>{copied === copyKey ? 'Copied!' : 'Copy'}</button>
      </span>
      {auth.note && <div className="small muted">{auth.note}</div>}
    </div>
  );
}

/**
 * Prefer the manager whose footprint the installed path shows, since managing a
 * tool the way it was installed is the only route that will actually find it.
 * Otherwise take the daemon's ranking, which already puts a system package
 * manager this machine has ahead of a language one.
 */
function guessManager(path: string | undefined, routes: CliInstallOption[]): string | undefined {
  const p = (path ?? '').toLowerCase();
  const hints: [string, string][] = [
    ['homebrew', 'brew'], ['cellar', 'brew'], ['linuxbrew', 'brew'],
    ['pnpm', 'pnpm'], ['.bun', 'bun'], ['scoop', 'scoop'], ['chocolatey', 'choco'],
    ['.cargo', 'cargo'], ['pipx', 'pipx'], ['npm', 'npm'],
  ];
  for (const [needle, manager] of hints) {
    if (p.includes(needle) && routes.some((r) => r.manager === manager)) return manager;
  }
  // Nothing on the path names a manager this tool has a route for, so the copy
  // on disk came from somewhere else: the vendor's own installer, or a manual
  // download. Prefer the script route, which re-runs that installer and offers
  // no uninstall, over a system manager whose `uninstall` would not find this
  // binary at all. Bun is the case that shows it: `~/.bun/bin/bun` is where its
  // own installer puts it *and* where it installs global packages, and the tool
  // has no `bun` route of its own, so ranking alone would offer to
  // `brew uninstall` a binary Homebrew never placed.
  const script = routes.find((r) => r.manager === 'script');
  if (p && script) return script.manager;
  return (routes.find((r) => r.available !== false) ?? routes[0])?.manager;
}

/**
 * One tool you could install: what it is, whether it's the one its provider
 * recommends, and the ways to get it on *this* machine.
 *
 * The install routes are one horizontal choice (npm / pnpm / Homebrew / …) and
 * one action button that runs whatever is selected, because a button per route
 * made the row a wall of buttons and hid which one would actually run. Routes
 * Hypergate can run itself (a known package manager, no shell tricks) install
 * in-app with a live log; a vendor script or download page stays copy-only on
 * purpose, and says so instead of graying out. A route whose manager is missing
 * from this machine says that too, in text, not just a disabled button.
 */
function CliInstallRow({ c, token, onJobDone }: {
  c: CliCatalogEntry;
  token?: string;
  onJobDone: (job?: CliJob) => void;
}) {
  const [copied, copy] = useCopy();
  const [sel, setSel] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const { job, starting, start, kill, dismiss } = useCliJob(token, onJobDone);
  const rowRef = useScrollOnJob<HTMLDivElement>(job);
  const autoSetupFor = useRef<string | null>(null);
  useEffect(() => {
    if (!c.auth?.runnable || !job || job.action !== 'install' || job.status !== 'succeeded' || autoSetupFor.current === job.id) return;
    autoSetupFor.current = job.id;
    void start({ action: 'reauth', cliId: c.id }, c.name);
  }, [c.auth?.runnable, c.id, c.name, job, start]);
  const routes = (c.installs ?? []).filter((option) => !/^https?:\/\//i.test(option.command));
  const download = (c.installs ?? []).find((option) => /^https?:\/\//i.test(option.command));
  // Neither a command nor a link: "Comes with Node.js" is the whole answer.
  const prose = routes.length === 0 && !download ? c.install?.trim() : undefined;
  // Routes arrive ranked best-first with `available` already answered by the
  // daemon (see rankInstall + annotateCli), so the row picks the first runnable
  // one rather than re-deriving a preference the daemon has already applied.
  // An unprobed route reads as available, not missing: the daemon is the judge,
  // so a hiccup on one request can never dead-end every Install button.
  const pick =
    routes.find((o) => o.label === sel && o.available !== false) ??
    routes.find((o) => o.runner && o.available !== false) ??
    routes.find((o) => o.runner) ??
    routes[0];
  const runnable = !!pick?.runner;
  const missing = runnable && pick!.available === false;
  const busy = starting || job?.status === 'running';
  const setupStatus = job?.action === 'reauth' ? job.status : undefined;
  const showSetup = !!c.auth && (c.installed || job?.action === 'reauth' || (job?.action === 'install' && job.status === 'succeeded'));
  const body: Omit<StartCliJobRequest, 'action' | 'manager'> =
    c.channel === 'curated' ? { cliId: c.id } : { channel: c.channel, package: c.package ?? c.id };
  const run = (action: CliJobAction): void => {
    setArmed(false);
    void start({ action, manager: pick?.manager, ...body }, c.name);
  };

  return (
    <div className="list-row" ref={rowRef}>
      <div className="row between wrap-gap">
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="row wrap-gap" style={{ gap: 8 }}>
            {c.recommended && <span className="rec-star" title="Recommended">★</span>}
            <span className="server-name">{c.name}</span>
            <span className="chip mono">{c.command}</span>
            {c.installed && <span className="pill pill-ready"><span className="dot" />installed</span>}
            <span className="chip">{c.category}</span>
            {c.channel !== 'curated' && <span className="chip chip-accent">{CLI_CHANNEL_CHIP[c.channel] ?? c.channel}</span>}
            {c.latest && <span className="small muted">v{c.latest}</span>}
            {typeof c.popularity === 'number' && (
              <span className="small muted" title="Homebrew installs in the last 30 days">{fmtNum(c.popularity)} installs/mo</span>
            )}
          </div>
          {c.description && <div className="small muted" style={{ marginTop: 3 }}>{c.description}</div>}
          <AdviceNote advice={c.advice} publisher={c.publisher} onPrefer={(advice) => advice.prefer?.install && copy(`pref-${c.id}`, advice.prefer.install)} />
          {prose && <div className="small muted" style={{ marginTop: 3 }}>{prose}</div>}
          {pick && (
            <div className="cli-installs">
              {routes.length > 1 && (
                <span className="seg" role="tablist" aria-label="Install with">
                  {routes.map((o) => (
                    <button
                      key={o.label}
                      className={pick.label === o.label ? 'active' : ''}
                      disabled={o.available === false}
                      title={o.available === false ? `${o.label} is unavailable` : undefined}
                      aria-pressed={pick.label === o.label}
                      onClick={() => {
                        setSel(o.label);
                        setArmed(false);
                      }}
                    >
                      {o.label}
                    </button>
                  ))}
                </span>
              )}
              <span className="cli-install">
                {routes.length === 1 && <span className="small muted">{pick.label}</span>}
                <code className="mono">{pick.command}</code>
                {runnable && !c.installed && (
                  <button
                    className="btn sm btn-accent"
                    disabled={busy || missing}
                    onClick={() => run('install')}
                  >
                    Install
                  </button>
                )}
                {runnable && c.installed && (
                  <>
                    <button className="btn sm" disabled={busy || missing} title="Reinstall over the same route" onClick={() => run('repair')}>
                      Repair
                    </button>
                    {pick.uninstall &&
                      (armed ? (
                        <>
                          <button className="btn sm btn-danger" disabled={busy} onClick={() => run('uninstall')}>
                            Uninstall {c.name}
                          </button>
                          <button className="btn sm btn-ghost" onClick={() => setArmed(false)}>Cancel</button>
                        </>
                      ) : (
                        <button className="btn sm btn-warn" disabled={busy || missing} onClick={() => setArmed(true)}>
                          Uninstall…
                        </button>
                      ))}
                  </>
                )}
                <button className="btn sm btn-ghost" onClick={() => copy(`cli-${c.id}`, pick.command)}>
                  {copied === `cli-${c.id}` ? 'Copied!' : 'Copy'}
                </button>
              </span>
              {!runnable && (
                <div className="small muted">Run this one in your terminal: Hypergate runs package-manager commands and the vendor's own install script, and this is neither.</div>
              )}
              {missing && (
                <div className="small muted">
                  {pick.label} is unavailable, so Hypergate can't run this route; copy it or pick another.
                </div>
              )}
              {pick.note && <div className="small muted">{pick.note}</div>}
            </div>
          )}
          {showSetup && c.auth && (
            <CliSetupStep
              auth={c.auth}
              busy={busy}
              copied={copied}
              copyKey={`setup-${c.id}`}
              automatic={job?.action === 'install' && job.status === 'succeeded'}
              status={setupStatus}
              onCopy={() => copy(`setup-${c.id}`, c.auth!.command)}
              onRun={() => run('reauth')}
            />
          )}
          {job && <CliJobPane job={job} onKill={kill} onDismiss={dismiss} />}
        </div>
        <div className="row">
          {download && <a className="btn sm" href={download.command} target="_blank" rel="noreferrer">Get it ↗</a>}
          {c.homepage && <a className="small muted" href={c.homepage} target="_blank" rel="noreferrer">docs</a>}
        </div>
      </div>
    </div>
  );
}

/**
 * One tool you have. Account setup stays visible because it is part of making
 * an installed CLI useful; Manage opens repair (reinstall over the same route)
 * and an armed uninstall. Each shows its exact command with Run and Copy, so
 * the button is a shortcut rather than a black box. With several install routes
 * the choice is explicit, defaulting to the one the resolved path suggests.
 */
function CliRow({ c, token, entry, onOpenManage, onJobDone }: {
  c: CliStatus;
  token?: string;
  entry?: CliCatalogEntry;
  onOpenManage: () => void;
  onJobDone: (job?: CliJob) => void;
}) {
  const [copied, copy] = useCopy();
  const [managing, setManaging] = useState(false);
  const [manager, setManager] = useState<string | undefined>();
  const [armed, setArmed] = useState(false);
  const { job, starting, start, kill, dismiss } = useCliJob(token, onJobDone);
  const rowRef = useScrollOnJob<HTMLDivElement>(job);

  const routes = (entry?.installs ?? []).filter((o) => o.manager);
  const chosen = routes.find((o) => o.manager === (manager ?? guessManager(c.path, routes))) ?? routes[0];
  const busy = starting || job?.status === 'running';
  const setupStatus = job?.action === 'reauth' ? job.status : undefined;
  const runAction = (action: CliJobAction): void => {
    void start({ action, cliId: c.id, manager: chosen?.manager }, c.name);
    setArmed(false);
  };
  const upgrade = c.upgrade;
  const showUpgrade = c.updateAvailable && c.latestVersion;
  const upgradeReason = upgrade?.reason ?? 'No in-app upgrade route is available.';
  const update = (): void => {
    if (!upgrade?.command || !upgrade.manager) return;
    if (!managing) onOpenManage();
    setManaging(true);
    void start({ action: 'upgrade', cliId: c.id, manager: upgrade.manager }, c.name);
  };

  return (
    <div className="list-row cli-tool-row" data-reveal={`cli:${c.id}`} ref={rowRef}>
      <div className="list-head between wrap-gap">
        <div className="cli-tool-info">
          <div className="row wrap-gap" style={{ gap: 8 }}>
            <span className="pill pill-ready"><span className="dot" />installed</span>
            <span className="server-name">{c.name}</span>
            <span className="chip mono">{c.command}</span>
            <span className="chip">{c.category}</span>
            {c.version && <span className="small muted">v{c.version}</span>}
            {c.updateAvailable && c.latestVersion && (
              <span className="chip chip-update" title={`Update available: v${c.version ?? '?'} to v${c.latestVersion}`}>
                v{c.latestVersion} available
              </span>
            )}
          </div>
          {c.description && <div className="small muted" style={{ marginTop: 3 }}>{c.description}</div>}
          {c.path && <div className="small muted mono" style={{ marginTop: 3, wordBreak: 'break-all' }}>{c.path}</div>}
          {showUpgrade && !upgrade?.command && (
            <div className="small muted" style={{ marginTop: 3 }}>{upgradeReason}</div>
          )}
          {c.auth && (
            <CliSetupStep
              auth={c.auth}
              busy={busy}
              copied={copied}
              copyKey={`setup-${c.id}`}
              status={setupStatus}
              onCopy={() => copy(`setup-${c.id}`, c.auth!.command)}
              onRun={() => runAction('reauth')}
            />
          )}
          {managing && (
            <div style={{ marginTop: 8 }}>
              {showUpgrade && upgrade?.command && (
                <div className="cli-install" style={{ marginBottom: 8 }}>
                  <span className="small muted">update</span>
                  <code className="mono">{upgrade.command}</code>
                  <button className="btn sm btn-ghost" onClick={() => copy(`up-${c.id}`, upgrade.command!)}>
                    {copied === `up-${c.id}` ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              )}
              {routes.length > 1 && (
                <div className="row wrap-gap" style={{ gap: 8, marginBottom: 8 }}>
                  <span className="small muted">via</span>
                  <span className="seg">
                    {routes.map((o) => (
                      <button
                        key={o.manager}
                        className={chosen?.manager === o.manager ? 'active' : ''}
                        disabled={o.available === false}
                        title={o.available === false ? `${o.label} is unavailable` : undefined}
                        aria-pressed={chosen?.manager === o.manager}
                        onClick={() => { setManager(o.manager); setArmed(false); }}
                      >
                        {o.label}
                      </button>
                    ))}
                  </span>
                </div>
              )}
              {chosen ? (
                <>
                  <div className="cli-install" style={{ marginBottom: 6 }}>
                    <span className="small muted">repair</span>
                    <code className="mono">{chosen.repair ?? chosen.command}</code>
                    <button className="btn sm" disabled={busy || chosen.available === false} onClick={() => runAction('repair')}>Run</button>
                    <button className="btn sm btn-ghost" onClick={() => copy(`rep-${c.id}`, chosen.repair ?? chosen.command)}>
                      {copied === `rep-${c.id}` ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                  {chosen.uninstall && (
                    <div className="cli-install">
                      <span className="small muted">uninstall</span>
                      <code className="mono">{chosen.uninstall}</code>
                      {armed ? (
                        <>
                          <button className="btn sm btn-danger" disabled={busy || chosen.available === false} onClick={() => runAction('uninstall')}>Uninstall {c.name}</button>
                          <button className="btn sm btn-ghost" onClick={() => setArmed(false)}>Cancel</button>
                        </>
                      ) : (
                        <button className="btn sm btn-warn" disabled={busy || chosen.available === false} onClick={() => setArmed(true)}>Uninstall…</button>
                      )}
                      <button className="btn sm btn-ghost" onClick={() => copy(`un-${c.id}`, chosen.uninstall!)}>
                        {copied === `un-${c.id}` ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="small muted">
                  {entry ? 'This tool was not installed through a package manager Hypergate can drive; manage it the way it was installed.' : 'Loading the catalog…'}
                </div>
              )}
              {job && <CliJobPane job={job} onKill={kill} onDismiss={dismiss} />}
            </div>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          {showUpgrade && (
            <button
              className="btn sm btn-accent"
              disabled={busy || !upgrade?.command}
              title={upgrade?.command ? `Update through ${upgrade.label}` : upgradeReason}
              onClick={update}
            >
              Update
            </button>
          )}
          <button
            className="btn sm"
            onClick={() => {
              setManaging((v) => !v);
              if (!managing) onOpenManage();
            }}
          >
            {managing ? 'Close' : 'Manage'}
          </button>
          {c.homepage && <a className="small muted" href={c.homepage} target="_blank" rel="noreferrer">docs</a>}
        </div>
      </div>
    </div>
  );
}

/** An agent's pending install request: who wants what, why, and the two answers. */
function CliRequestRow({ r, token, onAnswered, onJobDone }: {
  r: CliInstallRequest;
  token?: string;
  onAnswered: () => void;
  onJobDone: (job?: CliJob) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<CliJob | null>(null);
  const [setup, setSetup] = useState<CliAuthHint>();
  const answer = async (verdict: 'approve' | 'deny'): Promise<void> => {
    if (!token) return;
    setBusy(true);
    try {
      const res = await api.answerCliRequest(r.id, verdict, token);
      if (res.job) {
        setJob(res.job);
        setSetup(res.setup);
        toast.show(`Installing ${r.cliName}…`, 'success');
      } else {
        onAnswered();
        if (verdict === 'deny') toast.show(`Denied ${r.agentName}'s request for ${r.cliName}`);
      }
    } catch {
      toast.show(`Could not ${verdict} the request. Is another job for this tool running?`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="list-row">
      <div className="row between wrap-gap">
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="row wrap-gap" style={{ gap: 8 }}>
            <span className="pill pill-starting"><span className="dot" />requested</span>
            <span className="server-name">{r.cliName}</span>
            {r.channel && <span className="chip chip-accent">{CLI_CHANNEL_CHIP[r.channel] ?? r.channel}</span>}
            <span className="small muted">asked by {r.agentName}{r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}</span>
          </div>
          {r.reason && <div className="small muted" style={{ marginTop: 3 }}>“{r.reason}”</div>}
          {job && (
            <CliJobFollower
              initial={job}
              followUp={setup?.runnable ? { action: 'reauth', cliId: r.cliId } : undefined}
              onDone={(j) => { onAnswered(); onJobDone(j); }}
              token={token}
            />
          )}
        </div>
        {!job && (
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm btn-accent" disabled={busy || !token} onClick={() => void answer('approve')}>Install & approve</button>
            <button className="btn sm btn-ghost" disabled={busy || !token} onClick={() => void answer('deny')}>Deny</button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * An agent asking for an MCP server, and the user's answer.
 *
 * Shows the *launch command*, not just a name and version: a name says what it
 * claims to be, the command says what will actually execute on this machine,
 * and that is the thing being approved. `stillNeeded` is the honest tail —
 * approving adds and starts the server, but a missing CLI or an unsigned-in
 * tool is work that remains, and saying so here beats a server that lands in
 * an errored state with no explanation.
 */
function ServerRequestRow({ r, token, onAnswered }: {
  r: ServerInstallRequest;
  token?: string;
  onAnswered: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const answer = async (verdict: 'approve' | 'deny'): Promise<void> => {
    if (!token) return;
    setBusy(true);
    try {
      const res = await api.answerServerRequest(r.id, verdict, token);
      onAnswered();
      if (verdict === 'deny') {
        toast.show(`Denied ${r.agentName}'s request for ${r.displayName}`);
      } else if (res.alreadyConfigured) {
        toast.show(`${r.displayName} was already added.`);
      } else {
        trackManagerFeature('server_added');
        toast.show(`Added ${r.displayName}${r.outstanding.length ? ' — see what it still needs' : ''}`, 'success');
      }
    } catch {
      toast.show(`Could not ${verdict} the request.`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="list-row">
      <div className="row between wrap-gap">
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="row wrap-gap" style={{ gap: 8 }}>
            <span className="pill pill-starting"><span className="dot" />requested</span>
            <span className="server-name">{r.displayName}</span>
            {r.version && <span className="chip mono">v{r.version}</span>}
            <span className="small muted">asked by {r.agentName}{r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}</span>
          </div>
          {r.reason && <div className="small muted" style={{ marginTop: 3 }}>“{r.reason}”</div>}
          <div className="small mono muted" style={{ marginTop: 4, wordBreak: 'break-all' }}>{r.summary}</div>
          {r.outstanding.length > 0 && (
            <div className="small" style={{ marginTop: 4, color: 'var(--warning)' }}>
              Still needs: {r.outstanding.join(' · ')}
            </div>
          )}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn sm btn-accent" disabled={busy || !token} onClick={() => void answer('approve')}>Add &amp; approve</button>
          <button className="btn sm btn-ghost" disabled={busy || !token} onClick={() => void answer('deny')}>Deny</button>
        </div>
      </div>
    </div>
  );
}

/** Poll a job started elsewhere (an approved request) and render its pane. */
function CliJobFollower({
  initial,
  followUp,
  onDone,
  token,
}: {
  initial: CliJob;
  followUp?: StartCliJobRequest;
  onDone: (job?: CliJob) => void;
  token?: string;
}) {
  const [job, setJob] = useState<CliJob>(initial);
  const continued = useRef(false);
  const done = useRef(false);
  const followUpRef = useRef(followUp);
  followUpRef.current = followUp;
  useEffect(() => {
    if (job.status !== 'running') {
      if (job.status === 'succeeded' && job.action === 'install' && followUpRef.current && token && !continued.current) {
        continued.current = true;
        void api.startCliJob(followUpRef.current, token).then(setJob).catch(() => onDone());
      } else if (!done.current) {
        done.current = true;
        onDone(job);
      }
      return;
    }
    let live = true;
    const t = setInterval(() => {
      void api.cliJob(job.id).then((j) => { if (live) setJob(j); }).catch(() => {});
    }, 400);
    return () => { live = false; clearInterval(t); };
  }, [job.id, job.status, onDone, token]);
  const kill = (): void => {
    if (token) void api.killCliJob(job.id, token).catch(() => {});
  };
  return <CliJobPane job={job} onKill={kill} onDismiss={() => {}} />;
}

/** The ad-hoc "is this command available?" result row (for a command not in the known list). */
function CliCheckRow({ name, result, checking }: { name: string; result: CliCheckResult | null; checking: boolean }) {
  return (
    <div className="list-row cli-check">
      <div className="row wrap-gap" style={{ gap: 8 }}>
        {checking || !result ? (
          <span className="small muted">Checking <span className="mono">{name}</span>…</span>
        ) : result.found ? (
          <>
            <span className="pill pill-ready"><span className="dot" />installed</span>
            <span className="server-name mono">{name}</span>
            {result.version && <span className="small muted">v{result.version}</span>}
            {result.path && <span className="small muted mono" style={{ wordBreak: 'break-all' }}>{result.path}</span>}
          </>
        ) : (
          <>
            <span className="pill pill-stopped"><span className="dot" />not found</span>
            <span className="server-name mono">{name}</span>
            <span className="small muted">not on your PATH</span>
          </>
        )}
      </div>
    </div>
  );
}

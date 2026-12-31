// The OAuth clients Nekko Labs registered, put into a daemon bundle at build
// time from the environment, never from source. Without them a provider that has
// no dynamic client registration (Google) falls back to the one-time setup dialog.
//
//   HYPERGATE_BUILD_GOOGLE_CLIENT_ID / HYPERGATE_BUILD_GOOGLE_CLIENT_SECRET   -> Gmail
//
// The daemon reads the result as `__HYPERGATE_BUILD_OAUTH__` (apps/daemon/src/index.ts).
// A client secret for a desktop app is not truly confidential; PKCE and the
// loopback callback are what protect the flow (see ManagedServerConfig.clientSecret).
export function buildOAuthDefine(env = process.env) {
  const clients = {};
  const id = env.HYPERGATE_BUILD_GOOGLE_CLIENT_ID?.trim();
  if (id) clients.gmail = { id, secret: env.HYPERGATE_BUILD_GOOGLE_CLIENT_SECRET?.trim() || undefined };
  return { __HYPERGATE_BUILD_OAUTH__: JSON.stringify(Object.keys(clients).length ? JSON.stringify(clients) : '') };
}

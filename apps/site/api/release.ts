/**
 * GET /api/release: the latest Hypergate release, trimmed to what the download
 * buttons read, and cached at Vercel's edge.
 *
 * Why this exists: the site used to ask api.github.com from each visitor's
 * browser. Unauthenticated, GitHub allows 60 calls an hour per IP and then
 * answers 403, so on a shared office or VPN address (or after a few reloads)
 * the button lost its version and the menu its links. Here one cached
 * response serves every visitor: the CDN keeps it for 10 minutes and serves
 * the stale copy for a day while it refreshes, so even a GitHub outage leaves
 * the button with the last known release. A `GITHUB_TOKEN` in the project's
 * environment raises GitHub's limit, but the cache alone keeps the call rate
 * far below the anonymous one.
 */

const LATEST = 'https://api.github.com/repos/nekko-labs/hypergate/releases/latest';

type Asset = { name: string; browser_download_url: string; size: number };
export type TrimmedRelease = {
  tag_name: string;
  name: string | null;
  html_url: string;
  published_at: string;
  draft: false;
  prerelease: boolean;
  body: null;
  assets: Asset[];
};

/** Keep only what the site reads. The release body can be tens of kilobytes. */
export function trimRelease(raw: unknown): TrimmedRelease | null {
  const release = raw as Record<string, unknown> | null;
  if (!release || typeof release.tag_name !== 'string' || !Array.isArray(release.assets)) return null;
  const assets = (release.assets as Record<string, unknown>[])
    .filter((asset) => typeof asset?.name === 'string' && typeof asset.browser_download_url === 'string')
    .map((asset) => ({
      name: asset.name as string,
      browser_download_url: asset.browser_download_url as string,
      size: typeof asset.size === 'number' ? asset.size : 0,
    }));
  return {
    tag_name: release.tag_name,
    name: typeof release.name === 'string' ? release.name : null,
    html_url: typeof release.html_url === 'string' ? release.html_url : 'https://github.com/nekko-labs/hypergate/releases/latest',
    published_at: typeof release.published_at === 'string' ? release.published_at : '',
    draft: false,
    prerelease: release.prerelease === true,
    body: null,
    assets,
  };
}

export async function GET(): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'hypergate.app',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  try {
    const upstream = await fetch(LATEST, { headers, signal: AbortSignal.timeout(8_000) });
    if (!upstream.ok) throw new Error(`GitHub answered ${upstream.status}`);
    const release = trimRelease(await upstream.json());
    if (!release) throw new Error('GitHub sent a release without a tag or assets');
    return Response.json(release, {
      headers: {
        // Browsers keep it 5 minutes; the CDN 10, then serves it stale for a
        // day while one request refreshes it in the background.
        'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=86400',
      },
    });
  } catch (error) {
    // Not cached, so the next request tries again; the page falls back to
    // asking GitHub directly and then to the stable /latest/download links.
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

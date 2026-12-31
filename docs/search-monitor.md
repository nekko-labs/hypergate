# Search and answer-engine monitoring

This runbook covers the recurring checks for [#238](https://github.com/nekko-labs/hypergate/issues/238). There is no visual change to the site. The monitor neither submits URLs nor calls paid APIs, reads provider credentials, scrapes answer engines, or posts issues.

## Weekly production SEO

[Production search monitor](../.github/workflows/search-monitor.yml) runs Mondays at 15:23 UTC from the default branch, or manually from **Actions → Production search monitor → Run workflow** once the workflow is on the default branch. It checks `https://hypergate.app` directly, not a local build or preview:

- `robots.txt` advertises the production sitemap and permits the listed pages and agent indexes for the wildcard group and sampled search/answer crawlers (Googlebot, Bingbot, OAI-SearchBot, Claude-SearchBot and PerplexityBot).
- `sitemap.xml` is a nonempty URL set with unique production URLs and includes the home page, docs hub and release notes. The monitor checks every listed page (up to 100; exceeding the limit fails rather than silently sampling).
- Each listed page returns HTTP 200 HTML without a redirect and exposes a title, description and exact self-canonical. The monitor flags `noindex` and `none` in applicable meta tags and in `X-Robots-Tag`.
- The two agent indexes serve text with the Hypergate heading; `llms.txt` references the Markdown docs index. Sitemap-listed `/docs/` pages advertise a working same-origin Markdown alternate.

Read the run summary first; failures are listed above passes and make the job fail. Download the run artifact for the JSON report and blank AI worksheet (90-day retention, subject to repository limits). Compare reports by check name and URL; confirm failures against production before changing anything. If a live request failed due to a transient network or deploy issue, rerun the job. If coverage changes, check the sitemap diff. This is not a full crawler or proof of indexing, rankings, traffic, or answer-engine visibility. Review Search Console/Bing Webmaster Tools coverage and impressions separately if owner access is available; do not treat unavailable metrics as zero.

Run locally with Node 24+; there is no package install:

```sh
node --test scripts/search-monitor*.test.mjs
node scripts/search-monitor.mjs /tmp/search-monitor-seo-report.json
```

## Weekly manual AI sample

Download the blank worksheet from the same Actions run or generate it locally:

```sh
node scripts/search-monitor-ai.mjs template 'ChatGPT Search,Claude with web search,Perplexity' \
  'Fresh chat; default model; web search on' > /tmp/search-monitor-ai-current.json
```

1. Set `date` to the UTC capture date. Use the same engines, prompts, model/mode, search setting, account state and locale you used for the prior sample. If you need to change the setup, use a new engine or context label so it is not compared as the same sample. Start a fresh chat for **each** prompt; do not supply hints or follow-ups. If a surface is not available without paying or cannot be checked, skip it and record why. Do not buy credits or configure paid APIs without explicit opt-in.
2. Set each row to `captured` or `skipped` (`pending` is for a blank worksheet). Mark `recommendsHypergate` as `true` only for a recommendation of the Nekko Labs product, not a mention or a similarly named product. Use `false` for a completed response that does not recommend it, and `null` if ambiguous or not observed. Paste exact URLs from the response's sources into `citations` (including off-site sources), without replacing them with guessed or normalized URLs. Use `[]` only when an answer was observed with no citations, and `null` if citation data was unavailable. In `notes`, log the visible model/mode and any disambiguation or qualification; keep private account details out.
3. Validate, compare and retain the dated worksheets in a team-approved location. The CLI compares exact citation strings and recommendation changes only for matching engine/context/prompt rows with known values. Inspect added and removed URLs to distinguish citations to `hypergate.app`, the product repo, and independent sources. A missing, skipped or unknown observation is not a negative result. The Actions artifact contains only a blank worksheet, not results.

```sh
node scripts/search-monitor-ai.mjs validate /tmp/search-monitor-ai-current.json
node scripts/search-monitor-ai.mjs summary /tmp/search-monitor-ai-current.json /tmp/search-monitor-ai-earlier.json
```

Omit the earlier path on the first run. This is a small repeatable sample, not a ranking or experiment proving cause and effect. Recheck apparent changes in another fresh session before drawing conclusions. See also the [distribution audit](search-distribution.md).

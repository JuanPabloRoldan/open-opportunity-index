# Open Opportunity Index

An open, community-maintained index of scholarships, fellowships, summer schools,
research internships and travel grants — organised around the question the big lists
answer badly: **am I eligible, and is it actually funded?**

International-student first, with an engineering / mechanical / aerospace / fluids emphasis.
This is a *verification-and-filtering layer*, not another link dump: every entry links to the
**official** provider page, and eligibility is surfaced up front (open worldwide vs. restricted
countries vs. region-locked vs. must-be-enrolled-in-host vs. citizenship-restricted).

The whole site is one self-contained `index.html`. No build step, no framework, no database.

---

## Live site

Once hosted (see below), the site lets a student filter ~50+ opportunities by type, degree
level, field, eligibility scope and funding, and click straight through to the source.

## Host it for free (GitHub Pages, ~2 minutes)

1. Create a public repo and add `index.html` (plus this folder's other files).
2. **Settings → Pages → Source: “Deploy from a branch” → `main` / `/ (root)` → Save.**
3. Your site goes live at `https://juanpabloroldan.github.io/open-opportunity-index/`.
4. In `index.html`, edit the `SITE` block near the top of the `<script>` so
   `repoUrl` and `submitUrl` point back at your repo, then commit.

Prefer **Cloudflare Pages**? Connect the repo, set *no* build command and output directory `/`.

## Add or edit an opportunity

Everything lives in **one array** near the top of the `<script>` in `index.html`, between the
`⬇ DATA` and `⬆ END DATA` banners. Copy an existing `{ … }` block, change the fields, commit.
The “Download data (JSON)” button on the site is generated from that same array, so it can
never drift out of sync.

### Schema

| Field | Values / notes |
|---|---|
| `name`, `provider`, `desc` | Original wording — don't paste marketing copy. `desc` ≤ 2 sentences. |
| `type` | `scholarship` · `fellowship` · `summer-school` · `internship` · `travel-grant` · `postdoc` · `phd` · `grant` · `database` |
| `dest` | Destination country / region (free text) |
| `levels[]` | `undergrad` · `masters` · `phd` · `postdoc` · `recent-grad` |
| `fields[]` | `any` · `engineering` · `mechanical` · `aerospace` · `fluids` · `physics` · `cs` · `bio` (life sciences) |
| `scope` | `worldwide` · `restricted` · `region` · `host-enrolled` · `us-only` |
| `scopeNote` | The eligibility catch in one sentence (nationality, residence, host-nomination…) |
| `funding` | `full` · `partial` · `stipend` · `varies` — never guess `full`; if travel or tuition isn't covered it's `partial`, and say so |
| `fundNote` | What's covered |
| `deadline` | Approximate window (`"Typically Jan"`), **not** a hard date — the card always shows a “confirm at source” reminder |
| `url` | The **official** provider page only — never an aggregator repost |
| `demo` | *(optional)* e.g. `"Women only"` — adds a demographic flag |
| `verified` | Date (`"YYYY-MM-DD"`) you last confirmed this against the official page. The monthly staleness check flags anything older than 6 months. |

**Rules of thumb**

- “International” that really means *a country list* → `restricted`, not `worldwide`.
- ESA-states / Commonwealth-style limits → `region`.
- Citizen-only (e.g. NASA) → `us-only`.
- No duplicates. Prefer fully-funded, genuinely international-eligible programmes.

## Automation

- **`.github/workflows/link-check.yml`** runs every week (and on every push) and checks that
  every official link still resolves. If any break, it opens/updates a GitHub issue listing them.
- **`.github/workflows/staleness-check.yml`** runs monthly and flags entries whose `verified`
  date is older than 6 months (configurable), opening an issue listing what to re-confirm. This
  is the "does a human still vouch for this?" check that a link-checker can't make — a URL can
  resolve perfectly while the programme quietly changed its rules. Logic lives in
  `scripts/check-staleness.mjs`, which parses the `DATA` array straight out of `index.html`.
- **`.github/workflows/discover.yml`** runs every Wednesday and looks for **new leads** (see
  [Discovery](#discovery-finding-new-leads) below). It posts them for review and never edits
  `index.html` itself.
- Still deliberately **not** scraping entries straight into the dataset: layouts change, terms of
  service vary, and scraped entries reintroduce the exact "unverified, eligibility-buried" problem
  this project exists to fix. Automation finds and ranks leads; a human verifies and adds them.

### Discovery: finding new leads

Many niche calls (a one-off turbulence summer school, a lab's travel grant) never reach the big
lists and only turn up by chance. The discovery job reads a handful of feeds every week, keeps
posts that look like opportunities in our fields, and posts the new ones as a comment on a single
open **🔎 Opportunity leads to review** issue.

How it works (code in `scripts/discover/`):

1. **Read sources** listed in `sources.json`: RSS/Atom feeds (aggregators, Google Alerts) and
   `html-links` sources, which watch an official listing page (say, a department's "summer
   schools" page) and report new links on it.
2. **Keep the relevant ones**: posts from the last 3 weeks that mention an opportunity type, ranked
   by how many of our fields they mention (fluids, aerospace, CFD…). Terms are in `rules.json`.
3. **Follow each repost to the provider's own page.** Aggregators are only leads, so the job opens
   the post, picks the official link out of it, and reads that page.
4. **Score legitimacy (0–100)** in `legitimacy.mjs`, with the reasons listed under each lead:
   - Raises it: the domain is already used by an entry in the index, an institutional domain
     (`.edu`, `.gov`, `.ac.uk`, `.europa.eu`…), or the trusted-organisation list.
   - Lowers it: fees to apply, asking you to send bank/card/Social Security details, wire transfer,
     gift-card or crypto payment, a Gmail/Yahoo-style contact address, WhatsApp/Telegram contact,
     "guaranteed admission", pressure language ("act now", "limited slots"), too-good weekly pay,
     URL shorteners, bare IP addresses, look-alike domains (`harvard-scholarship.com`), spammy TLDs,
     and no official page at all. "No application fee" doesn't count against it.
   - **Held back**: any hard red flag (paying to "secure your place", asking you to send bank or
     card details, untraceable payment, a domain posing as a famous institution, "you've been
     selected") hides the lead in a collapsed section, whatever the score, as does a score under 35.
     A plain fee mention is only a warning, since real universities charge application and
     registration fees; on a university or already-trusted site, payment mentions are warnings too.
5. **Skip duplicates and list posts**: "Top 20+ scholarships in…" roundups, same official URL or near-identical name as an index entry, the same call
   reposted by several feeds, and anything reported in an earlier run.
6. **Report**: strong leads first, each with its reasons, a link to the official page, and a draft
   `{ … }` entry with the fields it could guess and `TODO` for the rest.

The score only orders the review. A strong lead still has to be checked on the official page
before it goes into `DATA`.

**Add a Google Alert** (the closest thing to LinkedIn's "found it by accident"): at
[google.com/alerts](https://www.google.com/alerts), create an alert such as
`"summer school" turbulence OR "fluid dynamics" funded`, open *Show options*, set **Deliver to:
RSS feed**, then copy the feed URL into a new `sources.json` entry (`"kind": "search-alert"`;
there's a disabled example to copy). One alert per niche works best.

**Run it locally**: `node scripts/discover/discover.mjs` (needs internet). Tests run offline
against `scripts/discover/fixtures/`: `node --test scripts/discover/discover.test.mjs`. You can
also start a run from the **Actions** tab.

LinkedIn isn't a source: it blocks automated access and its terms forbid scraping.

### Sensible next steps (not built yet)

- More discovery sources: EURAXESS, society newsletters, official "summer schools" pages for the
  `html-links` watcher.
- Deadline calendar export / weekly digest.
- More entries: DAAD RISE, Argonne ATPESC, EuroHPC/EPCC HPC schools, JSPS Summer Program,
  ThinkSwiss, the other Amgen Scholars regions (US, Europe, Canada, Australia), KITP programs — all good candidates to add through the pipeline above.

## Licensing

- **Dataset & written descriptions:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- **Site code:** MIT (see `LICENSE`).
- Program names and official descriptions belong to their respective providers; we link to
  authoritative sources and write original summaries.

## Where to find more

The site has a **Where to spot new opportunities** section (the `#find-more` anchor, just above the footer) listing feeds
worth following, such as Scholarships Corner on LinkedIn, Amgen Scholars and Pathways to Science. Those are discovery
channels, not sources: anything found there is verified on the official page before it goes into `DATA`. To suggest
another feed, open an issue.

## Data accuracy

Deadlines and eligibility rules change every cycle. Treat everything here as a starting point and
**confirm on the official page before applying.** Spotted something out of date? Open an issue via
**Submit an opportunity** — corrections are as welcome as additions.

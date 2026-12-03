#!/usr/bin/env node
// Weekly discovery: reads the feeds in sources.json, keeps posts that look like
// opportunities, follows each one to the provider's own page, scores how legitimate it
// looks (legitimacy.mjs), drops anything already in index.html or already reported,
// and writes a review report. It never edits index.html: a human verifies each lead
// on the official page and adds it the usual way.
//
//   node scripts/discover/discover.mjs                 # live run
//   FIXTURES=scripts/discover/fixtures node scripts/discover/discover.mjs   # offline
//
// Outputs (in OUT_DIR, default .): discovery-report.md, discovery-candidates.json, and the updated seen-file
// (SEEN_FILE, default .discovery/seen.json) so the next run doesn't repeat itself.

import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadData } from "../lib/load-data.mjs";
import { fetchText, parseFeed, extractLinks, mainContent, htmlToText, pickOfficialLink } from "./feeds.mjs";
import { assessLegitimacy, hostOf, hostMatches } from "./legitimacy.mjs";
import { matchIndex, seenKeys } from "./dedupe.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const rules = JSON.parse(readFileSync(join(HERE, "rules.json"), "utf8"));
const { sources } = JSON.parse(readFileSync(process.env.SOURCES_FILE || join(HERE, "sources.json"), "utf8"));
const { trust, relevance, thresholds } = rules;
const SEEN_FILE = process.env.SEEN_FILE || ".discovery/seen.json";
const FIXTURES = process.env.FIXTURES || "";
const OUT_DIR = process.env.OUT_DIR || ".";
const NOW = process.env.DISCOVERY_NOW ? new Date(process.env.DISCOVERY_NOW) : new Date(); // fixed in tests
const TODAY = NOW.toISOString().slice(0, 10);

// ------------------------------------------------------------------- fetching ----

// Offline mode maps each URL to a file in FIXTURES named after the URL, so tests and local runs need no network.
const fixtureName = (url) => url.replace(/^https?:\/\//, "").replace(/[^a-z0-9]+/gi, "_").slice(0, 120);
async function get(url) {
  if (!FIXTURES) return fetchText(url);
  const p = join(FIXTURES, fixtureName(url));
  if (!existsSync(p)) throw new Error(`no fixture ${p}`);
  return { text: readFileSync(p, "utf8"), finalUrl: url };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ------------------------------------------------------------------ relevance ----

const termRe = (terms) => new RegExp(`\\b(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
const OPP_RE = termRe(relevance.opportunityTerms);
const FIELD_RE = termRe(relevance.fieldTerms);
const EXCL_RE = new RegExp(termRe(relevance.excludeTerms).source, "i");
const ROUNDUP_RE = new RegExp(relevance.roundupTitlePattern, "i");

function relevanceOf(text) {
  if (!OPP_RE.test(text) || EXCL_RE.test(text)) { OPP_RE.lastIndex = 0; return null; }
  OPP_RE.lastIndex = 0;
  const fields = [...new Set((text.match(FIELD_RE) || []).map((f) => f.toLowerCase()))];
  return { fields, score: fields.length };
}

// Lines on aggregator pages that are the site's own promo, not the opportunity.
const PROMO_LINE = /(whats\s?app|telegram|subscribe|newsletter|follow us|join our|share this|related posts|advertis)/i;

// -------------------------------------------------------------- draft fields ----

function guessEntry(lead) {
  const t = `${lead.title} ${lead.summary}`.toLowerCase();
  const type =
    /summer school|winter school|spring school|training school|lecture series/.test(t) ? "summer-school"
    : /postdoc/.test(t) ? "postdoc"
    : /internship|reu\b|research experience/.test(t) ? "internship"
    : /travel (grant|award)/.test(t) ? "travel-grant"
    : /fellowship/.test(t) ? "fellowship"
    : /phd position|doctoral|studentship/.test(t) ? "phd"
    : "scholarship";
  const levels = [];
  if (/undergrad|bachelor/.test(t)) levels.push("undergrad");
  if (/master/.test(t)) levels.push("masters");
  if (/phd|doctoral/.test(t)) levels.push("phd");
  if (/postdoc/.test(t)) levels.push("postdoc");
  const fields = [];
  if (/aerospace|aeronaut|astronaut|space/.test(t)) fields.push("aerospace");
  if (/fluid|cfd|turbulen/.test(t)) fields.push("fluids");
  if (/mechanical/.test(t)) fields.push("mechanical");
  if (/engineering/.test(t)) fields.push("engineering");
  if (/physics/.test(t)) fields.push("physics");
  if (/computer science|machine learning|\bai\b|data science|hpc/.test(t)) fields.push("cs");
  if (/biolog|life science|biomedical/.test(t)) fields.push("bio");
  return { type, levels: levels.length ? levels : ["TODO"], fields: fields.length ? fields : ["any"] };
}

const js = (s) => JSON.stringify(s ?? "");
function draftBlock(lead) {
  const g = guessEntry(lead);
  return [
    `{ name:${js(lead.title)}, provider:"TODO", type:${js(g.type)},`,
    `  dest:"TODO", levels:${JSON.stringify(g.levels)}, fields:${JSON.stringify(g.fields)}, scope:"TODO",`,
    `  scopeNote:"TODO: the eligibility catch, from the official page.",`,
    `  funding:"TODO", fundNote:"TODO", deadline:"TODO", verified:"${TODAY}",`,
    `  url:${js(lead.officialUrl || "TODO: official page")},`,
    `  desc:"TODO: your own words, max 2 sentences." },`,
  ].join("\n");
}

// --------------------------------------------------------------------- main ----

async function main() {
  const data = loadData();
  const knownDomains = [...new Set(data.map((o) => hostOf(o.url)).filter(Boolean))]
    .filter((h) => !trust.aggregatorDomains.some((d) => hostMatches(h, d)));

  let seen = {};
  try { seen = JSON.parse(readFileSync(SEEN_FILE, "utf8")); } catch { /* first run */ }
  const isSeen = (lead) => seenKeys(lead).some((k) => seen[k]);

  const cutoff = NOW.getTime() - thresholds.lookbackDays * 864e5;
  const enabled = sources.filter((s) => s.enabled !== false);
  const sourceStatus = [];
  let leads = [];

  // 1. Read every source.
  for (const src of enabled) {
    try {
      const { text, finalUrl } = await get(src.url);
      let items;
      if (src.type === "html-links") {
        // Watch an official listing page: every link whose text looks like an opportunity is a lead.
        items = extractLinks(mainContent(text), finalUrl)
          .filter((l) => relevanceOf(l.text))
          .map((l) => ({ title: l.text, link: l.url, summaryHtml: "", published: null, officialUrl: l.url }));
      } else {
        items = parseFeed(text);
      }
      sourceStatus.push({ name: src.name, ok: true, items: items.length });
      for (const it of items) leads.push({ ...it, source: src });
    } catch (e) {
      sourceStatus.push({ name: src.name, ok: false, error: e.message });
    }
  }

  // 2. Keep recent, relevant, not-yet-reported leads.
  const seenThisRun = new Set();
  leads = leads.filter((l) => {
    if (l.published && !isNaN(l.published) && l.published.getTime() < cutoff) return false;
    if (ROUNDUP_RE.test(l.title)) return false;
    l.summary = htmlToText(l.summaryHtml || "");
    l.relevance = relevanceOf(`${l.title} ${l.summary}`);
    if (!l.relevance) return false;
    if (isSeen(l)) return false;
    const k = seenKeys(l)[0];
    if (seenThisRun.has(k)) return false;
    seenThisRun.add(k);
    return true;
  });
  // Spend the page-fetch budget on the leads closest to the index's fields first.
  leads.sort((a, b) => b.relevance.score - a.relevance.score);

  // 3. Follow each lead to the provider's page and read it.
  let budget = thresholds.maxPagesToFollow;
  await pool(leads, 4, async (l) => {
    const isAggregator = trust.aggregatorDomains.some((d) => hostMatches(hostOf(l.link), d));
    let articleText = "";
    if (!l.officialUrl) {
      // Feed summaries sometimes already link to the provider.
      l.officialUrl = pickOfficialLink(extractLinks(l.summaryHtml || "", l.link), l.link, trust);
    }
    if (!l.officialUrl && isAggregator && l.source.followLinks !== false && budget > 0) {
      budget--;
      try {
        const { text, finalUrl } = await get(l.link);
        const body = mainContent(text);
        l.officialUrl = pickOfficialLink(extractLinks(body, finalUrl), finalUrl, trust);
        articleText = htmlToText(body).split("\n").filter((ln) => !PROMO_LINE.test(ln)).join("\n");
      } catch (e) { l.note = `couldn't open the post (${e.message})`; }
    }
    if (!l.officialUrl && !isAggregator) l.officialUrl = l.link; // the item *is* the page (alerts, official feeds)

    let officialText = "";
    if (l.officialUrl && budget > 0) {
      budget--;
      try {
        const { text, finalUrl } = await get(l.officialUrl);
        l.officialUrl = finalUrl; // record where shorteners/redirects really land
        officialText = htmlToText(mainContent(text)).slice(0, 20000);
      } catch (e) { l.note = `official page didn't load (${e.message})`; }
    }

    l.assessment = assessLegitimacy(
      { officialUrl: l.officialUrl, text: [l.title, l.summary, articleText, officialText].join("\n") },
      trust, knownDomains, thresholds,
    );
    l.index = matchIndex(l, data);
  });

  // 4. Drop what's already in the index; remember everything else so it isn't reported twice.
  const dupes = leads.filter((l) => l.index.duplicateOf);
  leads = leads.filter((l) => !l.index.duplicateOf);
  for (const l of [...leads, ...dupes]) for (const k of seenKeys(l)) seen[k] = TODAY;
  const pruneBefore = new Date(NOW.getTime() - 180 * 864e5).toISOString().slice(0, 10);
  for (const [k, d] of Object.entries(seen)) if (d < pruneBefore) delete seen[k];
  mkdirSync(dirname(SEEN_FILE), { recursive: true });
  writeFileSync(SEEN_FILE, JSON.stringify(seen, null, 1));

  // 5. Report.
  const by = (v) => leads.filter((l) => l.assessment.verdict === v)
    .sort((a, b) => b.assessment.score - a.assessment.score || b.relevance.score - a.relevance.score);
  const strong = by("strong"), review = by("review"), held = by("held-back");

  const report = renderReport({ strong, review, held, dupes, sourceStatus });
  writeFileSync(join(OUT_DIR, "discovery-report.md"), report);
  writeFileSync(join(OUT_DIR, "discovery-candidates.json"), JSON.stringify(leads.map((l) => ({
    title: l.title, source: l.source.name, post: l.link, officialUrl: l.officialUrl,
    published: l.published && !isNaN(l.published) ? l.published.toISOString() : null,
    fields: l.relevance.fields, ...l.assessment, index: l.index, note: l.note,
  })), null, 2));
  console.log(report);

  const reviewable = strong.length + review.length;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `reviewable=${reviewable}\nheld=${held.length}\n`);
  }
}

function renderLead(l, { withDraft }) {
  const a = l.assessment;
  const off = l.officialUrl ? `[official page](${l.officialUrl})` : "**no official page found**";
  const lines = [
    `- [ ] **${l.title.replace(/[[\]]/g, "")}** · score ${a.score} · ${off} · via ${l.source.name} ([post](${l.link}))`,
  ];
  const pos = a.signals.filter((s) => s.points > 0).map((s) => `✅ ${s.reason}`);
  const neg = a.signals.filter((s) => s.points <= 0).map((s) => `${s.critical ? "⛔" : "⚠️"} ${s.reason}${s.evidence ? ` (“${s.evidence}”)` : ""}`);
  const notes = [...pos, ...neg];
  if (l.relevance.fields.length) notes.push(`🎯 fields: ${l.relevance.fields.join(", ")}`);
  if (l.index.relatedTo) notes.push(`🔁 similar to: ${l.index.relatedTo.join("; ")}`);
  if (l.note) notes.push(`ℹ️ ${l.note}`);
  for (const n of notes) lines.push(`  - ${n}`);
  if (withDraft) {
    lines.push(`  <details><summary>Draft entry to fill in</summary>\n\n  \`\`\`js\n${draftBlock(l).replace(/^/gm, "  ")}\n  \`\`\`\n  </details>`);
  }
  return lines.join("\n");
}

function renderReport({ strong, review, held, dupes, sourceStatus }) {
  const ok = sourceStatus.filter((s) => s.ok);
  const failed = sourceStatus.filter((s) => !s.ok);
  const out = [
    `## 🔎 Discovery run ${TODAY}: ${strong.length + review.length} new lead(s) to review`,
    ``,
    `Read ${ok.length} source(s) (${ok.map((s) => `${s.name}: ${s.items}`).join(", ") || "none"}).` +
      (failed.length ? ` ⚠️ Failed: ${failed.map((s) => `${s.name} (${s.error})`).join(", ")}.` : ""),
    ``,
    `These are **leads, not entries**. Open the official page, confirm eligibility and funding, then add it to \`index.html\` the usual way and tick the box. The score only ranks what to check first.`,
    ``,
  ];
  out.push(`### Strong leads (${strong.length})`, ``, `Institutional domain, no red flags.`, ``);
  out.push(strong.length ? strong.map((l) => renderLead(l, { withDraft: true })).join("\n") : "_None this run._", ``);
  out.push(`### Needs a closer look (${review.length})`, ``, `No hard red flags, but the source is unknown or something is off.`, ``);
  out.push(review.length ? review.map((l) => renderLead(l, { withDraft: true })).join("\n") : "_None this run._", ``);
  if (held.length) {
    out.push(`<details><summary><b>Held back (${held.length})</b>: likely scams, pay-to-apply or unverifiable. Shown so you can spot false alarms.</summary>`, ``);
    out.push(held.map((l) => renderLead(l, { withDraft: false })).join("\n"), ``, `</details>`, ``);
  }
  if (dupes.length) {
    out.push(`<details><summary>Skipped ${dupes.length} already in the index</summary>`, ``);
    out.push(dupes.map((l) => `- ${l.title} → ${l.index.duplicateOf}`).join("\n"), ``, `</details>`, ``);
  }
  return out.join("\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});

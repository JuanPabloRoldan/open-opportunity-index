// Run with: node --test scripts/discover/discover.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { assessLegitimacy, impersonatedBrand, textSignals } from "./legitimacy.mjs";
import { parseFeed, pickOfficialLink, extractLinks, unwrapRedirect } from "./feeds.mjs";
import { matchIndex, similarity } from "./dedupe.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const { trust, thresholds } = JSON.parse(readFileSync(join(HERE, "rules.json"), "utf8"));
const assess = (officialUrl, text, known = []) => assessLegitimacy({ officialUrl, text }, trust, known, thresholds);
const ids = (r) => r.signals.map((s) => s.id);

// ------------------------------------------------------------ legitimacy ----

test("a university page with no red flags is a strong lead", () => {
  const r = assess("https://physics.example.edu/summer-school", "Summer school for PhD students. Travel covered.");
  assert.equal(r.verdict, "strong");
  assert.ok(ids(r).includes("trusted-tld"));
});

test("a provider already in the index is trusted", () => {
  const r = assess("https://www.esa.int/new-programme", "A new ESA traineeship.", ["esa.int"]);
  assert.ok(ids(r).includes("known-provider"));
  assert.equal(r.verdict, "strong");
});

test("an unknown .org with no red flags needs a closer look, not a block", () => {
  assert.equal(assess("https://fluids-foundation.org/internship", "Paid internship.").verdict, "review");
});

test("pay-to-apply on an unknown site is held back", () => {
  const r = assess("https://best-scholarships.org/apply", "Pay the $50 application fee to secure your place.");
  assert.equal(r.verdict, "held-back");
  assert.ok(ids(r).includes("fee"));
});

test("legitimate pages that mention fees, bank accounts or social security aren't held back", () => {
  for (const text of [
    "The scholarship covers the application fee and tuition.",
    "Application fee waiver available for eligible applicants.",
    "Non-EU applicants pay a university application fee of SEK 900.",
    "The stipend is paid monthly into your bank account and is subject to social security contributions.",
  ]) {
    assert.notEqual(assess("https://www.su.se/scholarships", text).verdict, "held-back", text);
  }
});

test("list posts ('Top 20+ Scholarships…') are recognised as roundups", () => {
  const re = new RegExp(JSON.parse(readFileSync(join(HERE, "rules.json"), "utf8")).relevance.roundupTitlePattern, "i");
  for (const t of ["Top 20+ Scholarships in Sweden", "New Scholarships at Oxford, NTU", "15 Short-Term Fellowships"]) assert.ok(re.test(t), t);
  for (const t of ["2027 Turbulence Summer School", "LSE PhD Studentships"]) assert.ok(!re.test(t), t);
});

test("'no application fee' is not a red flag", () => {
  assert.equal(textSignals("There is no application fee. Applications are free.", trust).length, 0);
  assert.equal(textSignals("We will never ask for a processing fee.", trust).length, 0);
});

test("a registration fee on a university site is a warning, not a block", () => {
  const r = assess("https://www.vki.ac.be/ls", "Registration fee applies, payable by wire transfer.", ["vki.ac.be"]);
  assert.notEqual(r.verdict, "held-back");
  assert.ok(r.signals.every((s) => !s.critical));
});

test("bank details, gift cards and crypto are held back", () => {
  for (const text of ["Send your bank account details to confirm.", "Pay with Google Play gift cards.", "Deposit in USDT."]) {
    assert.equal(assess("https://grant-office.org/x", text).verdict, "held-back", text);
  }
});

test("free webmail contact and WhatsApp lower the score", () => {
  const r = assess("https://scholarship-desk.org/x", "Email scholarships.office@gmail.com or message us on WhatsApp.");
  assert.ok(ids(r).includes("free-email"));
  assert.ok(ids(r).includes("chat-contact"));
  assert.equal(r.verdict, "held-back");
});

test("look-alike domains of famous institutions are flagged", () => {
  assert.equal(impersonatedBrand("harvard-global-scholarship.com", trust), "harvard");
  assert.equal(impersonatedBrand("daad-scholarships.net", trust), "daad");
  assert.equal(impersonatedBrand("harvard.edu", trust), null);
  assert.equal(impersonatedBrand("seas.harvard.edu", trust), null);
  assert.equal(impersonatedBrand("www2.daad.de", trust), null);
  // short names must be whole words: "summit" doesn't contain the brand "mit"
  assert.equal(impersonatedBrand("summit-foundation.org", trust), null);
  assert.equal(impersonatedBrand("mitacs.ca", trust), null);
  assert.equal(impersonatedBrand("mit-scholarship.com", trust), "mit");
});

test("shorteners, IP hosts, plain http and risky TLDs are penalised", () => {
  assert.ok(ids(assess("https://bit.ly/abc", "")).includes("shortener"));
  assert.equal(assess("http://192.168.4.20/apply", "").verdict, "held-back");
  assert.ok(ids(assess("http://example.org/", "")).includes("no-https"));
  assert.ok(ids(assess("https://free-grants.xyz/", "")).includes("risky-tld"));
});

test("no official link means it can't be strong", () => {
  const r = assess(null, "Great fellowship.");
  assert.ok(ids(r).includes("no-official-link"));
  assert.notEqual(r.verdict, "strong");
});

test("'you have been selected' is held back even on a trusted domain", () => {
  assert.equal(assess("https://x.example.edu/", "Congratulations, you have been selected!").verdict, "held-back");
});

// ------------------------------------------------------------------ feeds ----

test("parses RSS and Atom", () => {
  const rss = `<rss><channel><item><title><![CDATA[A &amp; B Fellowship]]></title>
    <link>https://agg.example.com/a</link><pubDate>Tue, 01 Dec 2026 10:00:00 +0000</pubDate>
    <description>Hi</description></item></channel></rss>`;
  const atom = `<feed><entry><title>Alert: school</title>
    <link href="https://www.google.com/url?rct=j&amp;url=https://uni.example.edu/school&amp;ct=ga"/>
    <published>2026-12-01T00:00:00Z</published><content type="html">x</content></entry></feed>`;
  const [r] = parseFeed(rss);
  assert.equal(r.title, "A & B Fellowship");
  assert.equal(r.link, "https://agg.example.com/a");
  assert.equal(r.published.toISOString().slice(0, 10), "2026-12-01");
  const [a] = parseFeed(atom);
  assert.equal(a.link, "https://uni.example.edu/school", "Google Alerts redirect is unwrapped");
});

test("unwrapRedirect leaves normal links alone", () => {
  assert.equal(unwrapRedirect("https://uni.example.edu/x?url=y"), "https://uni.example.edu/x?url=y");
});

test("picks the provider's page out of an aggregator post", () => {
  const html = `<a href="https://facebook.com/share">Share</a>
    <a href="/category/scholarships/">More</a>
    <a href="https://random-blog.com/post">a blog</a>
    <a href="https://www.uni.example.edu/fellowship">official website</a>
    <a href="https://opportunitydesk.org/other">other post</a>`;
  const links = extractLinks(html, "https://opportunitydesk.org/2026/12/01/x/");
  assert.equal(pickOfficialLink(links, "https://opportunitydesk.org/2026/12/01/x/", trust), "https://www.uni.example.edu/fellowship");
});

// ------------------------------------------------------------------ dedupe ----

const DATA = [
  { name: "Chevening Scholarships", provider: "UK Government (FCDO)", url: "https://www.chevening.org/" },
  { name: "DAAD RISE Germany", provider: "DAAD", url: "https://www.daad.de/rise/en/" },
  { name: "CERN Summer Student Programme", provider: "CERN", url: "https://careers.cern/summer" },
];

test("same official URL is a duplicate", () => {
  assert.equal(matchIndex({ title: "Chevening 2027", officialUrl: "https://chevening.org" }, DATA).duplicateOf, "Chevening Scholarships");
});

test("near-identical name is a duplicate", () => {
  assert.equal(matchIndex({ title: "DAAD RISE Germany 2027 Internships", officialUrl: null }, DATA).duplicateOf, "DAAD RISE Germany");
});

test("same provider domain is related, not a duplicate", () => {
  const m = matchIndex({ title: "CERN Openlab Summer Programme", officialUrl: "https://careers.cern/openlab" }, DATA);
  assert.equal(m.duplicateOf, undefined);
  assert.deepEqual(m.relatedTo, ["CERN Summer Student Programme"]);
});

test("one shared generic word isn't a match", () => {
  assert.equal(similarity("Alpine Summer School on Turbulence", "CERN Summer Student Programme"), 0);
});

// -------------------------------------------------------------- end to end ----

test("offline run over fixtures: ranks, holds back the scam, skips the duplicate, remembers what it saw", () => {
  const out = mkdtempSync(join(tmpdir(), "discover-"));
  const env = {
    ...process.env,
    FIXTURES: join(HERE, "fixtures"),
    SOURCES_FILE: join(HERE, "fixtures", "sources.json"),
    SEEN_FILE: join(out, "seen.json"),
    OUT_DIR: out,
    DISCOVERY_NOW: "2026-12-03T12:00:00Z",
  };
  const run = () => execFileSync(process.execPath, [join(HERE, "discover.mjs")], { cwd: ROOT, env, encoding: "utf8" });
  run();
  const leads = JSON.parse(readFileSync(join(out, "discovery-candidates.json"), "utf8"));
  const byTitle = Object.fromEntries(leads.map((l) => [l.title, l]));

  assert.equal(byTitle["Alpine Summer School on Turbulence and CFD 2027 (Fully Funded)"].officialUrl,
    "https://turbulence.ethz.ch/summer-school-2027", "followed the post to the provider page");
  assert.equal(byTitle["Alpine Summer School on Turbulence and CFD 2027 (Fully Funded)"].verdict, "strong");
  assert.equal(byTitle["Lecture Series on Hypersonic Flows 2027"].verdict, "strong", "watched official page");
  assert.equal(byTitle["Global Fluids Research Internship for Undergraduates"].verdict, "review");
  assert.equal(byTitle["Harvard Global Excellence Scholarship 2027 – Guaranteed Admission"].verdict, "held-back");
  assert.ok(!leads.some((l) => l.title.startsWith("Chevening")), "duplicate of an index entry is skipped");
  assert.ok(!leads.some((l) => l.title.startsWith("Top 10 cities")), "irrelevant post is filtered");
  assert.ok(!leads.some((l) => l.title.startsWith("Old Physics")), "post older than the lookback is filtered");

  const report = readFileSync(join(out, "discovery-report.md"), "utf8");
  assert.match(report, /Failed: Test Broken Feed/);

  // Second run: everything was seen, so nothing is reported again.
  run();
  assert.equal(JSON.parse(readFileSync(join(out, "discovery-candidates.json"), "utf8")).length, 0);
});

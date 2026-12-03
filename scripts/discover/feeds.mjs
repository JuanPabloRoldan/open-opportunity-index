// Fetching and parsing: RSS/Atom feeds, plain HTML pages, and picking the provider's
// own link out of an aggregator post. No dependencies: small regex parsers are enough
// for feed XML and for pulling <a href> out of a page.

import { hostOf, hostMatches, isTrustedSuffix } from "./legitimacy.mjs";

const UA = "open-opportunity-index-discovery/1.0 (+https://github.com/JuanPabloRoldan/open-opportunity-index)";

export async function fetchText(url, { timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/rss+xml, application/atom+xml, text/html, */*" },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { text: await res.text(), finalUrl: res.url || url };
  } finally {
    clearTimeout(t);
  }
}

// ------------------------------------------------------------------ helpers ----

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

const unCdata = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");

export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  ).replace(/[ \t\r\f\v]+/g, " ").replace(/\n\s*/g, "\n").trim();
}

function tag(block, names) {
  for (const n of names) {
    const m = block.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${n}>`, "i"));
    if (m) return unCdata(m[1]).trim();
  }
  return "";
}

/** Google Alerts and some feeds wrap links as google.com/url?...&url=<real>. Unwrap them. */
export function unwrapRedirect(url) {
  try {
    const u = new URL(url);
    if (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === "/url") {
      return u.searchParams.get("url") || u.searchParams.get("q") || url;
    }
  } catch { /* not a URL */ }
  return url;
}

// --------------------------------------------------------------------- feeds ----

/** Parses RSS 2.0 and Atom into [{title, link, summaryHtml, published}]. */
export function parseFeed(xml) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  return blocks.map((b) => {
    let link = tag(b, ["link"]);
    if (!link || link.startsWith("<")) {
      const alt = b.match(/<link\b[^>]*rel=["']alternate["'][^>]*>/i) || b.match(/<link\b[^>]*>/i);
      const href = alt && alt[0].match(/href=["']([^"']+)["']/i);
      link = href ? href[1] : "";
    }
    const summaryHtml = decodeEntities(tag(b, ["content:encoded", "content", "description", "summary"]));
    const published = tag(b, ["pubDate", "published", "updated", "dc:date"]);
    return {
      title: htmlToText(decodeEntities(tag(b, ["title"]))),
      link: unwrapRedirect(decodeEntities(link).trim()),
      summaryHtml,
      published: published ? new Date(published) : null,
    };
  }).filter((i) => i.title && i.link);
}

// --------------------------------------------------------------------- links ----

/** All <a href> in a chunk of HTML, resolved against base: [{url, text}]. */
export function extractLinks(html, base) {
  const out = [];
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let url;
    try { url = new URL(decodeEntities(m[1]), base).href; } catch { continue; }
    if (!/^https?:/i.test(url)) continue;
    out.push({ url: unwrapRedirect(url), text: htmlToText(m[2]).slice(0, 120) });
  }
  return out;
}

/** The main post body of a blog-style page, so sidebars and ads don't pollute the text. */
export function mainContent(html) {
  const pick = [
    /<div[^>]+class=["'][^"']*\b(?:entry-content|post-content|article-content|td-post-content|single-content)\b[^"']*["'][^>]*>([\s\S]*?)<\/article>/i,
    /<article\b[^>]*>([\s\S]*?)<\/article>/i,
    /<main\b[^>]*>([\s\S]*?)<\/main>/i,
    /<body\b[^>]*>([\s\S]*?)<\/body>/i,
  ];
  for (const re of pick) {
    const m = html.match(re);
    if (m) return m[1];
  }
  return html;
}

const ASSET = /\.(png|jpe?g|gif|webp|svg|css|js|ico|mp4|mp3|zip)(\?|$)/i;
const APPLY_TEXT = /\b(official|apply|application|website|programme page|program page|more info|more information|details|call for|visit|here)\b/i;

/**
 * Picks the link most likely to be the provider's own page from an aggregator post.
 * Skips the aggregator itself, social/share links and other reposts; prefers
 * institutional domains and "official website / apply here" anchors.
 */
export function pickOfficialLink(links, pageUrl, trust) {
  const pageHost = hostOf(pageUrl);
  const skip = [...trust.ignoreLinkDomains, ...trust.aggregatorDomains];
  const scored = [];
  const seenHosts = new Map();
  for (const { url, text } of links) {
    const host = hostOf(url);
    if (!host || hostMatches(host, pageHost) || skip.some((d) => hostMatches(host, d))) continue;
    if (ASSET.test(url) || /\/(wp-content|feed|tag|category|author)\//i.test(url)) continue;
    let s = 0;
    if (isTrustedSuffix(host, trust)) s += 3;
    if (trust.trustedDomains.some((d) => hostMatches(host, d))) s += 3;
    if (APPLY_TEXT.test(text)) s += 2;
    // The provider is usually linked more than once in a post.
    seenHosts.set(host, (seenHosts.get(host) || 0) + 1);
    scored.push({ url, host, s });
  }
  if (!scored.length) return null;
  for (const c of scored) c.s += Math.min(2, seenHosts.get(c.host) - 1);
  scored.sort((a, b) => b.s - a.s);
  return scored[0].url;
}

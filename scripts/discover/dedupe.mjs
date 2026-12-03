// Duplicate detection: against entries already in index.html, against leads we've
// already reported in earlier runs, and within a single run (the same call is often
// reposted by several aggregators the same week).

import { hostOf, hostMatches } from "./legitimacy.mjs";

export function normalizeUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/(index\.(html?|php|aspx?))?$/i, "").replace(/\/+$/, "");
    return (hostOf(url) + path).toLowerCase();
  } catch {
    return (url || "").toLowerCase();
  }
}

const STOP = new Set(["the", "and", "for", "of", "in", "at", "to", "a", "an", "on", "with", "by", "from",
  "program", "programme", "programs", "programmes", "scholarship", "scholarships", "fellowship",
  "fellowships", "international", "students", "student", "fully", "funded", "apply", "call", "now",
  "open", "applications", "2025", "2026", "2027", "2028", "study", "grant", "grants", "research",
  "internship", "internships", "summer", "winter", "school", "undergraduate", "undergraduates",
  "graduate", "graduates", "phd", "doctoral", "postdoctoral", "masters", "global", "excellence"]);

export function nameTokens(s) {
  return new Set(
    (s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOP.has(t)),
  );
}

export function similarity(a, b) {
  const A = nameTokens(a), B = nameTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  if (inter < 2 && Math.min(A.size, B.size) > 1) return 0; // one shared word isn't a match
  // Overlap relative to the shorter name: "DAAD RISE" vs "DAAD RISE Germany 2027 internships" is a match.
  return inter / Math.min(A.size, B.size);
}

/**
 * Compares a lead with the index. Returns
 *   { duplicateOf: name }        same official URL, or near-identical name → drop it
 *   { relatedTo: [names] }       same provider domain or similar name → keep, but say so
 *   {}                           nothing similar
 */
export function matchIndex(lead, data) {
  const leadUrl = lead.officialUrl ? normalizeUrl(lead.officialUrl) : null;
  const leadHost = lead.officialUrl ? hostOf(lead.officialUrl) : null;
  const related = new Set();
  for (const o of data) {
    if (leadUrl && normalizeUrl(o.url) === leadUrl) return { duplicateOf: o.name };
    const sim = Math.max(similarity(lead.title, o.name), similarity(lead.title, `${o.provider} ${o.name}`));
    if (sim >= 0.85 && nameTokens(o.name).size >= 2) return { duplicateOf: o.name };
    const oHost = hostOf(o.url);
    if (sim >= 0.5 || (leadHost && oHost && (hostMatches(leadHost, oHost) || hostMatches(oHost, leadHost)))) {
      related.add(o.name);
    }
  }
  return related.size ? { relatedTo: [...related].slice(0, 3) } : {};
}

/** Keys a lead is remembered by between runs. */
export function seenKeys(lead) {
  const keys = [normalizeUrl(lead.link)];
  if (lead.officialUrl) keys.push(normalizeUrl(lead.officialUrl));
  const t = [...nameTokens(lead.title)].sort().join(" ");
  if (t) keys.push("t:" + t);
  return keys;
}

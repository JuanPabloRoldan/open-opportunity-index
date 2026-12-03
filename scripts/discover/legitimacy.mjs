// Legitimacy scoring for discovered leads.
//
// Answers one question: "how much does this look like a real programme run by a real
// institution, rather than a scam, a lead-generation form or a paid 'placement' service?"
// It never decides on its own. It ranks leads so a human reviews the best first and
// sees the reasons, and it holds back the ones with a red flag no real programme has.
//
// Pure functions only (no network), so it is easy to test: see discover.test.mjs.

const BASE_SCORE = 50;

// ---------------------------------------------------------------- domains ----

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\d?\./, "");
  } catch {
    return "";
  }
}

/** true if host equals domain or is a subdomain of it. */
export function hostMatches(host, domain) {
  domain = domain.toLowerCase().replace(/^www\./, "");
  return host === domain || host.endsWith("." + domain);
}

const anyMatch = (host, domains) => domains.some((d) => hostMatches(host, d));

export function isTrustedSuffix(host, trust) {
  return trust.trustedSuffixes.some((s) => host.endsWith(s));
}

/**
 * Domain tokens a brand name hides in, e.g. "harvard-scholarship-fund.com".
 * Short brands (mit, nsf, nih, cern) must be a whole token, or "summit" would match "mit".
 */
function brandHidden(host, brand) {
  const labels = host.split(".").slice(0, -1); // drop the TLD
  const tokens = labels.flatMap((l) => l.split("-"));
  if (brand.length <= 4) return tokens.includes(brand);
  return tokens.some((t) => t.includes(brand));
}

export function impersonatedBrand(host, trust) {
  if (!host || isTrustedSuffix(host, trust)) return null; // .edu/.gov etc. are registrar-controlled
  for (const [brand, real] of Object.entries(trust.brands)) {
    if (brand.startsWith("_")) continue;
    if (brandHidden(host, brand) && !anyMatch(host, real)) return brand;
  }
  return null;
}

// ------------------------------------------------------------ text checks ----

// A phrase only counts if it isn't negated just before it ("no application fee" is fine).
const NEGATION = /\b(no|not|never|without|free of|waived?|waiver|exempt(?:ed|ion)? from|covers?|covering|including|includes|reimburse[sd]?|zero|nor|don'?t|doesn'?t|do not|does not|won'?t|will not|never ask(?:s)? for)\b[^.!?]{0,25}$/i;

function findUnnegated(text, re) {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  for (const m of text.matchAll(g)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (!NEGATION.test(before)) return m[0];
  }
  return null;
}

// Each rule: [id, regex, points, critical, human reason]. Critical = held back whatever the score.
// Rules are written against what scams *ask for*, because legitimate pages mention the same nouns
// ("stipend paid to your bank account", "social security contributions", "application fee waiver").
const TEXT_RULES = [
  // A fee mention alone is only a warning: real degree programmes charge application fees and
  // scholarship pages often say they cover or waive them. Scam pages nearly always add another flag.
  ["fee", /\b(application|processing|registration|enrol?ment|admin(?:istration|istrative)?|service|placement|consultancy|evaluation|verification|visa processing)\s+fees?\b(?!\s+(?:waiver|exemption|is waived|are waived|is covered|are covered))/i, -10, false,
    "mentions a fee to apply or be placed: check it's the university's, not the scholarship's"],
  ["pay-to-apply", /\b(pay|deposit|send)\s+(?:a\s+|the\s+)?(?:small\s+|refundable\s+|one[- ]time\s+)?(?:fee|amount|deposit|payment)\b|\bpay\s+(?:before|upfront|in advance)\b|\b(?:pay|deposit)\b[^.!?\n]{0,40}\bto (?:secure|claim|confirm|reserve|release|process|unlock) (?:your|the)\b/i, -40, true,
    "asks you to pay before you're accepted"],
  ["money-transfer", /\b(wire transfer|western union|moneygram|gift ?cards?|bitcoin|crypto(?:currency)?|usdt|cash ?app|zelle|venmo)\b/i, -50, true,
    "mentions untraceable payment methods (wire, gift cards, crypto)"],
  ["sensitive-info", /\b(?:send|provide|submit|share|enter|confirm|verify|give us|email)\b[^.!?\n]{0,40}\b(social security number|SSN|bank (?:account|login|details)|routing number|credit card|debit card|card number|CVV|PIN code|online banking)\b/i, -50, true,
    "asks you to send bank, card or Social Security details"],
  ["unsolicited-win", /\b(you(?:'ve| have) (?:been )?(?:selected|won|awarded|chosen)|congratulations[,!]? you|claim your (?:award|scholarship|prize|grant))\b/i, -40, true,
    "says you've already won something you didn't apply for"],
  ["guarantee", /\b(guaranteed (?:scholarship|admission|acceptance|visa|placement|selection|funding|approval)|100\s?% (?:guaranteed|success|acceptance|approval)|everyone (?:qualifies|wins|is accepted))\b/i, -25, false,
    "promises guaranteed selection, admission or visa"],
  ["chat-contact", /\b(whats\s?app|telegram|signal app|wechat)\b/i, -15, false,
    "asks you to make contact over WhatsApp or Telegram"],
  ["urgency", /\b(act now|apply (?:immediately|right now|today only)|limited (?:slots|spots|seats)|only \d+ (?:slots|spots|seats) (?:left|remaining)|within (?:24|48) hours|expires today|last chance|hurry)\b/i, -15, false,
    "uses pressure language (\"act now\", \"limited slots\")"],
  ["too-good-pay", /(?:[$€£]\s?\d{1,3}(?:[,.]\d{3})+|\b\d{4,}\s?(?:usd|eur|gbp))\s*(?:\/|per|a|each)\s*(?:week|day|hour)\b|\bearn (?:up to )?[$€£]\s?\d/i, -25, false,
    "advertises unusually high weekly/daily pay"],
  ["no-requirements", /\bno (?:essays?|requirements|qualifications|experience) (?:needed|required)\b|\b(?:no-essay|easy money)\b/i, -10, false,
    "claims no requirements at all (often a lead-generation form)"],
];

const EMAIL_RE = /\b[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})\b/gi;

export function textSignals(text, trust) {
  const signals = [];
  if (!text) return signals;
  for (const [id, re, points, critical, reason] of TEXT_RULES) {
    const hit = findUnnegated(text, re);
    if (hit) signals.push({ id, points, critical, reason, evidence: hit.trim().slice(0, 60) });
  }
  const free = new Set();
  for (const m of text.matchAll(EMAIL_RE)) {
    const dom = m[1].toLowerCase();
    if (trust.freeEmailDomains.includes(dom)) free.add(m[0]);
  }
  if (free.size) {
    signals.push({ id: "free-email", points: -25, critical: false,
      reason: "contact address is a free webmail account, not the institution's", evidence: [...free][0] });
  }
  return signals;
}

// --------------------------------------------------------------- url checks ----

export function urlSignals(url, trust, knownDomains = []) {
  const signals = [];
  if (!url) {
    signals.push({ id: "no-official-link", points: -15, critical: false,
      reason: "no link to the provider's own page found, only the repost" });
    return signals;
  }
  const host = hostOf(url);
  let parsed;
  try { parsed = new URL(url); } catch { parsed = null; }

  if (anyMatch(host, knownDomains)) {
    signals.push({ id: "known-provider", points: 30, critical: false,
      reason: `provider domain is already used by entries in the index (${host})` });
  } else if (isTrustedSuffix(host, trust)) {
    signals.push({ id: "trusted-tld", points: 25, critical: false,
      reason: `institutional domain (${host})` });
  } else if (anyMatch(host, trust.trustedDomains)) {
    signals.push({ id: "trusted-org", points: 25, critical: false,
      reason: `on the trusted-organisation list (${host})` });
  }

  if (anyMatch(host, trust.aggregatorDomains)) {
    signals.push({ id: "aggregator-link", points: -15, critical: false,
      reason: `link is a repost site (${host}), not the provider` });
  }
  if (anyMatch(host, trust.shortenerDomains)) {
    signals.push({ id: "shortener", points: -20, critical: false,
      reason: `link hides its destination behind a URL shortener (${host})` });
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    signals.push({ id: "ip-host", points: -40, critical: true, reason: "link points at a bare IP address" });
  }
  if (host.split(".").some((l) => l.startsWith("xn--"))) {
    signals.push({ id: "punycode", points: -30, critical: false,
      reason: "domain uses look-alike (punycode) characters" });
  }
  const tld = host.split(".").pop();
  if (trust.riskyTlds.includes(tld)) {
    signals.push({ id: "risky-tld", points: -20, critical: false,
      reason: `.${tld} domains are cheap and common in spam` });
  }
  const brand = impersonatedBrand(host, trust);
  if (brand) {
    signals.push({ id: "impersonation", points: -45, critical: true,
      reason: `domain uses the name "${brand}" but isn't that institution's site (${host})` });
  }
  if (parsed && parsed.protocol === "http:") {
    signals.push({ id: "no-https", points: -10, critical: false, reason: "page isn't served over HTTPS" });
  }
  if (/\b(docs\.google\.com\/forms|forms\.gle|typeform\.com|jotform\.com)\b/i.test(url)) {
    signals.push({ id: "form-only", points: -15, critical: false,
      reason: "link is a bare form, not a programme page" });
  }
  return signals;
}

// ------------------------------------------------------------------ verdict ----

/**
 * @param {{officialUrl?: string, text?: string}} lead  officialUrl = best guess at the provider's page;
 *        text = everything we read about it (title, feed summary, article/page text).
 * @param {object} trust          rules.json › trust
 * @param {string[]} knownDomains hosts already used by entries in index.html
 * @param {{strong:number, heldBack:number}} thresholds
 */
export function assessLegitimacy(lead, trust, knownDomains = [], thresholds = { strong: 65, heldBack: 35 }) {
  const urlSigs = urlSignals(lead.officialUrl, trust, knownDomains);
  const institutional = urlSigs.some((s) => s.points > 0);
  // On an institutional or already-trusted domain, text flags become warnings rather than
  // blocks: university summer schools often charge a registration fee paid by bank transfer,
  // and US programmes may need an SSN for stipend payroll. Worth a look, not a scam.
  const signals = [...urlSigs, ...textSignals(lead.text || "", trust).map((s) =>
    institutional && ((s.critical && s.id !== "unsolicited-win") || s.id === "fee")
      ? { ...s, points: -5, critical: false, reason: `${s.reason}; on an institutional site this is usually a cost or paperwork step, so check what it's for` }
      : s)];
  const score = Math.max(0, Math.min(100, BASE_SCORE + signals.reduce((s, x) => s + x.points, 0)));
  const critical = signals.filter((s) => s.critical);

  let verdict;
  if (critical.length || score < thresholds.heldBack) verdict = "held-back";
  else if (score >= thresholds.strong) verdict = "strong";
  else verdict = "review";

  return { score, verdict, signals };
}

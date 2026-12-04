const SB = process.env.VITE_SUPABASE_URL;
const KEY = process.env.VITE_SUPABASE_KEY;
const BUDGET = 50000;   // vercel.json me maxDuration 60 hona chahiye

// Informational words: ye article me nahi chahiye
const INFO = ["what is", "what are", "how to", "how do", "how does", "why", "guide", "tutorial", "tips", "tricks", "review", "reviews", "vs", "versus", "explained", "beginner", "beginners", "learn", "step by step", "faq", "faqs", "questions"];
const ALLOW = new Set(["h2", "h3", "h4", "p", "ul", "ol", "li", "strong", "em", "b", "i", "br"]);
const LICENSES = ["full_version", "freeware", "open_source", "shareware", "trial"];
const FIELD_KEYS = ["category_id", "developer", "subcategory", "license_type", "languages"];

const textOf = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const countWords = (h) => { const t = textOf(h); return t ? t.split(" ").length : 0; };
const hasInfo = (t) => INFO.some((w) => new RegExp(`\\b${w}\\b`, "i").test(t));

const tokenOf = (req) => (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
async function isAdmin(token) {
  if (!token) return false;
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
  return r.ok;
}
// Gemini key: pehle Vercel env, warna admin panel me paste ki hui key (database se)
async function getKey(token) {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
  try {
    const r = await fetch(`${SB}/rest/v1/auto_config?id=eq.1&select=data`, { headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
    const j = r.ok ? await r.json() : [];
    return String(j[0]?.data?.gemini_key || "").trim();
  } catch { return ""; }
}

// ---------- safai ----------
function plain(s) {   // symbols hata do, sirf harf, number, space aur . , : ; ( ) ' " - /
  return String(s)
    .replace(/&amp;/gi, " and ").replace(/&nbsp;/gi, " ").replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[—–]/g, ", ").replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s.,:;()'"\-\/]/gu, " ")
    .replace(/[ \t]{2,}/g, " ").replace(/ ([,.;:])/g, "$1").replace(/,\s*,/g, ",");
}
const plainHtml = (h) => (">" + h + "<").replace(/>([^<]+)</g, (m, t) => ">" + plain(t) + "<").slice(1, -1);
function cleanHtml(h) {
  h = h.replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<(\/?)h1\b/gi, "<$1h2");
  return h.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (m, t) => {
    t = t.toLowerCase();
    if (!ALLOW.has(t)) return "";
    return m.startsWith("</") ? `</${t}>` : t === "br" ? "<br>" : `<${t}>`;
  }).trim();
}
const dropInfo = (h) => h.replace(/<(h2|h3|h4|p|li)>([\s\S]*?)<\/\1>/gi, (m, t, inner) => (hasInfo(inner) ? "" : m)).replace(/<(ul|ol)>\s*<\/\1>/gi, "");

// ---------- prompt ----------
const FORMAT = `

Reply ONLY in exactly this format, with no extra words and no code fences:
###DESC###
(one meta description, 130 to 155 characters, related to the page title, transactional wording)
###TAGS###
(8 to 10 tags separated by commas, every tag related to the page title and transactional, for example "name free download", "name for windows 10")
###HTML###
(the article, using ONLY these tags: h2, h3, p, ul, li, strong. No h1, no links, no images, no tables)`;

function buildPrompt(b, hasBody, problems) {
  const { min, max } = b, aim = Math.round((min + max) / 2);
  const notes = [
    `Software name: ${b.name}`, b.version && `Version: ${b.version}`, b.developer && `Developer: ${b.developer}`,
    b.category && `Category: ${b.category}`, b.platform && `Platform: ${b.platform}`, b.license && `License type: ${b.license}`,
    b.title && `Page title (fixed, do not repeat it fully in headings): ${b.title}`, b.short_desc && `Short description: ${b.short_desc}`,
    b.sys_req && `System requirements: ${textOf(b.sys_req).slice(0, 1500)}`,
  ].filter(Boolean).join("\n");
  const mode = hasBody
    ? "TASK: Write an improved, more complete and better organized version of the EXISTING ARTICLE given below. Keep every true fact from it, remove filler and repetition, and add useful detail that you are certain about."
    : "TASK: Write a brand new article from scratch for this software, using only the source notes and facts you are certain about.";
  return `You are an SEO writer for a software download website. Write in English.

RULES (follow every one):
- Length: between ${min} and ${max} words. Aim for about ${aim} words.
- About 90 percent of the keywords you use must be TRANSACTIONAL, for example: download, free download, download for Windows 10 and 11, latest version, direct download link, offline installer, setup file, 64-bit download, install. The remaining 10 percent can be the software name and its features.
- Do NOT use informational words or headings such as: what is, how to, guide, tutorial, tips, review, vs, why, explained, learn, step by step, faq.
- Do NOT use symbols. No emojis and no characters like * # @ ~ ^ | _ = + { } [ ] < > and no long dashes. Use only letters, numbers, spaces and these marks: . , : ; ( ) ' " - /
- Never invent facts: no made up features, prices, file sizes, system requirements or statistics. If you are not sure, leave it out.
- Never mention cracks, keygens, patches, activators, serial keys or pirated versions.
- Natural sentences, no keyword stuffing, no repeated sentences.
- Structure with h2, h3, p, ul, li. Start with a short intro paragraph.

${mode}

SOURCE NOTES:
${notes}${hasBody ? `\n\nEXISTING ARTICLE:\n${textOf(b.content).slice(0, 8000)}` : ""}${b.extra ? `\n\nADDITIONAL REQUIREMENTS FROM THE EDITOR (follow them, but never break the rules above):\n${String(b.extra).slice(0, 1500)}` : ""}${FORMAT}${problems ? `\n\nYour previous attempt had this problem, fix it: ${problems}` : ""}`;
}

// ---------- Gemini ----------
// Model ka naam code me fix nahi (Google purane models band karta rehta hai). Maujooda list se chunte hain.
let MODEL_CACHE = { at: 0, list: [] };
const THINK_OK = {};   // model -> kaun si setting chali (agli dafa seedha wohi)
const VARIANTS = [
  { thinkingConfig: { thinkingBudget: 0 } },
  { thinkingConfig: { thinkingLevel: "minimal" } },
  { thinkingConfig: { thinkingLevel: "low" } },
];

async function allModels(gkey) {
  if (Date.now() - MODEL_CACHE.at < 3600000 && MODEL_CACHE.list.length) return MODEL_CACHE.list;
  const found = [];
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": gkey }, signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json() : {};
    for (const m of j.models || []) {
      const n = String(m.name || "").replace(/^models\//, "");
      if (!(m.supportedGenerationMethods || []).includes("generateContent")) continue;
      if (!/^gemini-[\d.]+-flash/.test(n)) continue;
      if (/(image|tts|live|audio|embedding|robotics|computer|thinking|exp|native|vision)/i.test(n)) continue;
      found.push(n);
    }
  } catch { /* list na mile to neeche ke alias */ }
  MODEL_CACHE = { at: Date.now(), list: found };
  return found;
}

function ordered(list, kind) {
  const ver = (n) => parseFloat(n.match(/^gemini-([\d.]+)/)?.[1] || 0);
  const lite = (n) => /lite/.test(n);
  const stable = list.filter((n) => !/preview/.test(n)).sort((a, b) => ver(b) - ver(a));
  const prev = list.filter((n) => /preview/.test(n)).sort((a, b) => ver(b) - ver(a));
  const main = stable.filter((n) => !lite(n)), lites = stable.filter(lite);
  const base = kind === "fields" ? [...lites.slice(0, 1), ...main.slice(0, 1)] : [...main.slice(0, 1), ...lites.slice(0, 1)];
  const alias = kind === "fields" ? ["gemini-flash-lite-latest", "gemini-flash-latest"] : ["gemini-flash-latest", "gemini-flash-lite-latest"];
  return [...new Set([process.env.GEMINI_MODEL, ...base, ...alias, ...prev.slice(0, 1)].filter(Boolean))];
}

function apiErr(status, m) {
  const e = new Error(m);
  e.status = status;
  e.retry = [400, 404, 429, 500, 503].includes(status) || /no longer available|not found|not supported|deprecated|overloaded|unavailable|invalid argument/i.test(m);
  if (status === 400 && /api key/i.test(m)) { e.message = "Gemini key ghalat hai. Dobara copy karke paste karen."; e.retry = false; }
  if (status === 429) e.message = "free limit poori (429)";
  return e;
}

async function callModel(model, prompt, gkey, gen, ms) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const { responseMimeType, ...plainGen } = gen;
  // pehle thinking ki alag alag settings, sab se aakhir me bilkul saada request (na thinking, na JSON mode)
  const attempts = [...VARIANTS.map((v) => ({ ...gen, ...v })), { ...plainGen }];
  let lastErr;
  for (let ai = THINK_OK[model] ?? 0; ai < attempts.length; ai++) {
    const r = await fetch(url, {
      method: "POST", signal: AbortSignal.timeout(ms),
      headers: { "x-goog-api-key": gkey, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: attempts[ai] }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      THINK_OK[model] = ai;
      const c = j.candidates?.[0];
      const text = (c?.content?.parts || []).map((p) => p.text || "").join("");
      if (!text) throw apiErr(500, c?.finishReason === "SAFETY" ? "safety ki wajah se jawab roka" : "khali jawab aaya");
      return text;
    }
    const m = j.error?.message || `Gemini ${r.status}`;
    lastErr = apiErr(r.status, m);
    const badArg = r.status === 400 && !/api key/i.test(m);
    if (badArg && ai < attempts.length - 1) continue;   // agli setting try karo
    throw lastErr;
  }
  throw lastErr || apiErr(500, "koi setting nahi chali");
}

async function gemini(prompt, gkey, { kind = "article", gen = {}, deadline }) {
  const cands = ordered(await allModels(gkey), kind);
  const tried = [];
  for (const model of cands.slice(0, 4)) {
    const left = deadline - Date.now();
    if (left < 8000) break;
    const ms = Math.min(left - 1000, kind === "fields" ? 18000 : 38000);
    try {
      return await callModel(model, prompt, gkey, { temperature: 0.7, maxOutputTokens: 10000, ...gen }, ms);
    } catch (e) {
      const timeout = e.name === "TimeoutError" || e.name === "AbortError";
      tried.push(`${model}: ${timeout ? `time khatam (${Math.round(ms / 1000)}s)` : e.message}`);
      if (e.status === 404) MODEL_CACHE = { at: 0, list: [] };   // list dobara banegi
      if (!timeout && !e.retry) throw e;                        // jaise ghalat key: aage try ka faida nahi
    }
  }
  throw new Error("Gemini se jawab nahi aaya. " + tried.join(" | "));
}

function parse(raw) {
  const g = (a, b) => { const i = raw.indexOf(a); if (i < 0) return ""; const s = i + a.length, j = b ? raw.indexOf(b, s) : -1; return raw.slice(s, j < 0 ? undefined : j).trim(); };
  let html = g("###HTML###").replace(/^```(?:html)?\s*/i, "").replace(/```\s*$/, "");
  html = dropInfo(plainHtml(cleanHtml(html)));
  const desc = plain(g("###DESC###", "###TAGS###")).replace(/\s+/g, " ").trim().slice(0, 160);
  const tags = g("###TAGS###", "###HTML###").split(",").map((t) => plain(t).replace(/\s+/g, " ").trim()).filter((t) => t && !hasInfo(t)).slice(0, 10);
  return { html, desc, tags, words: countWords(html) };
}

// ---------- Basic information ke missing fields ----------
async function fillFields(b, gkey, deadline) {
  const want = (Array.isArray(b.missing) ? b.missing : []).filter((k) => FIELD_KEYS.includes(k));
  if (!want.length) return { fields: {}, skipped: [] };
  const cats = (Array.isArray(b.categories) ? b.categories : []).slice(0, 40).map((c) => ({ id: String(c.id), name: String(c.name || "") }));
  const subs = (Array.isArray(b.subcategories) ? b.subcategories : []).slice(0, 60).map(String);
  const prompt = `You are filling missing catalog fields for a website.
Item name: ${b.name}
${b.version ? `Version: ${b.version}\n` : ""}${b.category ? `Category: ${b.category}\n` : ""}${b.short_desc ? `Short description: ${b.short_desc}\n` : ""}${textOf(b.content) ? `Article start: ${textOf(b.content).slice(0, 1200)}\n` : ""}
Return ONLY a JSON object with exactly these keys: ${want.join(", ")}.
Rules for each key:
- category_id: the best matching id from this list, or null if none fits: ${JSON.stringify(cats)}
- developer: the company or person who makes it. Only if you are confident it is correct, otherwise null.
- subcategory: a short type of 1 to 3 words. Prefer one of these existing ones if it fits: ${JSON.stringify(subs)}. Otherwise a new short one, or null if unsure.
- license_type: one of ${LICENSES.join(", ")}, or null if unsure.
- languages: like "Multilingual" or "English", or null if unsure.
Never guess. Use null whenever you are not sure.`;
  const text = await gemini(prompt, gkey, { kind: "fields", deadline, gen: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 1000 } });
  let j;
  try {
    const m = text.match(/\{[\s\S]*\}/);   // saada mode me JSON ke aas paas text aa sakta hai
    j = JSON.parse((m ? m[0] : text).trim());
  } catch { throw new Error("Gemini ka jawab samajh nahi aaya, dobara try karen"); }
  const clean = (s) => String(s).replace(/[<>{}\[\]*#@|\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  const fields = {}, skipped = [];
  for (const k of want) {
    let v = j?.[k];
    if (k === "category_id") v = cats.find((c) => c.id === String(v)) ? String(v) : null;
    else if (k === "license_type") v = LICENSES.includes(v) ? v : null;
    else v = typeof v === "string" && clean(v) ? clean(v) : null;
    if (v) fields[k] = v; else skipped.push(k);
  }
  return { fields, skipped };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST chahiye" });
  const deadline = Date.now() + BUDGET;
  try {
    const token = tokenOf(req);
    if (!(await isAdmin(token))) return res.status(401).json({ error: "Login zaroori hai" });
    const gkey = await getKey(token);
    if (!gkey) return res.status(400).json({ error: "Gemini key nahi lagi. Post form me 'Gemini AI Writer' ke andar key paste karke Save karen." });
    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    if (!b.name) return res.status(400).json({ error: "Name nahi mila" });

    if (b.mode === "fields") return res.json(await fillFields(b, gkey, deadline));

    b.min = Math.max(300, Math.min(+b.min || 700, 3000));
    b.max = Math.max(b.min + 100, Math.min(+b.max || 1100, 4000));
    const hasBody = textOf(b.content).length > 80;

    let problems = "", out;
    for (let i = 0; i < 2; i++) {
      if (i > 0 && deadline - Date.now() < 25000) break;
      out = parse(await gemini(buildPrompt(b, hasBody, problems), gkey, { kind: "article", deadline }));
      if (out.words >= b.min * 0.9 && out.words <= b.max * 1.1) break;
      problems = `The article had ${out.words} words. It must be between ${b.min} and ${b.max} words.`;
    }
    if (!out || out.words < b.min * 0.8 || out.words > b.max * 1.2) {
      return res.status(422).json({ error: `Article ${out?.words || 0} words ka aaya (chahiye ${b.min} se ${b.max}). Dobara try karen.` });
    }
    res.json({ html: out.html, desc: out.desc, tags: out.tags, words: out.words });
  } catch (e) {
    res.status(500).json({ error: e.name === "TimeoutError" ? "Time khatam ho gaya. Dobara try karen." : e.message });
  }
}
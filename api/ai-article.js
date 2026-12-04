const SB = process.env.VITE_SUPABASE_URL;
const KEY = process.env.VITE_SUPABASE_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const BUDGET = 55000;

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
async function gemini(prompt, signal, gkey, extra = {}) {
  const gen = { temperature: 0.7, maxOutputTokens: 8192, ...extra };
  const body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: gen };
  const send = (b) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST", signal, headers: { "x-goog-api-key": gkey, "content-type": "application/json" }, body: JSON.stringify(b),
  });
  let r = await send({ ...body, generationConfig: { ...gen, thinkingConfig: { thinkingBudget: 0 } } });
  let j = await r.json();
  if (!r.ok && /thinking/i.test(j.error?.message || "")) { r = await send(body); j = await r.json(); }
  if (!r.ok) {
    if (r.status === 429) throw new Error("Gemini ki free limit poori ho gayi. Thori der baad dobara try karen.");
    if (r.status === 400 && /api key/i.test(j.error?.message || "")) throw new Error("Gemini key ghalat hai. Dobara copy karke paste karen.");
    throw new Error(j.error?.message || `Gemini ${r.status}`);
  }
  const c = j.candidates?.[0];
  const text = (c?.content?.parts || []).map((p) => p.text || "").join("");
  if (!text) throw new Error(c?.finishReason === "SAFETY" ? "Gemini ne safety ki wajah se jawab roka" : "Gemini ne khali jawab diya");
  return text;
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
async function fillFields(b, gkey) {
  const want = (Array.isArray(b.missing) ? b.missing : []).filter((k) => FIELD_KEYS.includes(k));
  if (!want.length) return { fields: {}, skipped: [] };
  const cats = (Array.isArray(b.categories) ? b.categories : []).slice(0, 40).map((c) => ({ id: String(c.id), name: String(c.name || "") }));
  const subs = (Array.isArray(b.subcategories) ? b.subcategories : []).slice(0, 60).map(String);
  const prompt = `You are filling missing catalog fields for a software download website.
Software name: ${b.name}
${b.version ? `Version: ${b.version}\n` : ""}${b.category ? `Category: ${b.category}\n` : ""}${b.short_desc ? `Short description: ${b.short_desc}\n` : ""}${textOf(b.content) ? `Article start: ${textOf(b.content).slice(0, 1200)}\n` : ""}
Return ONLY a JSON object with exactly these keys: ${want.join(", ")}.
Rules for each key:
- category_id: the best matching id from this list, or null if none fits: ${JSON.stringify(cats)}
- developer: the company or person who makes this software. Only if you are confident it is correct, otherwise null.
- subcategory: a short type of 1 to 3 words, like "Download Managers", "Video Players" or "Racing Games". Prefer one of these existing ones if it fits: ${JSON.stringify(subs)}. Otherwise a new short one, or null if unsure.
- license_type: one of ${LICENSES.join(", ")}, or null if unsure.
- languages: like "Multilingual" or "English", or null if unsure.
Never guess. Use null whenever you are not sure.`;
  const text = await gemini(prompt, AbortSignal.timeout(BUDGET), gkey, { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 600 });
  let j;
  try { j = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); } catch { throw new Error("Gemini ka jawab samajh nahi aaya, dobara try karen"); }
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
  try {
    const token = tokenOf(req);
    if (!(await isAdmin(token))) return res.status(401).json({ error: "Login zaroori hai" });
    const gkey = await getKey(token);
    if (!gkey) return res.status(400).json({ error: "Gemini key nahi lagi. Post form me 'Gemini AI Writer' ke andar key paste karke Save karen." });
    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    if (!b.name) return res.status(400).json({ error: "Name nahi mila" });

    if (b.mode === "fields") return res.json(await fillFields(b, gkey));

    b.min = Math.max(300, Math.min(+b.min || 700, 3000));
    b.max = Math.max(b.min + 100, Math.min(+b.max || 1100, 4000));
    const hasBody = textOf(b.content).length > 80;

    const t0 = Date.now(), signal = AbortSignal.timeout(BUDGET);
    let problems = "", out;
    for (let i = 0; i < 2; i++) {
      if (i > 0 && Date.now() - t0 > BUDGET - 25000) break;
      out = parse(await gemini(buildPrompt(b, hasBody, problems), signal, gkey));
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
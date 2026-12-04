import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";
import { F } from "./adminkit.jsx";

const ls = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const textOf = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const wordsOf = (h) => { const t = textOf(h); return t ? t.split(" ").length : 0; };

// ---------- Gemini key (Supabase auto_config table me, sirf login wala admin parh sakta hai) ----------
async function readCfg() {
  const { data } = await supabase.from("auto_config").select("data").eq("id", 1).maybeSingle();
  return data?.data || {};
}
async function writeCfg(patch) {
  const cur = await readCfg();
  const next = { ...cur, ...patch };
  if (!next.gemini_key) delete next.gemini_key;
  const { error } = await supabase.from("auto_config").upsert({ id: 1, data: next });
  return error;
}
async function getKey() {
  const k = String((await readCfg()).gemini_key || "").trim();
  if (!k) throw new Error("Gemini key nahi lagi. 'Gemini API key' kholen, key paste karke Save karen.");
  return k;
}

// ---------- safai: symbols aur informational words ----------
const INFO = ["what is", "what are", "how to", "how do", "how does", "why", "guide", "tutorial", "tips", "tricks", "review", "reviews", "vs", "versus", "explained", "beginner", "beginners", "learn", "step by step", "faq", "faqs", "questions"];
const ALLOW = new Set(["h2", "h3", "h4", "p", "ul", "ol", "li", "strong", "em", "b", "i", "br"]);
const hasInfo = (t) => INFO.some((w) => new RegExp(`\\b${w}\\b`, "i").test(t));
function plain(s) {   // sirf harf, number, space aur . , : ; ( ) ' " - /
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

// ---------- Gemini (seedha browser se) ----------
const GL = "https://generativelanguage.googleapis.com/v1beta";
let MODELS = null;

async function listModels(key) {   // Google purane models band karta rehta hai, is liye naam fix nahi, list se chunte hain
  if (MODELS) return MODELS;
  const found = [];
  try {
    const r = await fetch(`${GL}/models?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(10000) });
    const j = r.ok ? await r.json() : {};
    for (const m of j.models || []) {
      const n = String(m.name || "").replace(/^models\//, "");
      if (!(m.supportedGenerationMethods || []).includes("generateContent")) continue;
      if (!/^gemini-[\d.]+-flash/.test(n)) continue;
      if (/(image|tts|live|audio|embedding|robotics|computer|thinking|exp|native|vision)/i.test(n)) continue;
      found.push(n);
    }
  } catch { /* list na mile to neeche ke alias */ }
  if (found.length) MODELS = found;
  return found;
}
function orderModels(list, kind) {
  const ver = (n) => parseFloat(n.match(/^gemini-([\d.]+)/)?.[1] || 0);
  const lite = (n) => /lite/.test(n);
  const stable = list.filter((n) => !/preview/.test(n)).sort((a, b) => ver(b) - ver(a));
  const prev = list.filter((n) => /preview/.test(n)).sort((a, b) => ver(b) - ver(a));
  const main = stable.filter((n) => !lite(n)), lites = stable.filter(lite);
  const base = kind === "fields" ? [...lites.slice(0, 1), ...main.slice(0, 1)] : [...main.slice(0, 1), ...lites.slice(0, 1)];
  const alias = kind === "fields" ? ["gemini-flash-lite-latest", "gemini-flash-latest"] : ["gemini-flash-latest", "gemini-flash-lite-latest"];
  return [...new Set([...base, ...alias, ...prev.slice(0, 1)])];
}

async function callModel(model, key, prompt, gen, ms) {
  const { responseMimeType, ...plainGen } = gen;
  // alag alag thinking settings, aakhir me bilkul saada request
  const tries = [
    { ...gen, thinkingConfig: { thinkingBudget: 0 } },
    { ...gen, thinkingConfig: { thinkingLevel: "minimal" } },
    { ...gen },
    { ...plainGen },
  ];
  let last;
  for (const cfg of tries) {
    const r = await fetch(`${GL}/models/${model}:generateContent`, {
      method: "POST", signal: AbortSignal.timeout(ms),
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: cfg }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      const c = j.candidates?.[0];
      const text = (c?.content?.parts || []).map((p) => p.text || "").join("");
      if (!text) throw new Error(c?.finishReason === "SAFETY" ? "safety ki wajah se jawab roka" : "khali jawab aaya");
      return text;
    }
    const m = j.error?.message || `HTTP ${r.status}`;
    last = new Error(r.status === 429 ? "free limit poori (429)" : m);
    if (r.status === 400 && /api key/i.test(m)) { last = new Error("Gemini key ghalat hai. Dobara copy karke paste karen."); last.fatal = true; throw last; }
    if (r.status === 400) continue;   // agli setting try karo
    throw last;
  }
  throw last;
}

async function gemini(key, prompt, { gen = {}, ms = 80000, kind = "article" } = {}) {
  const models = orderModels(await listModels(key), kind).slice(0, 3);
  const tried = [];
  for (const model of models) {
    try { return await callModel(model, key, prompt, { temperature: 0.7, maxOutputTokens: 10000, ...gen }, ms); }
    catch (e) {
      if (e.fatal) throw e;
      const timeout = e.name === "TimeoutError" || e.name === "AbortError";
      tried.push(`${model}: ${timeout ? "time khatam" : e.message}`);
    }
  }
  const net = tried.length && tried.every((t) => /failed to fetch|networkerror/i.test(t));
  throw new Error("Gemini se jawab nahi aaya. " + (net ? "Internet check karen ya browser ka adblock/VPN band karke dekhen. " : "") + tried.join(" | "));
}

// ---------- article ----------
const FORMAT = `

Reply ONLY in exactly this format, with no extra words and no code fences:
###DESC###
(one meta description, 130 to 155 characters, related to the page title)
###TAGS###
(8 to 10 tags separated by commas, every tag related to the page title)
###HTML###
(the article, using ONLY these tags: h2, h3, p, ul, li, strong. No h1, no links, no images, no tables)`;

function buildPrompt(b, hasBody, problems) {
  const { min, max } = b, aim = Math.round((min + max) / 2);
  const notes = [
    `Topic or name: ${b.name}`, b.version && `Version: ${b.version}`, b.developer && `Maker: ${b.developer}`,
    b.category && `Category: ${b.category}`, b.mode === "software" && b.platform && `Platform: ${b.platform}`,
    b.title && `Page title (fixed, do not repeat it fully in headings): ${b.title}`, b.short_desc && `Short description: ${b.short_desc}`,
    b.sys_req && `System requirements: ${textOf(b.sys_req).slice(0, 1500)}`,
  ].filter(Boolean).join("\n");
  const task = hasBody
    ? "TASK: Write an improved, more complete and better organized version of the EXISTING ARTICLE given below. Keep every true fact from it, remove filler and repetition, and add useful detail that you are certain about."
    : "TASK: Write a brand new article from scratch, using only the source notes and facts you are certain about.";
  const common = `- Length: between ${min} and ${max} words. Aim for about ${aim} words.
- Do NOT use informational words or headings such as: what is, how to, guide, tutorial, tips, review, vs, why, explained, learn, step by step, faq.
- Do NOT use symbols. No emojis and no characters like * # @ ~ ^ | _ = + { } [ ] < > and no long dashes. Use only letters, numbers, spaces and these marks: . , : ; ( ) ' " - /
- Never invent facts, statistics, studies, prices or claims. If you are not sure, leave it out.
- Natural sentences, no keyword stuffing, no repeated sentences.
- Structure with h2, h3, p, ul, li. Start with a short intro paragraph.`;
  const rules = b.mode === "software"
    ? `You are an SEO writer for a software download website. Write in English.

RULES (follow every one):
${common}
- About 90 percent of the keywords you use must be TRANSACTIONAL, for example: download, free download, download for Windows 10 and 11, latest version, direct download link, offline installer, setup file, 64-bit download, install. The remaining 10 percent can be the software name and its features.
- Never mention cracks, keygens, patches, activators, serial keys or pirated versions.`
    : `You are an experienced SEO content writer. Write in English about the topic given by the page title.

RULES (follow every one):
${common}
- Prefer commercial intent wording that fits the topic naturally, for example: best, buy, order, price, online, near me, service, options, book an appointment.
- For health topics stay general and careful: no cures, no guaranteed results, no dosage advice. Add one short sentence suggesting to consult a qualified doctor.`;
  return `${rules}

${task}

SOURCE NOTES:
${notes}${hasBody ? `\n\nEXISTING ARTICLE:\n${textOf(b.content).slice(0, 8000)}` : ""}${b.extra ? `\n\nADDITIONAL REQUIREMENTS FROM THE EDITOR (follow them, but never break the rules above):\n${String(b.extra).slice(0, 1500)}` : ""}${FORMAT}${problems ? `\n\nYour previous attempt had this problem, fix it: ${problems}` : ""}`;
}

function parseArticle(raw) {
  const g = (a, b) => { const i = raw.indexOf(a); if (i < 0) return ""; const s = i + a.length, j = b ? raw.indexOf(b, s) : -1; return raw.slice(s, j < 0 ? undefined : j).trim(); };
  let html = g("###HTML###").replace(/^```(?:html)?\s*/i, "").replace(/```\s*$/, "");
  html = dropInfo(plainHtml(cleanHtml(html)));
  const desc = plain(g("###DESC###", "###TAGS###")).replace(/\s+/g, " ").trim().slice(0, 160);
  const tags = g("###TAGS###", "###HTML###").split(",").map((t) => plain(t).replace(/\s+/g, " ").trim()).filter((t) => t && !hasInfo(t)).slice(0, 10);
  return { html, desc, tags, words: wordsOf(html) };
}

async function writeArticle(key, b) {
  const hasBody = textOf(b.content).length > 80;
  let problems = "", out;
  for (let i = 0; i < 2; i++) {
    out = parseArticle(await gemini(key, buildPrompt(b, hasBody, problems), { kind: "article", ms: 80000 }));
    if (out.words >= b.min * 0.9 && out.words <= b.max * 1.1) break;
    problems = `The article had ${out.words} words. It must be between ${b.min} and ${b.max} words.`;
  }
  if (!out || out.words < b.min * 0.8 || out.words > b.max * 1.2) throw new Error(`Article ${out?.words || 0} words ka aaya (chahiye ${b.min} se ${b.max}). Dobara try karen.`);
  return out;
}

// ---------- Basic information ke missing fields ----------
const LICENSES = ["full_version", "freeware", "open_source", "shareware", "trial"];
async function fillFields(key, b) {
  const want = b.missing;
  const cats = b.categories.map((c) => ({ id: String(c.id), name: String(c.name || "") }));
  const prompt = `You are filling missing catalog fields for a website.
Item name: ${b.name}
${b.version ? `Version: ${b.version}\n` : ""}${b.category ? `Category: ${b.category}\n` : ""}${b.short_desc ? `Short description: ${b.short_desc}\n` : ""}${textOf(b.content) ? `Article start: ${textOf(b.content).slice(0, 1200)}\n` : ""}
Return ONLY a JSON object with exactly these keys: ${want.join(", ")}.
Rules for each key:
- category_id: the best matching id from this list, or null if none fits: ${JSON.stringify(cats)}
- developer: the company or person who makes it. Only if you are confident it is correct, otherwise null.
- subcategory: a short type of 1 to 3 words. Prefer one of these existing ones if it fits: ${JSON.stringify(b.subcategories)}. Otherwise a new short one, or null if unsure.
- license_type: one of ${LICENSES.join(", ")}, or null if unsure.
- languages: like "Multilingual" or "English", or null if unsure.
Never guess. Use null whenever you are not sure.`;
  const text = await gemini(key, prompt, { kind: "fields", ms: 25000, gen: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 1000 } });
  let j;
  try { const m = text.match(/\{[\s\S]*\}/); j = JSON.parse((m ? m[0] : text).trim()); } catch { throw new Error("Gemini ka jawab samajh nahi aaya, dobara try karen"); }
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

// ---------------- Content & SEO: article likhne wala ----------------
export function AIWriter({ f, setF, vs, cats }) {
  const [extra, setExtra] = useState(ls("ai_extra", "")), [min, setMin] = useState(+ls("ai_min", 700)), [max, setMax] = useState(+ls("ai_max", 1100));
  const [mode, setMode] = useState(ls("ai_mode", "software"));
  const [meta, setMeta] = useState(true), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const [hasKey, setHasKey] = useState(null), [newKey, setNewKey] = useState(""), [keyMsg, setKeyMsg] = useState("");
  const [pct, setPct] = useState(0), [sec, setSec] = useState(0), [done, setDone] = useState(null), [undo, setUndo] = useState(null);
  const timer = useRef(null), t0 = useRef(0);
  const hasBody = textOf(f.content).length > 80;

  useEffect(() => { readCfg().then((c) => setHasKey(!!c.gemini_key)).catch(() => setHasKey(false)); }, []);
  useEffect(() => () => clearInterval(timer.current), []);

  const startProg = () => {
    t0.current = Date.now(); setPct(4); setSec(0);
    timer.current = setInterval(() => { setSec(Math.floor((Date.now() - t0.current) / 1000)); setPct((p) => Math.min(93, p + (93 - p) * 0.04)); }, 500);
  };
  const stopProg = () => clearInterval(timer.current);

  const saveKey = async () => {
    const k = newKey.trim();
    if (k.length < 20) return setKeyMsg("Key poori paste karen");
    const e = await writeCfg({ gemini_key: k });
    if (e) return setKeyMsg("Save nahi hui: " + e.message + " (Supabase me auto_config table ki SQL chalayi?)");
    setNewKey(""); setHasKey(true); setKeyMsg("✓ Key save ho gayi");
  };
  const removeKey = async () => {
    if (!confirm("Saved Gemini key hata den?")) return;
    const e = await writeCfg({ gemini_key: "" });
    if (e) return setKeyMsg(e.message);
    setHasKey(false); setKeyMsg("Key hata di gayi");
  };

  const run = async () => {
    if (!f.name.trim()) return setMsg("Pehle Name likhen");
    if (min < 300 || min > max) return setMsg("Kam az kam words 300 se zyada aur Zyada se kam hon");
    if (hasKey === false) return setMsg("Pehle neeche 'Gemini API key' kholen aur key paste karke Save karen");
    if (hasBody && !confirm("Purana content is naye (advance) content se badal jayega.\nDatabase me kuch tab tak nahi badlega jab tak Save changes na dabayen.\nJari rakhen?")) return;
    save("ai_extra", extra); save("ai_min", min); save("ai_max", max); save("ai_mode", mode);
    setDone(null); setUndo(null); setBusy(true); setMsg(""); startProg();
    try {
      const key = await getKey();
      const lv = vs.find((v) => v.is_latest) || vs[0];
      const j = await writeArticle(key, {
        mode, name: f.name, title: f.seo_title, short_desc: f.short_desc, content: f.content, sys_req: f.sys_req,
        developer: f.developer, platform: f.platform, version: lv?.version || "",
        category: cats.find((c) => String(c.id) === String(f.category_id))?.name || "",
        min, max, extra,
      });
      stopProg(); setPct(100);
      const prev = { content: f.content, short_desc: f.short_desc, tags: f.tags };
      setDone({
        kind: hasBody ? "replace" : "new", oldWords: wordsOf(f.content), newWords: j.words,
        meta, desc: meta && !!j.desc, hadDesc: !!f.short_desc.trim(), tags: meta ? (j.tags?.length || 0) : 0, hadTags: !!f.tags.trim(),
      });
      setUndo(prev);
      setF((p) => ({
        ...p, content: j.html,
        ...(meta ? { short_desc: j.desc || p.short_desc, tags: j.tags?.length ? j.tags.join(", ") : p.tags } : {}),
      }));
    } catch (e) { stopProg(); setPct(0); setMsg("Error: " + (e.message || e)); }
    setBusy(false);
  };
  const undoAll = () => { setF((p) => ({ ...p, ...undo })); setUndo(null); setDone(null); setMsg("Purana content wapas aa gaya"); };
  const stage = sec < 3 ? "Gemini ko request bheji ja rahi hai" : sec < 60 ? "Gemini article likh raha hai" : "Jawab aane me der lag rahi hai, thora aur intezar karen";

  return (
    <div style={{ border: "1px solid #bfe9d2", background: "#f0fbf5", borderRadius: 12, padding: 16, margin: "0 0 18px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <b>Gemini AI Writer</b>
        <span style={{ color: "#74767e", fontSize: 13 }}>{hasBody ? "Content mojood hai: uska advance version banega" : "Content khali hai: naya article banega"}</span>
        <button type="button" className="a-btn a-pri" style={{ marginLeft: "auto" }} disabled={busy} onClick={run}>{busy ? "Likh raha hai..." : "✨ Gemini se likhwayen"}</button>
      </div>

      {busy && (
        <div style={{ margin: "0 0 14px" }}>
          <div style={{ height: 8, background: "#d4ecdf", borderRadius: 6, overflow: "hidden" }}>
            <div style={{ height: "100%", width: pct + "%", background: "#1dbf73", transition: "width .4s" }} />
          </div>
          <div style={{ fontSize: 13, color: "#5c6770", marginTop: 6 }}>{stage} · {sec} second (bar andaza hai, aam taur par 15 se 60 second lagte hain)</div>
        </div>
      )}

      {done && (
        <div style={{ background: "#fff", border: "1px solid #bfe9d2", borderRadius: 10, padding: "10px 14px", margin: "0 0 14px", fontSize: 14, lineHeight: 1.7 }}>
          <b style={{ color: "#19a463" }}>✓ Tayyar. Form me aa gaya hai, abhi database me save nahi hua</b>
          <div>Overview: {done.kind === "new" ? `naya article bana (${done.newWords} words)` : `purana content replace hua (${done.oldWords} → ${done.newWords} words)`}</div>
          {done.meta
            ? (<>
              <div>Short description: {done.desc ? (done.hadDesc ? "purani replace hui, nayi lag gayi" : "nayi likhi gayi") : "nahi badli"}</div>
              <div>Tags: {done.tags ? `${done.tags} naye tags ${done.hadTags ? "(purane replace hue)" : "lag gaye"}` : "nahi badle"}</div>
            </>)
            : <div>Short description aur Tags: nahi badle (tick band tha)</div>}
          <div style={{ marginTop: 8, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="a-btn" onClick={undoAll}>Purana wapas lagayen</button>
            <span style={{ color: "#74767e", fontSize: 13 }}>Theek lage to neeche Save changes dabayen</span>
          </div>
        </div>
      )}

      <details open={hasKey === false} style={{ marginBottom: 14 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Gemini API key {hasKey ? "✓ lagi hui hai" : hasKey === false ? "(abhi nahi lagi)" : ""}</summary>
        <div style={{ marginTop: 10 }}>
          <F l="Key paste karen" h="aistudio.google.com/apikey se free key banayen. Save ke baad ye dobara screen par nahi dikhti.">
            <input type="password" autoComplete="off" value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder={hasKey ? "Nayi key paste karen (purani badal jayegi)" : "AIza..."} />
          </F>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="a-btn a-pri" onClick={saveKey}>Key save karen</button>
            {hasKey && <button type="button" className="a-btn" style={{ color: "#e5484d" }} onClick={removeKey}>Key hata den</button>}
            <span className="a-msg">{keyMsg}</span>
          </div>
        </div>
      </details>

      <F l="Article ki qism" h="Software ke liye download keywords wala article banta hai. Health ya koi aur topic ho to General chunen.">
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="software">Software download post</option>
          <option value="general">General topic (health wagera)</option>
        </select>
      </F>
      <F l="Apni extra requirements (optional)" h="Jaise: tone, kisi cheez par zor, kuch na likhna. Ye har dafa yaad rehti hain. Title kabhi nahi badalta.">
        <textarea rows="3" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="e.g. Mention offline installer and 64-bit support in the intro" />
      </F>
      <div className="a-g">
        <F l="Kam az kam words"><input type="number" value={min} onChange={(e) => setMin(+e.target.value)} /></F>
        <F l="Zyada se zyada words"><input type="number" value={max} onChange={(e) => setMax(+e.target.value)} /></F>
      </div>
      <label className="a-pill" style={{ marginTop: 10 }}><input type="checkbox" checked={meta} onChange={(e) => setMeta(e.target.checked)} /> Tags aur Short description bhi likhen (purane badal jayenge)</label>
      {msg && <p className="a-msg" style={{ marginTop: 10 }}>{msg}</p>}
    </div>
  );
}

// ---------------- Basic information: sirf khali fields bharne wala ----------------
const LABEL = { category_id: "Category", developer: "Created by", subcategory: "Sub-category", license_type: "License type", languages: "Languages" };

export function AIFillBasic({ f, setF, cats, vs }) {
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState("");

  const run = async () => {
    if (!f.name.trim()) return setMsg("Pehle Name likhen");
    const empty = (k) => !String(f[k] ?? "").trim();
    const missing = ["category_id", "developer", "subcategory", "license_type", "languages"].filter(empty);
    if (!missing.length) return setMsg("Kuch missing nahi: Category, Created by, Sub-category, License aur Languages sab bhare hain");
    setBusy(true); setMsg("Gemini missing fields dhoond raha hai...");
    try {
      const key = await getKey();
      let subs = [];
      if (f.category_id) {
        const { data } = await supabase.from("software").select("subcategory").eq("category_id", f.category_id).not("subcategory", "is", null).limit(1000);
        subs = [...new Set((data || []).map((x) => x.subcategory).filter(Boolean))].sort().slice(0, 60);
      }
      const lv = vs.find((v) => v.is_latest) || vs[0];
      const j = await fillFields(key, {
        missing, name: f.name, short_desc: f.short_desc, content: f.content, version: lv?.version || "",
        category: cats.find((c) => String(c.id) === String(f.category_id))?.name || "",
        categories: cats.slice(0, 40), subcategories: subs,
      });
      const filled = Object.keys(j.fields || {});
      setF((p) => { const n = { ...p }; for (const k of filled) if (!String(n[k] ?? "").trim()) n[k] = j.fields[k]; return n; });
      const show = (k) => (k === "category_id" ? cats.find((c) => String(c.id) === String(j.fields[k]))?.name : j.fields[k]);
      const a = filled.map((k) => `${LABEL[k]}: ${show(k)}`).join(" | ");
      const b = (j.skipped || []).map((k) => LABEL[k]).join(", ");
      setMsg(filled.length
        ? `✓ Bhara gaya: ${a}.${b ? ` Pakka pata nahi tha, khali chhora: ${b}.` : ""} Ek nazar dekh len, phir Save karen.`
        : `Gemini ko pakka pata nahi tha, kuch nahi bhara (${b}). Khud likh den.`);
    } catch (e) { setMsg("Error: " + (e.message || e)); }
    setBusy(false);
  };

  return (
    <div style={{ textAlign: "right", maxWidth: 420 }}>
      <button type="button" className="a-btn a-pri" disabled={busy} onClick={run}>{busy ? "Soch raha hai..." : "✨ Missing fields bharen"}</button>
      {msg && <div style={{ fontSize: 13, color: "#5c6770", marginTop: 8, textAlign: "left", lineHeight: 1.5 }}>{msg}</div>}
    </div>
  );
}
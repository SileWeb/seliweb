import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";
import { F } from "./adminkit.jsx";

const ls = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const textOf = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const wordsOf = (h) => { const t = textOf(h); return t ? t.split(" ").length : 0; };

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

// Server ka jawab JSON na ho to asli wajah dikhata hai (status + jawab ka hissa)
async function callApi(body) {
  const { data: { session } } = await supabase.auth.getSession();
  let r;
  try {
    r = await fetch("/api/ai-article", {
      method: "POST",
      signal: AbortSignal.timeout(65000),
      headers: { "content-type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(e.name === "TimeoutError"
      ? "65 second tak koi jawab nahi aaya. Server ne beech me kaat diya hoga (vercel.json me maxDuration 60 lagayen)."
      : "Server tak request nahi pahunchi: " + (e.message || e));
  }
  const raw = await r.text();
  let j = null;
  try { j = JSON.parse(raw); } catch { /* JSON nahi tha */ }
  if (j && r.ok && !j.error) return j;
  if (j?.error) throw new Error(j.error);

  const isHtml = /<!doctype html|<html/i.test(raw);
  const snip = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  let hint = "";
  if (r.status === 504 || /FUNCTION_INVOCATION_TIMEOUT|timed out|timeout/i.test(raw)) hint = "Vercel ne function waqt se pehle kaat diya. vercel.json me maxDuration 60 lagayen aur dobara deploy karen.";
  else if (/FUNCTION_INVOCATION_FAILED/i.test(raw) || r.status === 500) hint = "Server function crash hua. Vercel dashboard, Logs me error dekhen.";
  else if (r.status === 404 || isHtml) hint = "/api/ai-article mila hi nahi. Ya to aap localhost par hain (wahan /api nahi chalta), ya naya deploy nahi hua. Apni asli website (domain) par admin kholen.";
  throw new Error(`Server ne JSON nahi diya (HTTP ${r.status}). ${hint}${snip ? ` [${snip}]` : ""}`);
}

// ---------------- Content & SEO: article likhne wala ----------------
export function AIWriter({ f, setF, vs, cats }) {
  const [extra, setExtra] = useState(ls("ai_extra", "")), [min, setMin] = useState(+ls("ai_min", 700)), [max, setMax] = useState(+ls("ai_max", 1100));
  const [meta, setMeta] = useState(true), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const [hasKey, setHasKey] = useState(null), [newKey, setNewKey] = useState(""), [keyMsg, setKeyMsg] = useState("");
  const [pct, setPct] = useState(0), [sec, setSec] = useState(0), [done, setDone] = useState(null), [undo, setUndo] = useState(null);
  const timer = useRef(null), t0 = useRef(0);
  const hasBody = textOf(f.content).length > 80;

  useEffect(() => { readCfg().then((c) => setHasKey(!!c.gemini_key)).catch(() => setHasKey(false)); }, []);
  useEffect(() => () => clearInterval(timer.current), []);

  const startProg = () => {
    t0.current = Date.now(); setPct(4); setSec(0);
    timer.current = setInterval(() => { setSec(Math.floor((Date.now() - t0.current) / 1000)); setPct((p) => Math.min(93, p + (93 - p) * 0.05)); }, 500);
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
    save("ai_extra", extra); save("ai_min", min); save("ai_max", max);
    setDone(null); setUndo(null); setBusy(true); setMsg(""); startProg();
    try {
      const lv = vs.find((v) => v.is_latest) || vs[0];
      const j = await callApi({
        name: f.name, title: f.seo_title, short_desc: f.short_desc, content: f.content, sys_req: f.sys_req,
        developer: f.developer, license: f.license_type, platform: f.platform, version: lv?.version || "",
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
  const stage = sec < 2 ? "Request bheji ja rahi hai" : sec < 45 ? "Gemini article likh raha hai" : "Jawab aane me der lag rahi hai, thora aur intezar karen";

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
          <div style={{ fontSize: 13, color: "#5c6770", marginTop: 6 }}>{stage} · {sec} second (bar andaza hai, aam taur par 15 se 50 second lagte hain)</div>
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
      let subs = [];
      if (f.category_id) {
        const { data } = await supabase.from("software").select("subcategory").eq("category_id", f.category_id).not("subcategory", "is", null).limit(1000);
        subs = [...new Set((data || []).map((x) => x.subcategory).filter(Boolean))].sort();
      }
      const lv = vs.find((v) => v.is_latest) || vs[0];
      const j = await callApi({
        mode: "fields", missing, name: f.name, short_desc: f.short_desc, content: f.content, version: lv?.version || "",
        category: cats.find((c) => String(c.id) === String(f.category_id))?.name || "",
        categories: cats, subcategories: subs,
      });
      const filled = Object.keys(j.fields || {});
      // jis field me is dauran khud kuch likh diya ho use nahi chhedte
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
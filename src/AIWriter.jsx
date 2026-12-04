import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { F } from "./adminkit.jsx";

const ls = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const textOf = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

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

export function AIWriter({ f, setF, vs, cats }) {
  const [extra, setExtra] = useState(ls("ai_extra", "")), [min, setMin] = useState(+ls("ai_min", 700)), [max, setMax] = useState(+ls("ai_max", 1100));
  const [meta, setMeta] = useState(true), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const [hasKey, setHasKey] = useState(null), [newKey, setNewKey] = useState(""), [keyMsg, setKeyMsg] = useState("");
  const hasBody = textOf(f.content).length > 80;

  useEffect(() => { readCfg().then((c) => setHasKey(!!c.gemini_key)).catch(() => setHasKey(false)); }, []);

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
    setBusy(true); setMsg("Gemini likh raha hai... (15 se 50 second lag sakte hain)");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const lv = vs.find((v) => v.is_latest) || vs[0];
      const r = await fetch("/api/ai-article", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          name: f.name, title: f.seo_title, short_desc: f.short_desc, content: f.content, sys_req: f.sys_req,
          developer: f.developer, license: f.license_type, platform: f.platform, version: lv?.version || "",
          category: cats.find((c) => String(c.id) === String(f.category_id))?.name || "",
          min, max, extra,
        }),
      });
      const j = await r.json().catch(() => ({ error: "Jawab samajh nahi aaya (local vite me /api nahi chalta, deploy par try karen)" }));
      if (!r.ok || j.error) throw new Error(j.error || r.status);
      setF((p) => ({
        ...p, content: j.html,
        ...(meta ? { short_desc: j.desc || p.short_desc, tags: j.tags?.length ? j.tags.join(", ") : p.tags } : {}),
      }));
      setMsg(`✓ ${j.words} words ka article tayyar. Dekh kar neeche Save changes dabayen`);
    } catch (e) { setMsg("Error: " + (e.message || e)); }
    setBusy(false);
  };

  return (
    <div style={{ border: "1px solid #bfe9d2", background: "#f0fbf5", borderRadius: 12, padding: 16, margin: "0 0 18px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <b>Gemini AI Writer</b>
        <span style={{ color: "#74767e", fontSize: 13 }}>{hasBody ? "Content mojood hai: uska advance version banega" : "Content khali hai: naya article banega"}</span>
        <button type="button" className="a-btn a-pri" style={{ marginLeft: "auto" }} disabled={busy} onClick={run}>{busy ? "Likh raha hai..." : "✨ Gemini se likhwayen"}</button>
      </div>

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
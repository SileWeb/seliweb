import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "./supabase";

const PAGE = 100;
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const STATS = [["all", "Total", "#222325"], ["published", "Published", "#19a463"], ["draft", "Draft", "#b76e00"], ["scheduled", "Scheduled", "#3b6fd4"]];
const ZERO = () => ({ all: 0, published: 0, draft: 0, scheduled: 0 });

export function PostsList({ onNew, onEdit }) {
  const [flt, setFlt] = useState("all"), [cat, setCat] = useState(""), [q, setQ] = useState(""), [qq, setQq] = useState("");
  const [rows, setRows] = useState([]), [total, setTotal] = useState(0), [lim, setLim] = useState(PAGE);
  const [cats, setCats] = useState([]), [mat, setMat] = useState({});
  const [sel, setSel] = useState(new Set()), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");

  useEffect(() => { const t = setTimeout(() => setQq(q), 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    supabase.from("categories").select("id,name").order("sort_order").then(({ data }) => setCats(data || []));
  }, []);

  // category aur status ki asli ginti (ek hi scan se)
  const loadCounts = async () => {
    const m = {};
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("software").select("category_id,status").order("id").range(from, from + 999);
      (data || []).forEach((r) => {
        const e = (m[r.category_id] = m[r.category_id] || ZERO());
        e.all++; e[r.status] = (e[r.status] || 0) + 1;
      });
      if (!data || data.length < 1000) break;
    }
    setMat(m);
  };
  const pickCounts = (c) => {
    const t = ZERO();
    for (const [cid, m] of Object.entries(mat)) {
      if (c && String(cid) !== String(c)) continue;
      for (const k of Object.keys(t)) t[k] += m[k] || 0;
    }
    return t;
  };
  const counts = pickCounts(cat), grand = pickCounts("").all;
  const cmap = Object.fromEntries(cats.map((c) => [c.id, c.name]));

  const filtered = (x) => {
    if (cat) x = x.eq("category_id", cat);
    if (flt !== "all") x = x.eq("status", flt);
    if (qq.trim()) x = x.ilike("name", `%${qq.trim()}%`);
    return x;
  };
  const loadRows = async () => {
    const { data, count } = await filtered(
      supabase.from("software").select("id,name,slug,status,category_id,download_count,publish_at", { count: "exact" }).order("created_at", { ascending: false }).range(0, lim - 1)
    );
    setRows(data || []); setTotal(count || 0);
  };
  useEffect(() => { loadRows(); }, [flt, cat, qq, lim]);
  useEffect(() => { loadCounts(); }, []);
  const reload = () => { loadRows(); loadCounts(); };

  const pickFlt = (k) => { setFlt(k); setLim(PAGE); setSel(new Set()); };
  const pickCat = (c) => { setCat(c); setLim(PAGE); setSel(new Set()); };
  const allShown = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSel((s) => { const n = new Set(s); rows.forEach((r) => (allShown ? n.delete(r.id) : n.add(r.id))); return n; });

  const selectMatching = async () => {
    setBusy(true); setMsg("Posts jama ho rahi hain...");
    const ids = new Set(sel);
    for (let from = 0; ; from += 1000) {
      const { data } = await filtered(supabase.from("software").select("id").order("id").range(from, from + 999));
      (data || []).forEach((r) => ids.add(r.id));
      if (!data || data.length < 1000) break;
    }
    setSel(ids); setBusy(false); setMsg("");
  };

  const bulk = async (kind) => {
    const ids = [...sel]; if (!ids.length) return;
    if (kind === "delete") {
      if (prompt(`${ids.length} posts delete ho jayengi aur wapas nahi aayengi.\nTasdeeq ke liye DELETE likhen`) !== "DELETE") return;
    } else if (!confirm(`${ids.length} posts ko ${kind === "draft" ? "Draft me bhejen" : "Publish karen"}?`)) return;
    setBusy(true); setMsg("Kaam ho raha hai...");
    let err = "";
    for (const part of chunk(ids, 100)) {
      const t = supabase.from("software");
      const { error } = await (kind === "delete" ? t.delete().in("id", part) : t.update({ status: kind === "draft" ? "draft" : "published" }).in("id", part));
      if (error) { err = error.message; break; }
    }
    setBusy(false); setMsg(err ? "Error: " + err : `✓ ${ids.length} posts ho gayin`);
    setSel(new Set()); reload();
  };

  const one = async (id, status) => { await supabase.from("software").update({ status }).eq("id", id); reload(); };
  const del = async (id) => {
    if (!confirm("Is post ko delete karen?")) return;
    await supabase.from("software").delete().eq("id", id);
    setSel((s) => { const n = new Set(s); n.delete(id); return n; }); reload();
  };
  const wipeDrafts = async () => {
    const n = counts.draft + counts.scheduled, where = cat ? `"${cmap[cat] || "is category"}" ki ` : "";
    if (!n) return alert("Koi Draft nahi hai");
    if (prompt(`Sirf ${where}Draft/Scheduled posts (${n}) delete ho jayengi aur wapas nahi aayengi.\nTasdeeq ke liye DELETE likhen`) !== "DELETE") return;
    let t = supabase.from("software").delete().in("status", ["draft", "scheduled"]);
    if (cat) t = t.eq("category_id", cat);
    const { error } = await t;
    if (error) alert(error.message);
    setSel(new Set()); reload();
  };

  return (
    <div className="a-card">
      <div style={{ display: "flex", gap: 12, marginBottom: 16, alignItems: "center", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Posts ({grand})</h3>
        <input className="a-search" placeholder="Search..." value={q} onChange={(e) => { setQ(e.target.value); setLim(PAGE); }} style={{ marginLeft: "auto" }} />
        <button className="a-btn a-pri" onClick={onNew}>+ New Post</button>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        <button className={"a-btn" + (cat === "" ? " a-pri" : "")} onClick={() => pickCat("")}>Sab categories ({grand})</button>
        {cats.map((c) => (
          <button key={c.id} className={"a-btn" + (String(cat) === String(c.id) ? " a-pri" : "")} onClick={() => pickCat(c.id)}>{c.name} ({mat[c.id]?.all || 0})</button>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10, marginBottom: 14 }}>
        {STATS.map(([k, l, c]) => (
          <button key={k} onClick={() => pickFlt(k)} style={{ textAlign: "left", cursor: "pointer", font: "inherit", background: flt === k ? "#f0fbf5" : "#fff", border: `2px solid ${flt === k ? "#1dbf73" : "#e5e5e5"}`, borderRadius: 12, padding: "12px 14px" }}>
            <div style={{ fontSize: 26, fontWeight: 700, color: c }}>{counts[k]}</div>
            <div style={{ fontSize: 13, color: "#74767e" }}>{l}{cat ? ` · ${cmap[cat] || ""}` : ""}</div>
          </button>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 14, alignItems: "center", flexWrap: "wrap" }}>
        <button className="a-btn" style={{ color: "#e5484d" }} onClick={wipeDrafts}>{cat ? `${cmap[cat] || "Is category"} ke Draft delete karen` : "Sirf Draft delete karen"}</button>
        <span className="a-msg">{msg}</span>
      </div>

      {sel.size > 0 && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", background: "#f0fbf5", border: "1px solid #bfe9d2", borderRadius: 10, padding: "10px 12px", marginBottom: 14 }}>
          <b>{sel.size} select hain</b>
          <button className="a-btn" disabled={busy} onClick={() => bulk("draft")}>Draft me bhejen</button>
          <button className="a-btn a-pri" disabled={busy} onClick={() => bulk("publish")}>Publish karen</button>
          <button className="a-btn" style={{ color: "#e5484d" }} disabled={busy} onClick={() => bulk("delete")}>Delete karen</button>
          <button className="a-btn" onClick={() => setSel(new Set())}>Selection saaf karen</button>
        </div>
      )}
      {allShown && total > rows.length && sel.size < total && (
        <div style={{ marginBottom: 14 }}>
          <button className="a-btn" disabled={busy} onClick={selectMatching}>Is filter ki saari {total} posts select karen</button>
        </div>
      )}

      <div style={{ overflowX: "auto" }}>
        <table className="a-tbl">
          <thead><tr>
            <th style={{ width: 36 }}><input type="checkbox" checked={allShown} onChange={toggleAll} /></th>
            <th>Name</th><th>Category</th><th>Status</th><th>Downloads</th><th></th>
          </tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} style={sel.has(p.id) ? { background: "#f0fbf5" } : null}>
                <td><input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} /></td>
                <td>{p.name}</td>
                <td style={{ fontSize: 13, color: "#74767e" }}>{cmap[p.category_id] || "-"}</td>
                <td>
                  <span className={"a-tag" + (p.status !== "published" ? " d" : "")}>{p.status}</span>
                  {p.status === "scheduled" && p.publish_at && <div style={{ fontSize: 12, color: "#74767e" }}>{new Date(p.publish_at).toLocaleString()}</div>}
                </td>
                <td>{p.download_count}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {p.status !== "published"
                    ? <button className="a-btn a-pri" onClick={() => one(p.id, "published")}>Publish</button>
                    : <button className="a-btn" onClick={() => one(p.id, "draft")}>Unpublish</button>}{" "}
                  <a className="a-btn" href={`/admin?edit=${p.id}`} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; e.preventDefault(); onEdit(p.id); }}>Edit</a>{" "}
                  <Link className="a-btn" to={`/software/${p.slug}`}>View</Link>{" "}
                  <button className="a-btn" style={{ color: "#e5484d" }} onClick={() => del(p.id)}>Delete</button>
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan="6" style={{ textAlign: "center", color: "#74767e" }}>Koi post nahi mili</td></tr>}
          </tbody>
        </table>
      </div>

      {rows.length < total && (
        <div style={{ marginTop: 14, textAlign: "center" }}>
          <button className="a-btn" onClick={() => setLim((l) => l + PAGE)}>Aur {PAGE} dikhayen ({total - rows.length} baqi)</button>
        </div>
      )}
    </div>
  );
}
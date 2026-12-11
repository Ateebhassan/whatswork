// WhatsWork background worker
// - "cron" (every 5 min): the 9 am and 8 pm briefings, reminders before each entry, and the Sunday evening review
// - "test_push", "quick_add", "parse_text", "voice_add", "review_now": called from the app by a signed-in user
// - "health" / "alarms": posted by iPhone Shortcuts with an x-health-token header
// - "widget", "voice_text", "headlines": the Home Screen widget, the voice button (own keys) and the news lines
// Deployed as a two-line loader that imports this file from the public repo at a pinned commit.
import postgres from "npm:postgres@3.4.5";
import webpush from "npm:web-push@3.6.7";
import { WWCore, normaliseState, itemsOn, COLLEGES } from "https://cdn.jsdelivr.net/gh/Ateebhassan/whatswork@0e08857/core.mjs";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

let cfg: Record<string, string> | null = null;
async function config() {
  if (cfg) return cfg;
  const rows = await sql`select key, value from private.app_config where key not like 'pdigest:%' and key not like 'remind:%' and key not like 'review:%' and key not like 'sleepstart:%' and key not like 'money:%'`;
  cfg = Object.fromEntries(rows.map((r: any) => [r.key, r.value]));
  webpush.setVapidDetails(cfg.vapid_subject, cfg.vapid_public, cfg.vapid_private);
  return cfg;
}

// ---------- PUSH ----------
async function pushTo(userIds: string[], payload: Record<string, unknown>) {
  if (!userIds.length) return 0;
  await config();
  const subs = await sql`select id, endpoint, p256dh, auth from public.push_subscriptions where user_id = any(${userIds}::uuid[])`;
  let sent = 0;
  await Promise.all(subs.map(async (s: any) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 60 * 60 * 6 },
      );
      sent++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await sql`delete from public.push_subscriptions where id = ${s.id}`;
      else console.error("push failed", e?.statusCode, e?.body ?? e?.message);
    }
  }));
  return sent;
}

// ---------- BRIEFINGS (9 am: today, 8 pm: tomorrow) ----------
function localParts(tz: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
async function exists(rel: string) {
  const [r] = await sql`select to_regclass(${rel}) is not null as ok`;
  return !!r?.ok;
}

/* Everything one person's briefing needs, read straight from the database. */
async function contextFor(uid: string, day: string, hasCal: boolean) {
  const W = WWCore as any;
  const docs = await sql`select name, json from public.planner_docs where user_id = ${uid}`;
  let planner = null; const tracks: Record<string, any> = {};
  for (const d of docs as any[]) {
    try { const j = JSON.parse(d.json); if (d.name === "main") planner = normaliseState(j); else tracks[d.name.slice(6)] = j; } catch { /* skip a broken record */ }
  }
  let calendars: any[] = [], events: any[] = [], postStatus: Record<string, any> = {};
  if (hasCal) {
    calendars = (await sql`select * from public.calendars where user_id = ${uid} and not archived order by sort`) as any[];
    events = (await sql`select id, calendar_id, title, kind, to_char(date,'YYYY-MM-DD') as date,
      to_char(start_time,'HH24:MI') as start_time, to_char(end_time,'HH24:MI') as end_time, repeat, repeat_days,
      to_char(repeat_until,'YYYY-MM-DD') as repeat_until, (select array_agg(to_char(x,'YYYY-MM-DD')) from unnest(skip_dates) x) as skip_dates
      from public.events where user_id = ${uid}`) as any[];
    for (const r of (await sql`select * from public.post_status where user_id = ${uid}`) as any[]) (postStatus[r.calendar_id] ??= {})[r.item_key] = r;
  }
  if (!calendars.length) calendars = W.fallbackCalendars();
  const occs = W.occurrences(events, calendars, W.addDays(day, -1), W.addDays(day, 1));
  return { planner, tracks, calendars, postStatus, occs };
}

async function briefings() {
  const W = WWCore as any;
  const hasCal = await exists("public.calendars");
  const [tzCol] = await sql`select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'tz') as ok`;
  const users = hasCal
    ? await sql`select distinct user_id as id from public.calendars union select distinct user_id from public.planner_docs`
    : await sql`select distinct user_id as id from public.planner_docs`;
  let sent = 0;
  for (const u of users as any[]) {
    try {
      let tz = "Asia/Karachi";
      if (tzCol?.ok) { const [p] = await sql`select tz from public.profiles where id = ${u.id}`; if (p?.tz) tz = p.tz; }
      const { date, hour } = localParts(tz);
      const slot = hour >= 9 && hour < 12 ? "am" : hour >= 20 && hour < 23 ? "pm" : null;
      if (!slot) continue;
      if (!(await notifyPrefs(u.id))[slot === "am" ? "briefing_am" : "briefing_pm"].on) continue;
      const key = `pdigest:${slot}:${u.id}`;
      const [prev] = await sql`select value from private.app_config where key = ${key}`;
      if (prev?.value === date) continue;
      await sql`insert into private.app_config (key, value) values (${key}, ${date}) on conflict (key) do update set value = excluded.value`;
      const day = slot === "am" ? date : W.addDays(date, 1);
      const b = W.briefing(day, slot, await contextFor(u.id, day, hasCal));
      if (!b) continue;
      sent += await pushTo([u.id], { title: b.title, body: b.body, tag: `brief-${slot}`, url: `./?d=${day}` });
    } catch (e) { console.error("briefing", u.id, e); }
  }
  return sent;
}

/* A heads-up shortly before each timed entry: 30 min before a shift, 15 min before anything else. Sleep is skipped. */
function localMinute(tz: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
/* What you chose in Settings, Notifications. Anything missing uses these defaults. */
const NOTIFY_DEFAULTS: Record<string, any> = {
  shift: { on: true, lead: 30, sound: true }, university: { on: true, lead: 15, sound: true },
  meeting: { on: true, lead: 15, sound: true }, other: { on: true, lead: 15, sound: true },
  prayer: { on: false, lead: 5, sound: true }, bedtime: { on: false, lead: 30, sound: true }, briefing_am: { on: true }, briefing_pm: { on: true }, review: { on: true },
  alarms: { wake: false, shift: false, shift_lead: 60, meeting: false, meeting_lead: 30 },
};
async function notifyPrefs(uid: string) {
  let p: any = {};
  try { const [r] = await sql`select notify from public.profiles where id = ${uid}`; p = r?.notify || {}; } catch { /* old database */ }
  const out: Record<string, any> = {};
  for (const k of Object.keys(NOTIFY_DEFAULTS)) out[k] = { ...NOTIFY_DEFAULTS[k], ...(p[k] || {}) };
  return out;
}
function prefKey(kind: string) { return kind === "shift" ? "shift" : kind === "university" ? "university" : kind === "meeting" || kind === "call" ? "meeting" : kind === "sleep" ? "bedtime" : kind === "prayer" ? "prayer" : "other"; }
async function reminders() {
  if (!(await exists("public.events"))) return 0;
  const W = WWCore as any;
  const users = await sql`select distinct e.user_id as id from public.events e join public.push_subscriptions s on s.user_id = e.user_id`;
  let sent = 0;
  for (const u of users as any[]) {
    try {
      const tz = await tzOf(u.id), { date } = localParts(tz), np = await notifyPrefs(u.id);
      const now = W.dnum(date) * W.DAY + localMinute(tz);
      const ctx = await contextFor(u.id, date, true);
      const due = (ctx.occs as any[]).filter((o) => {
        if (o.allDay || o.cal.archived) return false;
        if (o.ev.source === "reminder") return o.start >= now && o.start - now < 5;
        const pr = np[prefKey(o.kind)]; if (!pr?.on) return false;
        const lead = Math.max(0, Math.min(180, Number(pr.lead) || 15));
        return o.start > now && o.start - now <= lead;
      });
      for (const o of due) {
        const key = `remind:${u.id}:${o.key}`;
        const [prev] = await sql`select 1 from private.app_config where key = ${key}`;
        if (prev) continue;
        await sql`insert into private.app_config (key, value) values (${key}, ${o.date}) on conflict (key) do nothing`;
        if (o.ev.source === "reminder") { sent += await pushTo([u.id], { title: o.ev.title.startsWith("⏰") ? o.ev.title : "⏰ " + o.ev.title, body: `Reminder · ${W.fmtTime(o.start % W.DAY)}`, tag: `remind-${o.key}`, url: `./?d=${o.date}` }); continue; }
        const pr = np[prefKey(o.kind)], mins = o.start - now, at = W.fmtTime(o.start % W.DAY);
        const icon = o.kind === "shift" ? "💼" : o.kind === "meeting" ? "👥" : o.kind === "call" ? "📞" : o.kind === "university" ? "🎓" : o.kind === "sleep" ? "🌙" : o.kind === "prayer" ? "🕌" : "⏰";
        const title = o.kind === "sleep" ? `${icon} Bedtime in ${mins} min` : `${icon} ${o.ev.title} in ${mins} min`;
        const body = o.kind === "prayer" ? `Prayer break at ${at}. Take 15 minutes.` : o.kind === "sleep" ? `Sleep planned ${at} – ${W.fmtTime(o.end % W.DAY)}. Wind down now.` : `${at} · ${o.cal.short_name || o.cal.name}`;
        sent += await pushTo([u.id], { title, body, tag: `remind-${o.key}`, url: `./?d=${o.date}`, silent: pr.sound === false });
      }
    } catch (e) { console.error("reminders", u.id, e); }
  }
  await sql`delete from private.app_config where key like 'remind:%' and value < ${new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10)}`;
  return sent;
}

/* For the iPhone alarm Shortcut: the alarms to set for the next 24 hours, from your calendar and your choices. */
async function alarmsFor(uid: string) {
  const W = WWCore as any;
  const tz = await tzOf(uid), { date } = localParts(tz), np = await notifyPrefs(uid), a = np.alarms;
  const now = W.dnum(date) * W.DAY + localMinute(tz);
  const ctx = await contextFor(uid, W.addDays(date, 1), true);
  const out: any[] = [];
  const add = (m: number, label: string) => {
    if (m <= now || m > now + W.DAY) return;
    const d = W.dstr(Math.floor(m / W.DAY)), mm = ((m % W.DAY) + W.DAY) % W.DAY, hh = Math.floor(mm / 60), mi = mm % 60;
    const h12 = hh % 12 || 12, ap = hh < 12 ? "AM" : "PM";
    out.push({ date: d, time: `${String(hh).padStart(2, "0")}:${String(mi).padStart(2, "0")}`, at: `${d} ${h12}:${String(mi).padStart(2, "0")} ${ap}`, label: "WW: " + label });
  };
  for (const o of ctx.occs as any[]) {
    if (o.allDay) continue;
    if (a.wake && o.kind === "sleep") add(o.end, "Wake up");
    if (a.shift && o.kind === "shift") add(o.start - (Number(a.shift_lead) || 60), o.ev.title);
    if (a.meeting && (o.kind === "meeting" || o.kind === "call")) add(o.start - (Number(a.meeting_lead) || 30), o.ev.title);
  }
  out.sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
  return { ok: true, alarms: out.slice(0, 12), count: Math.min(12, out.length) };
}

/* For the Scriptable Home Screen widget: now, next activities and today's posts. */
const WCOL: Record<string, string> = { shift: "#2563eb", university: "#0891b2", meeting: "#ea580c", call: "#ea580c", personal: "#7c3aed", work: "#7c3aed", sleep: "#94a3b8", prayer: "#d4a017", other: "#7c3aed" };
async function widgetFor(key: string) {
  const W = WWCore as any;
  if (typeof key !== "string" || !/^wg_[0-9a-f]{48}$/.test(key.trim())) return { error: "Widget key not recognised. Make a new one in WhatsWork Settings." };
  const [row] = await sql`select user_id from private.widget_tokens where token_hash = ${await sha256hex(key.trim())}`;
  if (!row) return { error: "Widget key not recognised. Make a new one in WhatsWork Settings." };
  const uid = row.user_id;
  await sql`update private.widget_tokens set last_used = now() where user_id = ${uid}`;
  const tz = await tzOf(uid), { date } = localParts(tz);
  const now = W.dnum(date) * W.DAY + localMinute(tz);
  const ctx = await contextFor(uid, W.addDays(date, 1), true);
  const occs = (ctx.occs as any[]).filter((o) => !o.allDay && o.kind !== "post" && o.cal.visible !== false && !o.cal.archived);
  const t = (m: number) => W.fmtTime(((m % W.DAY) + W.DAY) % W.DAY).replace(":00", "");
  const cur = occs.filter((o) => o.kind !== "sleep" && o.kind !== "prayer" && o.start <= now && o.end > now).sort((a, b) => b.start - a.start)[0];
  const next = occs.filter((o) => o.start > now && o.start < now + 2 * W.DAY).sort((a, b) => a.start - b.start).slice(0, 9).map((o) => ({
    when: (Math.floor(o.start / W.DAY) > W.dnum(date) ? "Tmw " : "") + t(o.start), title: (o.kind === "prayer" ? "🕌 " : "") + o.ev.title, color: WCOL[o.kind] || o.cal.color || "#7c3aed" }));
  let total = 0, done = 0;
  if (ctx.planner) {
    const tr = (ctx.tracks as any)[date.slice(0, 7)] || {};
    for (const it of itemsOn(date, ctx.planner, "both", null) as any[]) for (const col of (it.college === "both" ? ["superior", "law"] : [it.college])) { total++; if (W.postTrack(ctx.tracks, it, col, date).s) done++; }
  }
  return { ok: true, now: cur ? { title: cur.ev.title, end: t(cur.end) } : null, next, posts: { total, done } };
}

/* Money dates (like the committee on the 10th): ask once a day, from the due day, until it is marked paid in the app. */
async function moneyReminders() {
  if (!(await exists("public.life_docs"))) return 0;
  const rows = await sql`select d.user_id, d.json from public.life_docs d where d.name = 'money' and exists (select 1 from public.push_subscriptions s where s.user_id = d.user_id)`;
  let sent = 0;
  for (const r of rows as any[]) {
    try {
      const m = JSON.parse(r.json), tz = await tzOf(r.user_id), { date, hour } = localParts(tz);
      if (hour < 10 || hour >= 21) continue;
      const ym = date.slice(0, 7), day = Number(date.slice(8));
      const month = new Date(ym + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
      for (const it of (m.items || []) as any[]) {
        const key = `${it.id}@${ym}`;
        if (day < Number(it.day) || (m.paid || {})[key]) continue;
        const ck = `money:${r.user_id}:${it.id}`;
        const [prev] = await sql`select value from private.app_config where key = ${ck}`;
        if (prev?.value === date) continue;
        await sql`insert into private.app_config (key, value) values (${ck}, ${date}) on conflict (key) do update set value = excluded.value`;
        sent += await pushTo([r.user_id], { title: `\u{1F4B0} ${it.title} \u00b7 ${month}`, body: day === Number(it.day) ? "It's due today. Paid it? Tap to mark it done." : `It was due on the ${it.day}th. Paid it? Tap to mark it done.`,
          tag: `money-${it.id}`, url: `./?paid=${encodeURIComponent(key)}`, doneUrl: `./?paid=${encodeURIComponent(key)}&done=1`, actions: [{ action: "done", title: "Done \u2713" }] });
      }
    } catch (e) { console.error("money", r.user_id, e); }
  }
  return sent;
}

/* World in 5 lines: two from Pakistan, two from the world, one on AI, straight from public news feeds. */
let hlCache: { at: number; items: any[] } = { at: 0, items: [] };
const FEEDS: [string, string[], number][] = [
  ["Pakistan", ["https://www.dawn.com/feeds/home", "https://tribune.com.pk/feed/home"], 2],
  ["World", ["https://feeds.bbci.co.uk/news/world/rss.xml", "https://www.aljazeera.com/xml/rss/all.xml"], 2],
  ["AI", ["https://techcrunch.com/category/artificial-intelligence/feed/", "https://www.technologyreview.com/topic/artificial-intelligence/feed", "https://feeds.bbci.co.uk/news/technology/rss.xml"], 1],
];
function unxml(t: string) { return t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/\s+/g, " ").trim(); }
// ---------- FINANCE: live crypto prices in rupees (CoinGecko), cached so the free API isn't hammered ----------
const fxCache = new Map<string, { at: number; data: any }>();
async function cg(path: string, ttlMin: number) {
  const hit = fxCache.get(path);
  if (hit && Date.now() - hit.at < ttlMin * 60000) return hit.data;
  const r = await fetch("https://api.coingecko.com/api/v3" + path, { headers: { accept: "application/json" } });
  if (!r.ok) { if (hit) return hit.data; throw new Error("Prices are busy, try again in a minute"); }
  const data = await r.json();
  fxCache.set(path, { at: Date.now(), data });
  if (fxCache.size > 200) fxCache.delete(fxCache.keys().next().value!);
  return data;
}
async function finPrices(body: any) {
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map((x: any) => String(x)).filter((x: string) => /^[a-z0-9-]{1,60}$/.test(x)))].slice(0, 20) as string[];
  if (!ids.length) return { now: {}, hist: {} };
  const now = await cg(`/simple/price?ids=${ids.join(",")}&vs_currencies=pkr,usd`, 5);
  const days = Math.max(30, Math.min(365, Number(body.days) || 200));
  const hist: Record<string, number[][]> = {};
  for (const id of ids) {
    try { const h = await cg(`/coins/${id}/market_chart?vs_currency=pkr&days=${days}&interval=daily`, 180); hist[id] = (h.prices || []).map((x: number[]) => [x[0], Math.round(x[1] * 100) / 100]); } catch { /* history is optional */ }
  }
  return { now, hist, at: new Date().toISOString() };
}
async function finSearch(body: any) {
  const q = String(body.q || "").trim().slice(0, 40);
  if (q.length < 2) return { coins: [] };
  const r = await cg(`/search?query=${encodeURIComponent(q)}`, 60);
  return { coins: (r.coins || []).slice(0, 8).map((c: any) => ({ id: c.id, name: c.name, symbol: c.symbol, rank: c.market_cap_rank, thumb: c.thumb })) };
}

async function headlines() {
  if (Date.now() - hlCache.at < 30 * 60000 && hlCache.items.length) return { items: hlCache.items };
  const out: any[] = [];
  await Promise.all(FEEDS.map(async ([tag, urls, n]) => {
    for (const url of urls) try {
      const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (WhatsWork headlines)" }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      const xml = await r.text();
      const items = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)].slice(0, 8).map((m) => {
        const title = unxml((m[0].match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1] || "");
        const link = unxml((m[0].match(/<link[^>]*>([\s\S]*?)<\/link>/) || [])[1] || "");
        return { tag, title, url: link };
      }).filter((x) => x.title.length > 12 && /^https?:\/\//.test(x.url));
      if (!items.length) continue;
      out.push(...items.slice(0, n));
      break;
    } catch (e) { console.error("feed", tag, String(e)); }
  }));
  const order = ["Pakistan", "World", "AI"];
  out.sort((a, b) => order.indexOf(a.tag) - order.indexOf(b.tag));
  if (out.length) hlCache = { at: Date.now(), items: out };
  return { items: out };
}

// ---------- CAPTIONS: a ready-to-paste Facebook/Instagram caption for each college post, from the uploaded design ----------
const CAPTION_SYSTEM = `You write Facebook and Instagram captions for two colleges in Sargodha, Pakistan, for their social media manager, Ateeb. You are given the finished post design (image) and/or its title. Read every word on the design carefully and turn it into a polished caption in the house style below. Your captions must be ready to paste with no edits.

Answer ONLY with JSON: {"caption": string, "flag": string or null}

GENERAL RULES (both colleges)
- Line 1 is the header: wrap it in double asterisks like **HEADER TEXT** (the app turns it into Facebook bold). Write it in CAPITALS, short and punchy, often "TOPIC | NAME" or "TOPIC | THE ALLAMA IQBAL LAW COLLEGE". You may also bold a short tagline or a section heading the same way. Never bold whole paragraphs.
- Then 1 to 3 short paragraphs: proud, respectful, warm and formal. Simple clear English, no flowery or dramatic wording, no clichés, no exclamation-mark spam.
- Use exactly the names, titles, dates, marks and details on the design. Never invent facts (no made-up dates, achievements, quotes or numbers). If the design is a birthday, greeting, Jummah, national day, world day, admission, result, event, hiring, spotlight or achievement post, write for that occasion.
- Religious and national posts (Jummah, Eid, Iqbal Day, Quaid Day, 14 August etc.) may add one short line in Urdu script that matches the message. Don't quote Quran or Hadith text unless it is printed on the design, and never attribute a quote you are not sure of.
- NO emojis at all. No placeholders or brackets like [Name]. No markdown other than the ** header. Plain text with blank lines between blocks.
- End with 5 to 9 relevant hashtags on the last line.
- flag: a short "Quick flag" note for Ateeb ONLY if something is unclear: garbled or doubtful names, spelling that differs from the usual, a missing date, text you couldn't read. Otherwise null. Never put the flag inside the caption.

ALLAMA IQBAL LAW COLLEGE (AILC / ALC / "Law College", maroon brand)
- Always write the name as "The Allama Iqbal Law College" (Azadi Chowk, Sargodha). CEO: Adv. Umar Aziz Warraich (always "Adv.", never "Mr."). Principal: Dr. Sophia Shazz. Motto: Higher Values Through Law.
- Before the contact block, ALWAYS add one thank-you line to the CEO worded to fit the post, starting "Thank you, CEO ALC, Adv. Umar Aziz Warraich, ..." (e.g. "...for your vision and leadership, which continue to build a college where students grow in knowledge, skills and character.").
- Then exactly:
Contact: 048-3723300 | 0304-0004375
5-Azadi Chowk, Near District Courts, Sargodha
- Hashtags usually include #AllamaIqbalLawCollege #ALCS #Sargodha plus topic tags.

SUPERIOR COLLEGE SARGODHA (Superior Group of Colleges, teal/blue brand)
- Write the name as "Superior College Sargodha". ALWAYS mention the Principal and Regional Director, Prof. Shahzada Suneel Azeem, once, worded to fit the post (e.g. "On this day, our Principal and Regional Director, Prof. Shahzada Suneel Azeem, and the entire Superior College Sargodha family ...", or wishes "on behalf of" him for birthdays and achievements).
- Then exactly:
Follow: @superiorsargodhaofficial
Main Campus, 91-92 A Satellite Town, Sargodha
- For admissions posts also add the phones on their own lines: 0332-5623000 and 048-3223670-71.
- Hashtags usually include #SuperiorCollegeSargodha #Sargodha plus topic tags.

EXAMPLE (AILC):
**CONSULTANCY VISIT | PROF. DR. M. AKRAM CHAUDHARY**

It was an honour for The Allama Iqbal Law College, Azadi Chowk, Sargodha, to host Prof. Dr. M. Akram Chaudhary for a consultancy visit. Dr. Chaudhary is the Ex Vice Chancellor of the University of Sargodha and a Lifetime Professor Emeritus at the University of the Punjab, Lahore.

During the visit, Dr. Chaudhary appreciated our CEO, Adv. Umar Aziz Warraich, on his framework of work in academia and his vision for the college.

Thank you, CEO ALC, Adv. Umar Aziz Warraich, for your vision and leadership, which continue to build a college where students grow in knowledge, skills and character.

Contact: 048-3723300 | 0304-0004375
5-Azadi Chowk, Near District Courts, Sargodha

#ConsultancyVisit #AkramChaudhary #HigherEducation #AllamaIqbalLawCollege #ALCS #Sargodha

EXAMPLE (Superior):
**UMRAH MUBARAK | PROF. SHAHZADA SUNEEL AZEEM**

Our respected Principal and Regional Director, Prof. Shahzada Suneel Azeem, has safely returned after performing Umrah.

On behalf of the entire Superior family, we welcome him back and offer our warmest congratulations. May Allah accept his Umrah and prayers. Ameen.

عمرہ مبارک۔ اللہ تعالیٰ آپ کا عمرہ اور دعائیں قبول فرمائے۔ آمین

Follow: @superiorsargodhaofficial
Main Campus, 91-92 A Satellite Town, Sargodha

#UmrahMubarak #ShahzadaSuneelAzeem #SuperiorCollegeSargodha #Sargodha`;

/* Facebook has no bold, so **text** becomes Unicode sans-serif bold letters, the way Ateeb's captions look */
function fbBold(s: string) {
  const map = (ch: string) => {
    const c = ch.codePointAt(0)!;
    if (c >= 65 && c <= 90) return String.fromCodePoint(0x1d5d4 + c - 65);
    if (c >= 97 && c <= 122) return String.fromCodePoint(0x1d5ee + c - 97);
    if (c >= 48 && c <= 57) return String.fromCodePoint(0x1d7ec + c - 48);
    return ch;
  };
  return s.replace(/\*\*([^*\n]+)\*\*/g, (_m, t) => Array.from(t as string).map(map).join(""));
}
function cleanCaption(s: string) {
  return fbBold(String(s || ""))
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu, "")
    .replace(/\*\*/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function b64(bytes: Uint8Array) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function collegeOf(key: string, hint?: string) {
  if (/~law@/.test(key) || /law|ailc|alc/i.test(hint || "")) return "The Allama Iqbal Law College";
  if (/~superior@/.test(key) || /superior/i.test(hint || "")) return "Superior College Sargodha";
  return "";
}
const bg = (p: Promise<unknown>) => { const er = (globalThis as any).EdgeRuntime; if (er?.waitUntil) er.waitUntil(p); else p.catch(() => {}); };

async function captionPost(uid: string, key: string, date: string, opts: { note?: string; college?: string; title?: string } = {}) {
  await sql`insert into public.post_captions (user_id, item_key, post_date, status, updated_at) values (${uid}, ${key}, ${date}, 'working', now())
    on conflict (user_id, item_key) do update set status = 'working', error = null, updated_at = now()`;
  try {
    const st = await aiSettings(uid);
    const files = await sql`select path, mime, size, title from public.post_files where user_id = ${uid} and item_key = ${key} order by created_at desc limit 4`;
    const title = opts.title || (files as any[])[0]?.title || key.replace(/@.*$/, "").replace(/~.*$/, "");
    const [prev] = await sql`select caption from public.post_captions where user_id = ${uid} and item_key = ${key}`;
    const college = collegeOf(key, opts.college || title);
    const imgs: { mime: string; data: string }[] = [];
    for (const f of files as any[]) {
      if (imgs.length >= 2 || !/^image\//.test(f.mime || "") || (Number(f.size) || 0) > 8 * 1024 * 1024) continue;
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/designs/${String(f.path).split("/").map(encodeURIComponent).join("/")}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
      if (r.ok) imgs.push({ mime: f.mime, data: b64(new Uint8Array(await r.arrayBuffer())) });
    }
    const hasVideo = (files as any[]).some((f) => /^video\//.test(f.mime || ""));
    const user = `College: ${college || "work it out from the logo and text on the design"}.
Post title in the planner: ${title}. Post date: ${date}.
${imgs.length ? "The design is attached: read all its text." : hasVideo ? "This post is a video (not attached); write the caption from the title." : "No design uploaded yet; write the caption from the title only and flag that it should be checked against the design."}
${opts.note && prev?.caption ? `Ateeb's previous caption was:\n${prev.caption}\n\nRewrite it following his note: ${String(opts.note).slice(0, 400)}` : opts.note ? `Ateeb's note: ${String(opts.note).slice(0, 400)}` : ""}`;
    let text = "";
    if (st.provider === "gemini") {
      const parts: any[] = [{ text: user }, ...imgs.map((i) => ({ inline_data: { mime_type: i.mime, data: i.data } }))];
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(st.model)}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": st.api_key },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: CAPTION_SYSTEM }] }, contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: 0.4 } }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error?.message ?? `Gemini error ${r.status}`);
      text = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
    } else text = await callAI(st.provider, st.model, st.api_key, CAPTION_SYSTEM, user, 1500);
    const out = firstJson(text);
    const caption = cleanCaption(out.caption).slice(0, 6000);
    if (!caption) throw new Error("The AI gave an empty caption");
    const flag = out.flag ? String(out.flag).replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, "").slice(0, 1000) : null;
    await sql`update public.post_captions set caption = ${caption}, flag = ${flag}, status = 'ready', error = null, updated_at = now() where user_id = ${uid} and item_key = ${key}`;
    return { caption, flag };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 500);
    await sql`update public.post_captions set status = 'error', error = ${msg}, updated_at = now() where user_id = ${uid} and item_key = ${key}`;
    return { error: msg };
  }
}
/* designs uploaded from the app itself (or missed) get a caption on the next 5-minute run */
async function captionBacklog() {
  if (!(await exists("public.post_captions"))) return 0;
  const rows = await sql`select distinct on (f.user_id, f.item_key) f.user_id, f.item_key, f.post_date from public.post_files f
    where f.created_at > now() - interval '3 days' and f.mime like 'image/%'
      and not exists (select 1 from public.post_captions c where c.user_id = f.user_id and c.item_key = f.item_key)
    order by f.user_id, f.item_key, f.created_at desc limit 3`;
  let n = 0;
  for (const r of rows as any[]) { const o = await captionPost(r.user_id, r.item_key, String(r.post_date instanceof Date ? r.post_date.toISOString().slice(0, 10) : r.post_date).slice(0, 10)); if (!("error" in o)) n++; }
  await sql`update public.post_captions set status = 'error', error = 'Took too long' where status = 'working' and updated_at < now() - interval '10 minutes'`;
  return n;
}

/* WhatsApp check-in items (written by Claude's scheduled check): push each one once when it falls due. */
async function waReminders() {
  if (!(await exists("public.wa_items"))) return 0;
  const rows = await sql`select id, user_id, kind, title, chat, due_at from public.wa_items
    where status = 'open' and reminded_at is null and due_at is not null and due_at <= now() and due_at > now() - interval '12 hours'
      and exists (select 1 from public.push_subscriptions s where s.user_id = wa_items.user_id)`;
  let sent = 0;
  for (const r of rows as any[]) {
    try {
      await sql`update public.wa_items set reminded_at = now() where id = ${r.id}`;
      const icon = r.kind === "call" ? "\u{1F4DE}" : r.kind === "reply" ? "\u{1F4AC}" : r.kind === "promise" ? "\u{1F91D}" : "\u23F0";
      sent += await pushTo([r.user_id], { title: `${icon} ${r.title}`, body: r.chat ? `From WhatsApp \u00b7 ${r.chat}` : "From WhatsApp", tag: `wa-${r.id}`, url: "./?wa=1" });
    } catch (e) { console.error("wa", r.id, e); }
  }
  return sent;
}

async function cron() {
  const sent = await briefings();
  const reminded = await reminders();
  const reviews = await weeklyReviews();
  const money = await moneyReminders();
  const wa = await waReminders();
  let captions = 0; try { captions = await captionBacklog(); } catch (e) { console.error("captions", e); }
  return { briefings: sent, reminders: reminded, reviews, money, wa, captions };
}

// ---------- AI (your saved provider and key) ----------
async function callAI(provider: string, model: string, key: string, system: string, user: string, maxTokens = 1200): Promise<string> {
  if (provider === "gemini") {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 } }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message ?? `Gemini error ${r.status}`);
    return (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  }
  if (provider === "claude") {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message ?? `Claude error ${r.status}`);
    return (j.content ?? []).map((c: any) => c.text ?? "").join("");
  }
  const base = provider === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1";
  const body: any = { model, messages: [{ role: "system", content: system }, { role: "user", content: user }] };
  if (provider === "openai") body.response_format = { type: "json_object" };
  const r = await fetch(`${base}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? `${provider} error ${r.status}`);
  return j.choices?.[0]?.message?.content ?? "";
}
function firstJson(text: string): any {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < 0) throw new Error("The AI didn't answer in the expected format");
  return JSON.parse(text.slice(s, e + 1));
}
async function aiSettings(uid: string) {
  const [st] = await sql`select enabled, provider, model, api_key from private.ai_settings where user_id = ${uid}`;
  if (!st?.enabled || !st.api_key || !st.model) throw new Error("AI is off. Turn it on in Settings.");
  return st;
}

// ---------- QUICK ADD ----------
const QUICK_SYSTEM = `You turn one short note into one calendar entry for a planner app.
Answer ONLY with JSON: {"title": string, "calendar": string, "kind": string, "date": "YYYY-MM-DD", "start": "HH:MM" or null, "end": "HH:MM" or null, "repeat": "none"|"daily"|"weekly", "repeat_days": [numbers 0-6, 0 = Sunday]}
Rules:
- title: short and clear, without the date or time words, but KEEP every name and subject word the person said (e.g. "Meeting with Sam", "International America event", "Tariq Studio shoot"). Never a bare generic word like "Event", "Meeting" or "Task" on its own.
- calendar: exactly one of the calendar names given. Pick by meaning (a client, a college, a job). If nothing fits, use the personal calendar.
- kind: one of sleep, shift, university, work, meeting, call, personal, post. Use "meeting" for anything with other people (meetings, events or ceremonies to attend, visits), "call" for calls, "work" for tasks done for a college, client or job, "university" for classes and exams, and "personal" only for private life (family, friends, errands, health). A "post" is an all-day social media post with start and end null.
- date: work it out from today's date given. A weekday name means the next one coming (today if it is that weekday and the time has not passed). "next Thursday" said on a Thursday means a week later.
- times are 24-hour local time. If a time has no am/pm, choose the sensible one: this person works night shifts, so late-evening times are common. If no end time, meetings and work last 1 hour, calls 30 minutes.
- If the note says "every day" use repeat "daily"; "every Monday and Wednesday" use "weekly" with those days.`;

async function quickAdd(uid: string, text: string, today: string, now: string) {
  const st = await aiSettings(uid);
  const cals = await sql`select name, short_name, billing, kind from public.calendars where user_id = ${uid} and not archived order by sort`;
  const wd = new Date(today + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const user = `Today is ${wd} ${today}. The time now is ${now}.
Calendars: ${(cals as any[]).map((c) => `${c.name}${c.short_name ? ` (also called ${c.short_name})` : ""}${c.billing === "personal" ? " [personal]" : ""}${c.kind === "planner" ? " [college social media]" : ""}`).join("; ")}.
Note: ${String(text).slice(0, 300)}`;
  return firstJson(await callAI(st.provider, st.model, st.api_key, QUICK_SYSTEM, user, 400));
}


// ---------- VOICE: audio from the app's mic, understood by your AI key ----------
const VOICE_RULES = `Answer ONLY with JSON: {"transcript": string (what was said, word for word),
 "add": [{"title": string, "calendar": string, "kind": string, "date": "YYYY-MM-DD", "start": "HH:MM" or null, "end": "HH:MM" or null, "repeat": "none"|"daily"|"weekly", "repeat_days": [numbers 0-6, 0 = Sunday]}],
 "remove": [{"what": string, "date": "YYYY-MM-DD"}],
 "day_off": ["YYYY-MM-DD"],
 "ideas": [string],
 "move": [{"what": string, "date": "YYYY-MM-DD", "to_date": "YYYY-MM-DD" or null, "to_start": "HH:MM" or null, "to_end": "HH:MM" or null}],
 "push": [{"date": "YYYY-MM-DD", "after": "HH:MM" or null, "minutes": number}],
 "undo": boolean,
 "ask": null or {"type": "day"|"free"|"posts"|"next", "date": "YYYY-MM-DD", "to_date": "YYYY-MM-DD" or null},
 "find_time": null or {"title": string, "minutes": number, "from_date": "YYYY-MM-DD", "to_date": "YYYY-MM-DD", "after": "HH:MM" or null, "before": "HH:MM" or null},
 "posts_done": [{"what": string, "date": "YYYY-MM-DD" or null, "status": "sent"|"made"|"scheduled"}],
 "paid": [string],
 "done": [{"what": string, "date": "YYYY-MM-DD", "time": "HH:MM" or null}],
 "remind": [{"text": string, "date": "YYYY-MM-DD", "time": "HH:MM"}],
 "note": [{"what": string, "date": "YYYY-MM-DD" or null, "text": string}],
 "sleep": [{"date": "YYYY-MM-DD", "start": "HH:MM" or null, "end": "HH:MM" or null}]}
The person may say several things in one go, fast, in English, Urdu or Punjabi mixed with English (Roman Urdu). Understand Urdu words: aaj = today, kal = tomorrow (or yesterday if the verb is past, e.g. "kal hui thi"), parson = the day after tomorrow, agle hafte = next week, is hafte = this week, subah = morning, dopahar = afternoon, shaam = evening, raat = night, baje = o'clock ("3 baje" = 3:00), saadhe = half past ("saadhe 4" = 4:30), meeting rakho / add karo = add, hatao / cancel karo = remove, chutti = day off, aage karo / shift karo = move. Always write titles and notes in English. Use empty lists, false or null for whatever wasn't asked.
- "add": one entry for each new thing to put in the calendar. "every Saturday 11am" makes it repeat weekly.
- "remove": for each thing to cancel, remove or skip on a day. "what" is a short name for it in the person's own words ("university", "classes", "meeting with Sam"). "Remove my classes Monday and Tuesday" = two items.
- "ideas": when the person says "idea" and then a thought, put the thought here in their words and do NOT make a calendar entry for it.
- "day_off": when a whole day should be cleared ("give me tomorrow off"), give that date here and don't list the things separately.
- "move": to change the day or time of something that is already planned ("move my meeting with Ma'am Sofia to 4pm", "shift Tariq shoot to Sunday"). "date" is the day it is on now (today if not said), "to_date" the new day (null = same day), "to_start" the new start time (null = keep the time). Never also put it in "add".
- "push": to shift everything later or earlier on a day ("push everything after 2 by an hour" = after "14:00", minutes 60; "earlier by 30 minutes" = minutes -30). "after" null = from now.
- "undo": true only when the person says undo, "undo that", "go back", "galat ho gaya wapis karo".
- "ask": a question that needs an answer, not a change. "what's tomorrow", "read my day", "kal kya hai" = type "day" with that date. "when am I free Thursday" = "free". "what posts are due this week" = "posts" with date today and to_date the end of that range. "what's next" = "next".
- "find_time": "find me 2 hours this week for editing" = title "Editing", minutes 120, from_date today, to_date the last day of that range. Put it here, not in "add".
- "posts_done": a social media post finished. "Human Rights post sent to designer" = status "sent"; "APS post done" or "made" = "made"; "scheduled" or "posted" = "scheduled". "what" is the post's name.
- "paid": a payment made, in the person's words ("committee").
- "done": something that already happened ("had the chamber meeting", "met Tariq today"). date = the day it happened, time = when, if said.
- "remind": "remind me at 3 to call Hamza" = text "Call Hamza", that date and time. Not also in "add".
- "note": add a note to something already planned ("add note to CEO shoot: bring the mic").
- "sleep": a change to a night's sleep ("I'll sleep at 11 tonight" = date today, start "23:00", end null; "I'll wake at 6 tomorrow" = date today, end "06:00"). "date" is the evening the sleep starts.
Rules for each "add" entry:
${QUICK_SYSTEM.split("Rules:")[1]}`;
async function calendarContext(uid: string, today: string, now: string) {
  const cals = await sql`select name, short_name, billing, kind from public.calendars where user_id = ${uid} and not archived order by sort`;
  let names: string[] = [];
  try { names = ((await sql`select distinct title from public.events where user_id = ${uid} and kind not in ('sleep', 'post') and (repeat <> 'none' or date >= ${today}::date - 7) limit 80`) as any[]).map((r) => String(r.title).slice(0, 60)); } catch { /* fine */ }
  const wd = new Date(today + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  return `Today is ${wd} ${today}. The time now is ${now}.
Calendars: ${(cals as any[]).map((c) => `${c.name}${c.short_name ? ` (also called ${c.short_name})` : ""}${c.billing === "personal" ? " [personal]" : ""}${c.kind === "planner" ? " [college social media]" : ""}`).join("; ")}.
Things already planned (names to match for move, remove, note): ${names.join("; ") || "none"}.`;
}
async function voiceAdd(uid: string, audio: string, mime: string, today: string, now: string) {
  if (typeof audio !== "string" || audio.length < 1000) throw new Error("No audio received");
  if (audio.length > 8_000_000) throw new Error("That recording is too long. Keep it under a minute.");
  const st = await aiSettings(uid);
  const ctx = await calendarContext(uid, today, now);
  const base = String(mime || "audio/mp4").split(";")[0];
  if (st.provider === "gemini") {
    const gm = base === "audio/mp4" || base === "audio/x-m4a" ? "audio/m4a" : base;
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(st.model)}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": st.api_key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: "You turn a short voice note into calendar entries for a planner app.\n" + VOICE_RULES }] },
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: gm, data: audio } }, { text: ctx + "\nListen to the voice note and answer with the JSON." }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 } }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message ?? `Gemini error ${r.status}`);
    return firstJson((j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
  }
  if (st.provider === "openai") {
    const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
    const ext = base.includes("webm") ? "webm" : base.includes("ogg") ? "ogg" : base.includes("wav") ? "wav" : "m4a";
    let text = "";
    for (const model of ["gpt-4o-mini-transcribe", "whisper-1"]) {
      const fd = new FormData();
      fd.append("file", new Blob([bytes], { type: base }), `note.${ext}`);
      fd.append("model", model);
      const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${st.api_key}` }, body: fd });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { text = j.text ?? ""; break; }
      if (model === "whisper-1") throw new Error(j?.error?.message ?? `OpenAI error ${r.status}`);
    }
    if (!text.trim()) return { transcript: "", add: [], remove: [], day_off: [] };
    const out = firstJson(await callAI("openai", st.model, st.api_key, "You turn a short voice note into calendar actions for a planner app.\n" + VOICE_RULES, `${ctx}\nVoice note: ${text.slice(0, 1500)}`, 1500));
    return { ...out, transcript: text, add: out.add ?? out.entries ?? [], remove: out.remove ?? [], day_off: out.day_off ?? [], ideas: out.ideas ?? [] };
  }
  throw new Error("Voice needs a Gemini or ChatGPT key. Change it in Settings, AI, or use the keyboard microphone.");
}

/* The same understanding for typed or dictated text (any AI provider). */
async function textActions(uid: string, text: string, today?: string, now?: string) {
  const st = await aiSettings(uid);
  const tz = await tzOf(uid), lp = localParts(tz);
  const t = today && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : lp.date;
  const n = now && /^\d{2}:\d{2}$/.test(now) ? now : `${String(lp.hour).padStart(2, "0")}:00`;
  const ctx = await calendarContext(uid, t, n);
  const out = firstJson(await callAI(st.provider, st.model, st.api_key, "You turn one short request into calendar actions for a planner app.\n" + VOICE_RULES, `${ctx}\nRequest: ${String(text).slice(0, 400)}`, 1500));
  return { ...out, transcript: String(text).slice(0, 400), add: out.add ?? out.entries ?? [], remove: out.remove ?? [], day_off: out.day_off ?? [], ideas: out.ideas ?? [] };
}
/* The Home Screen voice button: understand the dictated text and change the calendar straight away. */
function hmPlus(hm: string, mins: number) { const [h, m] = hm.split(":").map(Number); const x = (h * 60 + m + mins) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; }
async function lifeDoc(uid: string, name: string, fallback: any) {
  try { const [r] = await sql`select json from public.life_docs where user_id = ${uid} and name = ${name}`; return r ? JSON.parse(r.json) : fallback; } catch { return fallback; }
}
async function saveLifeDoc(uid: string, name: string, value: any) {
  await sql`insert into public.life_docs (user_id, name, json) values (${uid}, ${name}, ${JSON.stringify(value)})
    on conflict (user_id, name) do update set json = excluded.json, updated_at = now()`;
}
async function applyActions(uid: string, out: any) {
  const cals = (await sql`select id, name, short_name, billing, kind from public.calendars where user_id = ${uid} and not archived order by sort`) as any[];
  const msgs: string[] = [], asks: string[] = [];
  const ideas = (Array.isArray(out.ideas) ? out.ideas : []).filter((x: any) => typeof x === "string" && x.trim().length > 2).slice(0, 5);
  if (ideas.length) {
    const cur = await lifeDoc(uid, "ideas", []);
    const list = Array.isArray(cur) ? cur : [];
    for (const x of ideas) { list.unshift({ id: "i" + crypto.randomUUID().slice(0, 8), text: String(x).trim().slice(0, 400), at: new Date().toISOString(), src: "voice" }); msgs.push(`Saved idea: ${String(x).trim().slice(0, 80)}`); }
    await saveLifeDoc(uid, "ideas", list);
  }
  for (const e of (Array.isArray(out.add) ? out.add : []).slice(0, 10)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e?.date || "") || !e.title) continue;
    const kind = ["sleep", "shift", "university", "work", "meeting", "call", "personal", "post", "other"].includes(e.kind) ? e.kind : "other";
    const nm = String(e.calendar || "").toLowerCase();
    const cal = cals.find((c) => c.name.toLowerCase() === nm || (c.short_name || "").toLowerCase() === nm)
      || cals.find((c) => nm && (c.name.toLowerCase().includes(nm) || nm.includes(c.name.toLowerCase()) || (c.short_name && nm.includes(c.short_name.toLowerCase()))))
      || cals.find((c) => c.billing === "personal") || cals[0];
    if (!cal) continue;
    const st = /^\d{2}:\d{2}$/.test(e.start || "") ? e.start : null;
    const en = /^\d{2}:\d{2}$/.test(e.end || "") ? e.end : (st ? hmPlus(st, kind === "call" ? 30 : 60) : null);
    const rep = ["daily", "weekly"].includes(e.repeat) ? e.repeat : "none";
    const days = rep === "weekly" ? (Array.isArray(e.repeat_days) && e.repeat_days.length ? e.repeat_days.filter((x: any) => Number.isInteger(x) && x >= 0 && x <= 6) : [new Date(e.date + "T12:00:00Z").getUTCDay()]) : [];
    await sql`insert into public.events (user_id, calendar_id, title, kind, date, start_time, end_time, repeat, repeat_days, source)
      values (${uid}, ${cal.id}, ${String(e.title).slice(0, 140)}, ${kind}, ${e.date}, ${kind === "post" ? null : st}, ${kind === "post" ? null : en}, ${rep}, ${days}, 'voice')`;
    msgs.push(`Added ${e.title} on ${e.date}${st ? " at " + st : ""}`);
  }
  const wants = [...(Array.isArray(out.remove) ? out.remove : []).map((r: any) => ({ what: String(r?.what || ""), date: r?.date })),
    ...(Array.isArray(out.day_off) ? out.day_off : []).map((d: any) => ({ what: "", date: d }))].slice(0, 10);
  for (const r of wants) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || "")) continue;
    const ctx = await contextFor(uid, r.date, true);
    const w = r.what.toLowerCase().trim();
    const hits = (ctx.occs as any[]).filter((o) => o.date === r.date && !o.allDay && o.kind !== "sleep" && o.kind !== "prayer" && !o.cal.archived)
      .filter((o) => { if (!w) return true; const t = o.ev.title.toLowerCase();
        return t.includes(w) || w.includes(t) || (/class|uni|lecture/.test(w) && o.kind === "university") || (/meeting|call/.test(w) && (o.kind === "meeting" || o.kind === "call")) || (/shift/.test(w) && o.kind === "shift") || w.split(/\s+/).some((x: string) => x.length > 3 && t.includes(x)); });
    if (!hits.length && w) msgs.push(`Found nothing called "${r.what}" on ${r.date}`);
    for (const o of hits) {
      if (o.kind === "meeting" || o.kind === "call" || o.kind === "shift") { asks.push(`${o.ev.title} (${r.date})`); continue; }
      if (o.ev.repeat && o.ev.repeat !== "none") await sql`update public.events set skip_dates = array_append(skip_dates, ${r.date}::date), updated_at = now() where id = ${o.ev.id} and user_id = ${uid} and not (skip_dates @> array[${r.date}::date])`;
      else await sql`delete from public.events where id = ${o.ev.id} and user_id = ${uid}`;
      msgs.push(`Removed ${o.ev.title} on ${r.date}`);
    }
  }
  const other = ["move", "push", "posts_done", "paid", "done", "remind", "note", "sleep"].filter((k) => Array.isArray(out[k]) && out[k].length);
  if (out.undo) other.push("undo"); if (out.ask) other.push("questions"); if (out.find_time) other.push("finding time");
  let message = msgs.length ? msgs.join(". ") : (other.length ? "" : "I heard you, but found nothing to change.");
  if (other.length) message += `${message ? ". " : ""}Open WhatsWork's mic for ${other.join(", ")}.`;
  if (asks.length) message += `. Left alone (important): ${asks.join(", ")}. Open WhatsWork to remove these.`;
  return { ok: true, message, heard: out.transcript || "" };
}

// ---------- HEALTH (from the iPhone Shortcut) ----------
async function sha256hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function tzOf(uid: string) {
  try { const [p] = await sql`select tz from public.profiles where id = ${uid}`; return p?.tz || "Asia/Karachi"; } catch { return "Asia/Karachi"; }
}
function localDateOf(iso: string, tz: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  return f.format(new Date(iso));
}
/* Shortcuts can send dates in many shapes: ISO 8601, "31 Oct 2026 at 6:00 AM", or a list of them (one per sleep sample).
   A time with no offset is read as the owner's local time. */
function tzOffsetMin(tz: string, at: Date) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at.getTime() / 60000) * 60000) / 60000;
}
function parseOne(v: string, tz: string): number | null {
  let t = v.trim().replace(/\u202f|\u00a0/g, " ").replace(/ at /i, " ");
  if (!t) return null;
  t = t.replace(/^(\d{4}-\d{2}-\d{2}) (\d{1,2}:\d{2})/, "$1T$2");
  const hasZone = /(Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(t);
  let ms = Date.parse(hasZone ? t : t + (/T/.test(t) ? "Z" : " UTC"));
  if (isNaN(ms)) return null;
  if (!hasZone) ms -= tzOffsetMin(tz, new Date(ms)) * 60000;
  return ms;
}
function parseAll(v: unknown, tz: string): number[] {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/\n|;/) : [];
  return list.map((x) => (typeof x === "string" ? parseOne(x, tz) : null)).filter((x): x is number => x != null);
}
function parseWhen(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const ms = parseOne(v, "UTC");
  return ms == null ? null : new Date(ms).toISOString();
}
async function healthFromShortcut(token: string, body: any) {
  const hash = await sha256hex(token.trim());
  const [row] = await sql`select user_id from private.health_tokens where token_hash = ${hash}`;
  if (!row) return { ok: false, error: "This Shortcut's key isn't recognised. Make a new key in WhatsWork (My week, Sleep buttons)." };
  const uid = row.user_id, tz = await tzOf(uid);
  /* button mode: "Going to sleep" then "Woke up" (no Apple Watch needed) */
  if (body.event === "sleep") {
    await sql`insert into private.app_config (key, value) values (${"sleepstart:" + uid}, ${new Date().toISOString()}) on conflict (key) do update set value = excluded.value`;
    await sql`update private.health_tokens set last_used = now() where user_id = ${uid}`;
    return { ok: true, message: "Good night. Tap Woke up when you get up." };
  }
  if (body.event === "wake") {
    const [st] = await sql`select value from private.app_config where key = ${"sleepstart:" + uid}`;
    if (!st) return { ok: false, error: "I don't have a sleep start. Tap Going to sleep before you sleep next time." };
    const mins = Math.round((Date.now() - Date.parse(st.value)) / 60000);
    await sql`delete from private.app_config where key = ${"sleepstart:" + uid}`;
    if (mins < 30 || mins > 18 * 60) return { ok: false, error: `That was ${Math.round(mins / 6) / 10} hours, which doesn't look like one sleep, so I didn't save it.` };
    body = { sleep_start: st.value, sleep_end: new Date().toISOString() };
  }
  const starts = parseAll(body.sleep_start, tz), ends = parseAll(body.sleep_end, tz);
  const start = starts.length ? new Date(Math.min(...starts)).toISOString() : null, end = ends.length ? new Date(Math.max(...ends)).toISOString() : null;
  const asleep = Number.isFinite(+body.asleep_minutes) && body.asleep_minutes !== "" && body.asleep_minutes != null ? Math.round(+body.asleep_minutes) : null;
  const screen = Number.isFinite(+body.screen_minutes) && body.screen_minutes !== "" && body.screen_minutes != null ? Math.round(+body.screen_minutes) : null;
  if (!end && asleep == null && screen == null) return { ok: false, error: "No sleep found. Use the Going to sleep and Woke up buttons." };
  if (start && end) {
    const mins = (Date.parse(end) - Date.parse(start)) / 60000;
    if (mins <= 0 || mins > 20 * 60) return { ok: false, error: "The sleep times look wrong (start must be before end, under 20 hours)." };
  }
  const date = end ? localDateOf(end, tz) : (typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : localParts(tz).date);
  await sql`insert into public.health_days (user_id, date, sleep_start, sleep_end, asleep_minutes, screen_minutes, source, updated_at)
    values (${uid}, ${date}, ${start}, ${end}, ${asleep != null ? Math.max(0, Math.min(1440, asleep)) : null}, ${screen != null ? Math.max(0, Math.min(1440, screen)) : null}, 'shortcut', now())
    on conflict (user_id, date) do update set
      sleep_start = coalesce(excluded.sleep_start, public.health_days.sleep_start), sleep_end = coalesce(excluded.sleep_end, public.health_days.sleep_end),
      asleep_minutes = coalesce(excluded.asleep_minutes, public.health_days.asleep_minutes), screen_minutes = coalesce(excluded.screen_minutes, public.health_days.screen_minutes),
      source = 'shortcut', updated_at = now()`;
  await sql`update private.health_tokens set last_used = now() where user_id = ${uid}`;
  const W = WWCore as any;
  const mins = asleep ?? (start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60000) : null);
  return { ok: true, date, slept: mins != null ? W.fmtDur(mins) : null, message: mins != null ? `Saved: you slept ${W.fmtDur(mins)}` : "Saved" };
}

// ---------- REVIEWS ----------
const REVIEW_SYSTEM = `You write a short weekly review for one person's planner app. Use ONLY the facts given; never invent events, people or numbers.
Prayers are short 15-minute breaks inside the day. They never clash with anything and are never a problem: never mention prayers, prayer times or prayer overlaps at all.
If upcoming_special_days lists a major day that suits his colleges or clients, you may add ONE tip about preparing a post for it.
Write in plain, friendly English with short sentences. Be concrete: name the day, time, calendar and what to do.
Answer ONLY with JSON: {"title": string (at most 8 words), "summary": string (one sentence), "items": [{"type": "warning" | "tip" | "win", "text": string (one or two sentences)}]}
Give 3 to 6 items, most urgent first: clashes and short sleep first, then posts that aren't scheduled, then unpaid hours (name them and how many hours), then sleep and screen time, then one thing that went well if there is one.`;

async function reviewInput(uid: string, today: string) {
  const W = WWCore as any;
  const ctx = await contextFor(uid, today, await exists("public.calendars"));
  const events = (await exists("public.events")) ? await sql`select id, calendar_id, title, kind, to_char(date,'YYYY-MM-DD') as date,
      to_char(start_time,'HH24:MI') as start_time, to_char(end_time,'HH24:MI') as end_time, repeat, repeat_days,
      to_char(repeat_until,'YYYY-MM-DD') as repeat_until, (select array_agg(to_char(x,'YYYY-MM-DD')) from unnest(skip_dates) x) as skip_dates
      from public.events where user_id = ${uid} and kind <> 'prayer'` : [];
  const health = await sql`select to_char(date,'YYYY-MM-DD') as date, sleep_start, sleep_end, asleep_minutes from public.health_days where user_id = ${uid} and date >= ${W.addDays(today, -14)}::date`;
  const screen = await sql`select to_char(week_start,'YYYY-MM-DD') as week_start, screen_avg_minutes from public.health_weeks where user_id = ${uid} and screen_avg_minutes is not null order by week_start desc limit 6`;
  return { today, calendars: ctx.calendars, events, planner: ctx.planner, tracks: ctx.tracks, postStatus: ctx.postStatus,
    health: (health as any[]).map((h) => ({ ...h, sleep_start: h.sleep_start ? new Date(h.sleep_start).toISOString() : null, sleep_end: h.sleep_end ? new Date(h.sleep_end).toISOString() : null })),
    screen };
}
function cleanItems(items: any): { type: string; text: string }[] {
  if (!Array.isArray(items)) return [];
  return items.filter((i) => i && typeof i.text === "string" && i.text.trim())
    .map((i) => ({ type: ["warning", "tip", "win"].includes(i.type) ? i.type : "tip", text: String(i.text).trim().slice(0, 400) })).slice(0, 8);
}
async function writeReview(uid: string, kind: "weekly" | "on_demand") {
  const W = WWCore as any;
  const tz = await tzOf(uid), today = localParts(tz).date;
  const base = W.buildReview(await reviewInput(uid, today));
  let row = { title: base.title, summary: base.summary, items: base.items, source: "rules", model: null as string | null, note: "" };
  try {
    const st = await aiSettings(uid);
    const Wc = WWCore as any; const specials: any[] = [];
    for (let i = 0; i < 14; i++) { const d = Wc.addDays(today, i); for (const it of (Wc.worldDaysOn ? Wc.worldDaysOn(d) : [])) specials.push({ date: d, title: it.title, major: it.size === "major" }); }
    const out = firstJson(await callAI(st.provider, st.model, st.api_key, REVIEW_SYSTEM,
      `Facts:\n${JSON.stringify({ ...base.facts, upcoming_special_days: specials.slice(0, 20) })}\n\nPoints found by simple rules (use them, improve the wording, add anything they missed):\n${base.items.map((i: any) => "- " + i.text).join("\n")}`, 1200));
    const items = cleanItems(out.items);
    if (items.length) row = { title: String(out.title || base.title).slice(0, 120), summary: String(out.summary || base.summary).slice(0, 600), items, source: "ai", model: `${st.provider}: ${st.model}`, note: "" };
  } catch (e: any) { row.note = String(e?.message ?? e); }
  try {
    const goals = await lifeDoc(uid, "goals", []);
    if (Array.isArray(goals) && goals.length) {
      const wk = W.addDays(today, -((W.weekday(W.dnum(today)) + 6) % 7));
      const moved = goals.filter((g: any) => g.moved === wk).length;
      row.items = [...row.items, { type: moved ? "win" : "tip", text: `Goals: did anything move this week? ${moved} of ${goals.length} ticked. Open My week, Goals, and tick the ones you took a step on.` }];
    }
  } catch { /* no goals yet */ }
  const [saved] = await sql`insert into public.reviews (user_id, period_start, period_end, kind, source, model, title, summary, items)
    values (${uid}, ${base.period_start}, ${base.period_end}, ${kind}, ${row.source}, ${row.model}, ${row.title}, ${row.summary}, ${sql.json(row.items)})
    returning id, title, summary, items, source, created_at`;
  return { review: saved, aiNote: row.source === "rules" ? row.note : "" };
}
/* Sunday between 7 and 11 pm local: one review a week, then a notification. */
async function weeklyReviews() {
  if (!(await exists("public.reviews"))) return 0;
  const W = WWCore as any;
  const users = await sql`select distinct user_id as id from public.calendars`;
  let n = 0;
  for (const u of users as any[]) {
    try {
      const tz = await tzOf(u.id), { date, hour } = localParts(tz);
      if (W.weekday(W.dnum(date)) !== 0 || hour < 19 || hour >= 23) continue;
      const key = `review:week:${u.id}`;
      const [prev] = await sql`select value from private.app_config where key = ${key}`;
      if (prev?.value === date) continue;
      await sql`insert into private.app_config (key, value) values (${key}, ${date}) on conflict (key) do update set value = excluded.value`;
      const { review } = await writeReview(u.id, "weekly");
      if (!(await notifyPrefs(u.id)).review.on) { n++; continue; }
      const first = (review.items || [])[0]?.text || review.summary || "";
      await pushTo([u.id], { title: "📝 Your weekly review is ready", body: first.slice(0, 180), tag: "review", url: "./?review=1" });
      n++;
    } catch (e) { console.error("weekly review", u.id, e); }
  }
  return n;
}


// ---------- DESIGNER PORTAL (designer.html, with the link's key) ----------
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
async function designerUser(key: string) {
  if (typeof key !== "string" || !/^wd_[0-9a-f]{48}$/.test(key)) return null;
  const [row] = await sql`select user_id, designer_name from private.designer_tokens where token_hash = ${await sha256hex(key)}`;
  if (!row) return null;
  await sql`update private.designer_tokens set last_used = now() where user_id = ${row.user_id}`;
  return row;
}
async function storageFetch(path: string, body: unknown) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1${path}`, { method: "POST", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.message ?? j?.error ?? `Storage error ${r.status}`);
  return j;
}
async function signedUrls(paths: string[]) {
  if (!paths.length) return {};
  const j = await storageFetch(`/object/sign/designs`, { expiresIn: 3600, paths });
  const out: Record<string, string> = {};
  /* encode spaces etc. in file names so every phone loads the picture */
  for (const x of j as any[]) if (x.signedURL) { const [pth, q] = String(x.signedURL).split("?"); out[x.path] = `${SUPABASE_URL}/storage/v1${encodeURI(decodeURI(pth))}${q ? "?" + q : ""}`; }
  return out;
}
async function designerList(uid: string, days: number) {
  const W = WWCore as any;
  const tz = await tzOf(uid), today = localParts(tz).date;
  const docs = await sql`select name, json from public.planner_docs where user_id = ${uid}`;
  let planner: any = null; const tracks: Record<string, any> = {};
  for (const d of docs as any[]) { try { const j = JSON.parse(d.json); if (d.name === "main") planner = normaliseState(j); else tracks[d.name.slice(6)] = j; } catch { /* skip */ } }
  if (!planner) return { today, posts: [] };
  const from = W.addDays(today, -3), to = W.addDays(today, Math.max(7, Math.min(60, days || 30)));
  const files = await sql`select id, item_key, name, mime, size, path, note, uploaded_by, created_at from public.post_files where user_id = ${uid} and post_date between ${from}::date and ${to}::date order by created_at`;
  const urls = await signedUrls((files as any[]).map((f) => f.path));
  const byKey: Record<string, any[]> = {};
  for (const f of files as any[]) (byKey[f.item_key] ??= []).push({ id: f.id, name: f.name, mime: f.mime, size: Number(f.size), note: f.note, by: f.uploaded_by, url: urls[f.path] || null });
  const posts: any[] = [];
  for (let d = from; d <= to; d = W.addDays(d, 1)) {
    for (const it of (itemsOn(d, planner, "both", null) as any[]).filter((x: any) => !W.relevantDay || W.relevantDay(x))) {
      /* a day both colleges post about is two separate posts, one per college */
      for (const col of (it.college === "both" ? ["superior", "law"] : [it.college])) {
        const key = W.postKey(it, col, d), tr = W.postTrack(tracks, it, col, d);
        posts.push({ key, date: d, title: it.title, college: col, collegeName: (COLLEGES as any)[col]?.name ?? "", cat: it.cat, size: it.size, weekly: !!it.weekly, birthday: it.kind === "birthday",
          status: { sent: !!tr.q, made: !!tr.m, scheduled: !!tr.s }, files: [...(byKey[key] || []), ...(it.college === "both" ? byKey[it.id + "@" + d] || [] : [])] });
      }
    }
  }
  return { today, posts };
}
async function setTrack(uid: string, key: string, date: string, patch: Record<string, boolean>) {
  const name = "track-" + date.slice(0, 7);
  const [doc] = await sql`select json from public.planner_docs where user_id = ${uid} and name = ${name}`;
  let map: any = {}; try { map = doc ? JSON.parse(doc.json) : {}; } catch { map = {}; }
  const sp = key.match(/^(.+)~(superior|law)@(\d{4}-\d{2}-\d{2})$/);
  if (sp && map[sp[1] + "@" + sp[3]]) {   /* split an old shared status into the two colleges first */
    const old = map[sp[1] + "@" + sp[3]];
    for (const c of ["superior", "law"]) { const k = sp[1] + "~" + c + "@" + sp[3]; if (!map[k]) map[k] = { ...old }; }
    delete map[sp[1] + "@" + sp[3]];
  }
  const cur = map[key] || {};
  for (const [f, v] of Object.entries(patch)) { if (v) cur[f] = 1; else delete cur[f]; }
  if (Object.keys(cur).length) map[key] = cur; else delete map[key];
  const json = JSON.stringify(map);
  const [ex] = await sql`select 1 from public.planner_docs where user_id = ${uid} and name = ${name}`;
  if (ex) await sql`update public.planner_docs set json = ${json}, v = coalesce(v, 0) + 1 where user_id = ${uid} and name = ${name}`;
  else await sql`insert into public.planner_docs (user_id, name, json) values (${uid}, ${name}, ${json})`;
}
/* uploading and removing finished designs: used by the old designer link and by the designer's Team link */
async function postFileAction(uid: string, body: any, who: string, action: string) {
  const key = String(body.item_key || ""), date = String(body.date || "");
  if (action === "delete") {
    const [f] = await sql`delete from public.post_files where id = ${String(body.id)} and user_id = ${uid} and uploaded_by = 'designer' returning path`;
    if (f) await fetch(`${SUPABASE_URL}/storage/v1/object/designs`, { method: "DELETE", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [f.path] }) });
    return { ok: true };
  }
  if (!/^.{1,180}@\d{4}-\d{2}-\d{2}$/.test(key) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !key.endsWith("@" + date)) return { error: "Bad post" };
  if (action === "upload") {
    const name = String(body.name || "file").replace(/[^\w.\- ()]+/g, "_").slice(-120);
    if ((Number(body.size) || 0) > 50 * 1024 * 1024) return { error: "Files can be up to 50 MB." };
    const path = `${uid}/${date}/${crypto.randomUUID().slice(0, 8)}-${name}`;
    const j = await storageFetch(`/object/upload/sign/designs/${path.split("/").map(encodeURIComponent).join("/")}`, {});
    return { path, uploadUrl: `${SUPABASE_URL}/storage/v1${j.url}` };
  }
  if (action === "saved") {
    const path = String(body.path || "");
    if (!path.startsWith(uid + "/" + date + "/")) return { error: "Bad file" };
    await sql`insert into public.post_files (user_id, item_key, post_date, title, path, name, mime, size, uploaded_by, note)
      values (${uid}, ${key}, ${date}, ${String(body.title || "").slice(0, 200)}, ${path}, ${String(body.name || "file").slice(0, 200)}, ${String(body.mime || "").slice(0, 100)}, ${Number(body.size) || 0}, 'designer', ${body.note ? String(body.note).slice(0, 1000) : null})
      on conflict (path) do nothing`;
    await setTrack(uid, key, date, { q: true, m: true });
    if (/^image\//.test(String(body.mime || ""))) bg(captionPost(uid, key, date, { title: String(body.title || "") }));
    await pushTo([uid], { title: `🎨 ${who ? who + " made" : "New design"}: ${String(body.title || "a post").slice(0, 70)}`, body: `It's ready. Schedule the post for ${date}.`, tag: "design-" + key, url: `./?d=${date}` });
    return { ok: true };
  }
  return { error: "unknown action" };
}
async function designer(body: any) {
  const who = await designerUser(body.key);
  if (!who) return { error: "This link doesn't work any more. Ask for a new one." };
  const uid = who.user_id;
  if (body.action === "designer_list") return { designer: who.designer_name || "", ...(await designerList(uid, body.days)) };
  const key = String(body.item_key || ""), date = String(body.date || "");
  if (!/^.{1,180}@\d{4}-\d{2}-\d{2}$/.test(key) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !key.endsWith("@" + date)) return { error: "Bad post" };
  if (body.action === "designer_upload") {
    const name = String(body.name || "file").replace(/[^\w.\- ()]+/g, "_").slice(-120);
    const size = Number(body.size) || 0;
    if (size > 50 * 1024 * 1024) return { error: "Files can be up to 50 MB." };
    const path = `${uid}/${date}/${crypto.randomUUID().slice(0, 8)}-${name}`;
    const j = await storageFetch(`/object/upload/sign/designs/${path.split("/").map(encodeURIComponent).join("/")}`, {});
    return { path, uploadUrl: `${SUPABASE_URL}/storage/v1${j.url}` };
  }
  if (body.action === "designer_saved") {
    const path = String(body.path || "");
    if (!path.startsWith(uid + "/" + date + "/")) return { error: "Bad file" };
    await sql`insert into public.post_files (user_id, item_key, post_date, title, path, name, mime, size, uploaded_by, note)
      values (${uid}, ${key}, ${date}, ${String(body.title || "").slice(0, 200)}, ${path}, ${String(body.name || "file").slice(0, 200)}, ${String(body.mime || "").slice(0, 100)}, ${Number(body.size) || 0}, 'designer', ${body.note ? String(body.note).slice(0, 1000) : null})
      on conflict (path) do nothing`;
    await setTrack(uid, key, date, { q: true, m: true });
    if (/^image\//.test(String(body.mime || ""))) bg(captionPost(uid, key, date, { title: String(body.title || "") }));
    await pushTo([uid], { title: "🎨 New design uploaded", body: `${String(body.title || "A post").slice(0, 80)} · for ${date}`, tag: "design-" + key, url: `./?d=${date}` });
    return { ok: true };
  }
  if (body.action === "designer_note") {
    await setTrack(uid, key, date, { q: true });
    return { ok: true };
  }
  if (body.action === "designer_delete") {
    const [f] = await sql`delete from public.post_files where id = ${String(body.id)} and user_id = ${uid} and uploaded_by = 'designer' returning path`;
    if (f) await fetch(`${SUPABASE_URL}/storage/v1/object/designs`, { method: "DELETE", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [f.path] }) });
    return { ok: true };
  }
  return { error: "unknown action" };
}

// ---------- TEAM (team.html: one private link per person, to see their work and mark it) ----------
async function teamPerson(key: string) {
  if (typeof key !== "string" || !/^wt_[0-9a-f]{48}$/.test(key)) return null;
  const [p] = await sql`select id, user_id, name, role, role_label from public.team_people where token_hash = ${await sha256hex(key)}`;
  if (!p) return null;
  await sql`update public.team_people set last_seen = now() where id = ${p.id}`;
  return p;
}
/* one person's finished work, all time: jobs marked done, and for the designer every post he made */
async function teamHistory(uid: string, p: { id: string; role: string }) {
  const W = WWCore as any;
  const jobs = await sql`select id, title, client, brief, refs, due, done_at, updated_at from public.team_jobs
    where user_id = ${uid} and person_id = ${p.id} and status = 'done' order by coalesce(done_at, updated_at) desc limit 1000`;
  const posts: any[] = [];
  if (p.role === "designer") {
    const docs = await sql`select name, json from public.planner_docs where user_id = ${uid}`;
    let planner: any = null; const tracks: Record<string, any> = {};
    for (const d of docs as any[]) { try { const j = JSON.parse(d.json); if (d.name === "main") planner = normaliseState(j); else if (d.name.startsWith("track-")) tracks[d.name.slice(6)] = j; } catch { /* skip */ } }
    const files = await sql`select id, item_key, post_date, title, name, mime, path, created_at from public.post_files where user_id = ${uid} and uploaded_by = 'designer' order by created_at desc limit 600`;
    const urls = await signedUrls((files as any[]).slice(0, 300).map((f) => f.path));
    const byKey: Record<string, any[]> = {};
    for (const f of files as any[]) (byKey[f.item_key] ??= []).push({ id: f.id, name: f.name, mime: f.mime, url: urls[f.path] || null, at: f.created_at });
    /* every day that has a post sent to him and then made or scheduled, or a design he uploaded */
    const days = new Set<string>();
    for (const m of Object.values(tracks)) for (const [k, v] of Object.entries(m || {})) { const t = v as any; if (t && t.q && (t.m || t.s)) { const d = k.split("@").pop()!; if (/^\d{4}-\d{2}-\d{2}$/.test(d)) days.add(d); } }
    for (const f of files as any[]) days.add(String(f.post_date instanceof Date ? f.post_date.toISOString() : f.post_date).slice(0, 10));
    const used = new Set<string>();
    for (const d of [...days].sort().reverse()) {
      const items = planner ? (itemsOn(d, planner, "both", null) as any[]) : [];
      for (const it of items) for (const col of (it.college === "both" ? ["superior", "law"] : [it.college])) {
        const key = W.postKey(it, col, d), tr = W.postTrack(tracks, it, col, d), old = it.id + "@" + d;
        const fl = [...(byKey[key] || []), ...(it.college === "both" ? byKey[old] || [] : [])];
        if (!((tr.q && (tr.m || tr.s)) || fl.length)) continue;
        used.add(key); used.add(old);
        posts.push({ key, date: d, title: it.title, college: (COLLEGES as any)[col]?.name ?? "", birthday: it.kind === "birthday", scheduled: !!tr.s, files: fl });
      }
    }
    /* designs for posts that are no longer in the planner */
    const left: Record<string, any> = {};
    for (const f of files as any[]) if (!used.has(f.item_key)) {
      const d = String(f.post_date instanceof Date ? f.post_date.toISOString() : f.post_date).slice(0, 10);
      (left[f.item_key] ??= { key: f.item_key, date: d, title: f.title || "Post", college: /~law@/.test(f.item_key) ? (COLLEGES as any).law?.name : /~superior@/.test(f.item_key) ? (COLLEGES as any).superior?.name : "", files: [] }).files.push({ id: f.id, name: f.name, mime: f.mime, url: urls[f.path] || null });
    }
    posts.push(...Object.values(left));
    posts.sort((a, b) => b.date.localeCompare(a.date));
  }
  const ymd = (x: any) => x ? String(x instanceof Date ? x.toISOString() : x).slice(0, 10) : null;
  return { jobs: (jobs as any[]).map((j) => ({ id: j.id, title: j.title, client: j.client, brief: j.brief, refs: j.refs, due: ymd(j.due), done: ymd(j.done_at || j.updated_at) })), posts };
}
async function team(body: any) {
  const p = await teamPerson(body.key);
  if (!p) return { error: "This link doesn't work any more. Ask for a new one." };
  const uid = p.user_id, who = p.name || p.role_label || "Your team";
  if (body.action === "team_list") {
    const tz = await tzOf(uid), today = localParts(tz).date, W = WWCore as any;
    const jobs = await sql`select id, title, client, brief, refs, due, priority, status, done_at, updated_at from public.team_jobs
      where user_id = ${uid} and person_id = ${p.id} and (status <> 'done' or done_at > now() - interval '14 days')
      order by (status = 'done'), (priority = 'urgent') desc, due nulls last, created_at`;
    let posts: any[] = [];
    if (p.role === "designer") {
      /* only the posts Ateeb assigned (sent to the designer), until they're scheduled */
      const d = await designerList(uid, 60);
      /* a post whose day has passed drops off his list on its own */
      posts = (d.posts || []).filter((x: any) => x.status.sent && !x.status.scheduled && x.date >= today).map((x: any) => ({
        key: x.key, date: x.date, title: x.title, college: x.collegeName, size: x.size, birthday: x.birthday,
        status: x.status.made ? "done" : "todo", files: (x.files || []).map((f: any) => ({ id: f.id, name: f.name, mime: f.mime, url: f.url, by: f.by })) }));
    }
    return { name: who, role: p.role, role_label: p.role_label || "", today, jobs: (jobs as any[]).map((j) => ({ ...j, due: j.due ? String(j.due instanceof Date ? j.due.toISOString() : j.due).slice(0, 10) : null })), posts };
  }
  if (body.action === "team_history") return { name: who, role: p.role, today: localParts(await tzOf(uid)).date, ...(await teamHistory(uid, p)) };
  if (body.action === "team_upload" || body.action === "team_saved" || body.action === "team_delete") {
    if (p.role !== "designer") return { error: "Only the designer can upload designs" };
    return await postFileAction(uid, body, p.name || "", body.action.slice(5));
  }
  if (body.action === "team_status") {
    const st = String(body.status || "");
    if (!["todo", "doing", "done"].includes(st)) return { error: "Bad status" };
    let title = "";
    if (body.job) {
      const [j] = await sql`update public.team_jobs set status = ${st}, done_at = ${st === "done" ? new Date().toISOString() : null}, updated_at = now()
        where id = ${String(body.job)} and person_id = ${p.id} and user_id = ${uid} returning title`;
      if (!j) return { error: "That job isn't yours any more." };
      title = j.title;
    } else if (p.role === "designer") {
      const key = String(body.item_key || ""), date = String(body.date || "");
      if (!/^.{1,180}@\d{4}-\d{2}-\d{2}$/.test(key) || !key.endsWith("@" + date)) return { error: "Bad post" };
      await setTrack(uid, key, date, st === "done" ? { q: true, m: true } : st === "doing" ? { q: true, m: false } : { q: false, m: false });
      title = String(body.title || "A post").slice(0, 100) + " post";
    } else return { error: "Bad request" };
    if (st !== "todo") await pushTo([uid], { title: st === "done" ? `✅ ${who} finished` : `🎬 ${who} started`, body: title, tag: "team-" + (body.job || body.item_key), url: "./?team=1" });
    return { ok: true };
  }
  return { error: "unknown action" };
}

// ---------- AUTH ----------
async function signedInUser(req: Request): Promise<string | null> {
  const auth = req.headers.get("Authorization");
  const apikey = req.headers.get("apikey");
  if (!auth || !apikey) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u?.id) return null;
  // the app is owner-only: any other account is treated as signed out
  const [o] = await sql`select 1 from private.app_owner where user_id = ${u.id}`;
  return o ? u.id : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const c = await config();
    const secret = req.headers.get("x-worker-secret");
    const healthToken = req.headers.get("x-health-token");
    if (healthToken) {
      if (body.action === "voice_text") {
        const [row] = await sql`select user_id from private.health_tokens where token_hash = ${await sha256hex(healthToken.trim())}`;
        if (!row) return json({ ok: false, message: "This key isn't recognised. Make a new key in WhatsWork (My week, Sleep buttons)." }, 400);
        if (typeof body.text !== "string" || body.text.trim().length < 2) return json({ ok: false, message: "I didn't get any words. Try again." }, 400);
        try { return json(await applyActions(row.user_id, await textActions(row.user_id, body.text))); }
        catch (e: any) { return json({ ok: false, message: String(e?.message ?? e) }, 400); }
      }
      if (body.action === "alarms") {
        const [row] = await sql`select user_id from private.health_tokens where token_hash = ${await sha256hex(healthToken.trim())}`;
        if (!row) return json({ ok: false, error: "This Shortcut's key isn't recognised. Make a new key in WhatsWork." }, 400);
        return json(await alarmsFor(row.user_id));
      }
      const r = await healthFromShortcut(healthToken, body);
      return json(r, r.ok ? 200 : 400);
    }

    if (body.action === "widget") return json(await widgetFor(body.key));
    if (body.action === "headlines") return json(await headlines());
    if (body.action === "fin_prices") { try { return json(await finPrices(body)); } catch (e) { return json({ error: (e as Error).message }); } }
    if (body.action === "fin_search") { try { return json(await finSearch(body)); } catch (e) { return json({ error: (e as Error).message }); } }
    if (body.action === "voice_text" && typeof body.key === "string") {
      if (!/^wm_[0-9a-f]{48}$/.test(body.key.trim())) return json({ ok: false, message: "This voice button's key isn't recognised. Make a new one in WhatsWork Settings." });
      const [row] = await sql`select user_id from private.mic_tokens where token_hash = ${await sha256hex(body.key.trim())}`;
      if (!row) return json({ ok: false, message: "This voice button's key isn't recognised. Make a new one in WhatsWork Settings." });
      if (typeof body.text !== "string" || body.text.trim().length < 2) return json({ ok: false, message: "I didn't get any words. Try again." });
      await sql`update private.mic_tokens set last_used = now() where user_id = ${row.user_id}`;
      try { return json(await applyActions(row.user_id, await textActions(row.user_id, body.text))); }
      catch (e: any) { return json({ ok: false, message: String(e?.message ?? e) }); }
    }
    if (typeof body.action === "string" && body.action.startsWith("designer_")) return json(await designer(body));
    /* team links carry a key; the owner's app asks for history while signed in, handled below */
    if (typeof body.action === "string" && body.action.startsWith("team_") && !(body.action === "team_history" && !body.key)) return json(await team(body));

    if (secret && secret === c.worker_secret) {
      if (body.action === "cron") return json(await cron());
      if (body.action === "message" || body.action === "task") return json({ ok: true, ignored: "chat is off" });
      if (body.action === "preview") {
        // what a briefing would say, for checking: { uid, day, slot }
        const W = WWCore as any;
        return json(W.briefing(body.day, body.slot || "pm", await contextFor(body.uid, body.day, await exists("public.calendars"))));
      }
      return json({ error: "unknown action" }, 400);
    }

    const uid = await signedInUser(req);
    if (!uid) return json({ error: "Not signed in" }, 401);
    if (body.action === "test_push") {
      const sent = await pushTo([uid], { title: "WhatsWork", body: "Notifications are working ✅", tag: "test", url: "./" });
      return json({ sent });
    }
    if (body.action === "quick_add") {
      try { return json({ entry: await quickAdd(uid, body.text, body.today, body.now) }); }
      catch (e: any) { return json({ error: String(e?.message ?? e) }); }
    }
    if (body.action === "parse_text") {
      try { const out = await textActions(uid, body.text, body.today, body.now); return json(out); }
      catch (e: any) { return json({ error: String(e?.message ?? e) }); }
    }
    if (body.action === "voice_add") {
      try { const out = await voiceAdd(uid, body.audio, body.mime, body.today, body.now); const arr = (x: any) => Array.isArray(x) ? x.slice(0, 10) : [];
        return json({ transcript: String(out.transcript ?? "").slice(0, 2000), add: arr(out.add ?? out.entries), remove: arr(out.remove), day_off: arr(out.day_off), ideas: arr(out.ideas) }); }
      catch (e: any) { return json({ error: String(e?.message ?? e) }); }
    }
    if (body.action === "team_history") {
      const people = await sql`select id, name, role, role_label from public.team_people where user_id = ${uid} order by sort, created_at`;
      const want = body.person ? (people as any[]).filter((x) => x.id === String(body.person)) : people as any[];
      const out = [];
      for (const p of want) out.push({ person: p.id, ...(await teamHistory(uid, p)) });
      return json({ people: out });
    }
    if (body.action === "review_now") return json(await writeReview(uid, "on_demand"));
    if (body.action === "caption") {
      const key = String(body.item_key || ""), date = String(body.date || "");
      if (!/^.{1,200}$/.test(key) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "Bad post" });
      return json(await captionPost(uid, key, date, { note: body.note ? String(body.note) : undefined, college: body.college ? String(body.college) : undefined, title: body.title ? String(body.title).slice(0, 200) : undefined }));
    }
    if (body.action === "briefing_now") {
      // the app's "show me tomorrow's briefing" button
      const W = WWCore as any;
      let tz = "Asia/Karachi";
      try { const [p] = await sql`select tz from public.profiles where id = ${uid}`; if (p?.tz) tz = p.tz; } catch { /* old database */ }
      const day = W.addDays(localParts(tz).date, 1);
      const b = W.briefing(day, "pm", await contextFor(uid, day, await exists("public.calendars")));
      if (!b) return json({ sent: 0, empty: true });
      return json({ sent: await pushTo([uid], { title: b.title, body: b.body, tag: "brief-pm", url: `./?d=${day}` }) });
    }
    return json({ error: "unknown action" }, 400);
  } catch (e: any) {
    console.error(e);
    return json({ error: String(e?.message ?? e) }, 500);
  }
});

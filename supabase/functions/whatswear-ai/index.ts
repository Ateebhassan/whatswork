// WhatsWear AI: tags clothing photos, plans outfits, learns taste, packs trips, finds wardrobe gaps.
// Uses the same saved AI provider and key as WhatsWork (private.ai_settings). Owner-only.
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

async function signedInUser(req: Request): Promise<string | null> {
  const auth = req.headers.get("Authorization"), apikey = req.headers.get("apikey");
  if (!auth || !apikey) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u?.id) return null;
  const [o] = await sql`select 1 from private.app_owner where user_id = ${u.id}`;
  return o ? u.id : null;
}
async function aiSettings(uid: string) {
  const [st] = await sql`select enabled, provider, model, api_key from private.ai_settings where user_id = ${uid}`;
  if (!st?.enabled || !st.api_key || !st.model) throw new Error("AI is off. Turn it on in WhatsWork Settings (Gemini key).");
  return st;
}
function b64(bytes: Uint8Array) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function firstJson(text: string): any {
  const a = text.indexOf("{"), e = text.lastIndexOf("}");
  if (a < 0 || e < 0) throw new Error("The AI didn't answer in the expected format");
  return JSON.parse(text.slice(a, e + 1));
}

async function ask(st: any, system: string, user: string, imgs: { mime: string; data: string }[] = [], temp = 0.4): Promise<any> {
  if (st.provider === "gemini") {
    const parts: any[] = [{ text: user }, ...imgs.map((i) => ({ inline_data: { mime_type: i.mime, data: i.data } }))];
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(st.model)}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": st.api_key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: temp } }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message ?? `Gemini error ${r.status}`);
    return firstJson((j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
  }
  if (st.provider === "claude") {
    const content: any[] = [...imgs.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })), { type: "text", text: user }];
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "Content-Type": "application/json", "x-api-key": st.api_key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: st.model, max_tokens: 3000, system, messages: [{ role: "user", content }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message ?? `Claude error ${r.status}`);
    return firstJson((j.content ?? []).map((c: any) => c.text ?? "").join(""));
  }
  const base = st.provider === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1";
  const content: any[] = [{ type: "text", text: user }, ...imgs.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } }))];
  const r = await fetch(`${base}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${st.api_key}` },
    body: JSON.stringify({ model: st.model, messages: [{ role: "system", content: system }, { role: "user", content }] }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? `${st.provider} error ${r.status}`);
  return firstJson(j.choices?.[0]?.message?.content ?? "");
}

const ABOUT = `The owner is Ateeb, a 21-year-old man in Sargodha, Pakistan. He works in media/social media for two colleges (Allama Iqbal Law College and Superior College), does customer support night shifts from home, studies (BS English, LLB) and goes on hiking trips in the north. He wears western clothes (jeans, tees, shirts), shalwar kameez / kurta (Fridays, Jummah, Eid, cultural events) and formal wear (suits, blazers for meetings, conferences and big college events).`;


// Ateeb's style guide: menswear basics + Pakistani dressing, applied to every plan, trip and gap check.
const STYLE = `STYLE GUIDE (follow it):
Colour
- Build every western outfit on neutrals (navy, grey, charcoal, black, white, cream, beige, khaki, olive, brown, denim) and add at most ONE accent colour (teal, burgundy, maroon, green, mustard). Let one colour lead; don't split an outfit 50/50 between two strong colours.
- Tonal looks work: shades of one colour family (beige to brown, light to dark blue, grey to black). Never two different bright colours together. Never two patterns together; pair a pattern or graphic with plain pieces.
- Ateeb has a wheat/medium-brown skin tone: crisp white, cream, navy, olive, maroon, teal, charcoal and black look strongest on him. Avoid tops in beige/tan/camel that are close to his skin when the trousers are also beige/khaki; give them contrast (dark jeans, black, navy).
- Shoes and belt match in colour family (brown with brown, black with black). Brown leather goes with navy, khaki, grey, olive and blue jeans; black leather with black, charcoal and grey.
Western outfits
- Smart casual (college work, meetings, classes): plain knit, sweatshirt, turtleneck or shirt + dark or clean jeans or chinos + leather shoes or clean white sneakers. Graphic tees and chunky sneakers only for easy days, home and travel.
- Warmth by the DAYTIME high: 10-20C is mild, not very cold: a t-shirt or light top plus ONE simple jacket (bomber, zip-up, varsity) is right; no heavy sweater + heavy jacket + boots stack. Under ~10C: knit/sweater + warm jacket, boots fine. Warmest jackets, fur-lined boots, beanies and mufflers only for real cold (under ~8C, or mountains like Swat/Murree/Naran).\n- Shoes must suit the outfit: white/clean sneakers with jeans, tees, sweatshirts; leather dress shoes/loafers with chinos, knits, shirts and smart outfits (never with hoodies or graphic tees); boots with jeans on cold days and trips; brown shoes with navy, khaki, beige, olive, blue; black shoes with black, grey, charcoal.\n- Layering: the jacket is the darkest or most neutral piece unless it is the one accent.
- Light-wash jeans read casual; dark or black jeans read smarter. Khaki chinos are the smartest bottoms he owns.
Shalwar kameez / kurta
- Daily, Jummah, family: plain or lightly detailed kameez, nothing heavy. White, off-white, light blue, beige and grey for day; black, navy, maroon, charcoal for evenings and winter.
- Waistcoat turns it formal: it must contrast with the kameez (darker over light or light over dark), never the same shade. Safe waistcoat colours: navy, black, grey, brown; festive: maroon, bottle green, mustard. Skip the waistcoat on ordinary days.
- Shoes: Peshawari chappal or khussa for daily and Jummah in warm weather; on cold days (max under ~20C or nights under ~10C) NO chappal/khussa because socks can't be worn with them: use closed leather shoes/loafers with socks. Leather shoes also for formal events. Never sneakers with shalwar kameez. Chappal/khussa only with shalwar kameez.
- Winter over shalwar kameez: a shawl, waistcoat or a plain, smart jacket (bomber/leather/plain zip-up) in a neutral colour; avoid hoodies and graphic pieces over it.
Occasions
- Jummah: clean shalwar kameez, ideally white, light or a calm colour; chappal.
- Eid: his best/special kameez, can add a waistcoat; loafers or khussa.
- Mehndi: brighter colours are welcome (yellow, green, mustard, maroon). Baraat/Walima and evening weddings: deeper colours, waistcoat or a suit.
- Formal events, TEDx, summits, chief-guest launches, important meetings: the most formal pieces he owns (suit/blazer, or turtleneck/knit + chinos + leather shoes, or a waistcoat over a kameez). Never graphic tees, hoodies or chunky sneakers.
- Video shoots and camera days: solid colours over busy patterns, avoid pure white next to white backgrounds and tiny stripes.
- Travel/hiking: comfort and layers, sneakers or boots, warm cap for the north.`;

// ---------- TAG ----------
const TAG_SYSTEM = `You catalogue one clothing item or accessory from a photo for a men's wardrobe app.
Answer ONLY with JSON: {"name": short plain name like "Navy denim jeans" (max 5 words), "category": one of "top","bottom","shoes","socks","outerwear","scarf","accessory","eastern","formal","sports","other", "subtype": e.g. "t-shirt","polo","shirt","hoodie","sweater","jeans","chinos","trousers","shalwar kameez","kurta","waistcoat","suit","blazer","sneakers","loafers","boots","sandals","peshawari chappal","watch","cap","belt","sunglasses","muffler","jacket","coat","tracksuit", "colors": 1-3 simple colour names, main first, "pattern": "plain","striped","checked","printed","textured" etc, "style": "western"|"eastern"|"formal"|"sports", "formality": 1 (very casual) to 5 (black-tie / wedding), "warmth": 1 (summer, light) to 5 (heavy winter), "is_special": true only if it looks like a premium piece best saved for big events (wedding wear, embroidered kurta, a full suit), "notes": one short line on what it pairs well with}.
Rules: "eastern" category = shalwar kameez, kurta, waistcoat; "formal" category = suit, blazer, formal waistcoat; "outerwear" = jackets, coats, hoodies worn over; mufflers and shawls = "scarf".`;

async function tag(uid: string, ids: string[]) {
  const st = await aiSettings(uid);
  const rows = await sql`select id, photo_path from public.wear_items where user_id = ${uid} and id = any(${ids.slice(0, 6)}::uuid[])`;
  const out: any[] = [];
  for (const it of rows as any[]) {
    try {
      if (!it.photo_path) throw new Error("No photo");
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/wardrobe/${String(it.photo_path).split("/").map(encodeURIComponent).join("/")}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
      if (!r.ok) throw new Error("Couldn't read the photo");
      const mime = r.headers.get("content-type") || "image/jpeg";
      const t = await ask(st, TAG_SYSTEM, "Catalogue this item.", [{ mime, data: b64(new Uint8Array(await r.arrayBuffer())) }], 0.2);
      const cats = ["top","bottom","shoes","socks","outerwear","scarf","accessory","eastern","formal","sports","other"];
      const styles = ["western","eastern","formal","sports"];
      const cl = (n: any, d: number) => Math.max(1, Math.min(5, Math.round(Number(n) || d)));
      const row = {
        name: String(t.name || "Item").slice(0, 80), category: cats.includes(t.category) ? t.category : "other",
        subtype: t.subtype ? String(t.subtype).slice(0, 40) : null,
        colors: (Array.isArray(t.colors) ? t.colors : []).slice(0, 3).map((c: any) => String(c).toLowerCase().slice(0, 20)),
        pattern: t.pattern ? String(t.pattern).slice(0, 30) : null, style: styles.includes(t.style) ? t.style : "western",
        formality: cl(t.formality, 2), warmth: cl(t.warmth, 2), is_special: !!t.is_special, notes: t.notes ? String(t.notes).slice(0, 400) : null,
      };
      await sql`update public.wear_items set name=${row.name}, category=${row.category}, subtype=${row.subtype}, colors=${row.colors}, pattern=${row.pattern},
        style=${row.style}, formality=${row.formality}, warmth=${row.warmth}, is_special=${row.is_special}, notes=${row.notes}, tagged=true where id=${it.id}`;
      out.push({ id: it.id, ...row });
    } catch (e: any) { out.push({ id: it.id, error: String(e?.message ?? e).slice(0, 300) }); }
  }
  return { items: out };
}

// ---------- shared context ----------
async function wardrobe(uid: string, cleanOnly = true) {
  const items = await sql`select id, name, category, subtype, colors, pattern, style, formality, warmth, is_special, status, times_worn, last_worn, score, rating
    from public.wear_items where user_id = ${uid} and status <> 'retired' ${cleanOnly ? sql`and status = 'clean'` : sql``} order by category, name`;
  const key: Record<string, string> = {}, back: Record<string, string> = {};
  const lines = (items as any[]).map((it, i) => {
    const k = "i" + (i + 1); key[k] = it.id; back[it.id] = k;
    const lw = it.last_worn ? String(it.last_worn instanceof Date ? it.last_worn.toISOString().slice(0, 10) : it.last_worn).slice(0, 10) : "never";
    return `${k}: ${it.name} | ${it.category}${it.subtype ? "/" + it.subtype : ""} | ${(it.colors || []).join("+")}${it.pattern && it.pattern !== "plain" ? " " + it.pattern : ""} | ${it.style} | formal ${it.formality} | warm ${it.warmth}${it.is_special ? " | SPECIAL (save for big days)" : ""}${!cleanOnly && it.status !== "clean" ? " | " + it.status : ""} | worn ${it.times_worn}x, last ${lw}${it.score ? ` | liked ${it.score > 0 ? "+" : ""}${Math.round(it.score * 10) / 10}` : ""}${it.rating ? ` | HIS RATING ${it.rating}/5` : ""}`;
  });
  return { items: items as any[], key, back, text: lines.join("\n") };
}
async function prefs(uid: string) {
  const [p] = await sql`select * from public.wear_prefs where user_id = ${uid}`;
  const out: any = p || { taste: "", repeat_gap: 7, friday_eastern: true };
  try {
    const ns = await sql`select text, created_at from public.wear_notes where user_id = ${uid} and status <> 'skipped' order by created_at desc limit 25`;
    const lines = (ns as any[]).map((n) => `- (${String(n.created_at instanceof Date ? n.created_at.toISOString() : n.created_at).slice(0, 10)}) ${n.text}`).join("\n");
    if (lines) out.taste = `${out.taste || ""}\n\nAteeb's own notes (follow these strictly, newest wins):\n${lines}`;
  } catch { /* notes table may not exist */ }
  return out;
}
async function history(uid: string, back: Record<string, string>, names: Record<string, string>) {
  const rows = await sql`select date, occasion, item_ids, rating, feedback, status from public.wear_outfits where user_id = ${uid}
    and (rating is not null or feedback is not null or status = 'worn') order by date desc limit 40`;
  return (rows as any[]).map((r) => {
    const d = String(r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date).slice(0, 10);
    const its = (r.item_ids || []).map((id: string) => back[id] ? `${back[id]} ${names[id] || ""}` : names[id] || "?").join(", ");
    return `${d} ${r.occasion || ""}: ${its}${r.rating ? ` | STARS ${r.rating}/5` : ""}${r.feedback ? " | note: " + r.feedback : ""}${r.status === "worn" ? " | worn" : ""}`;
  }).join("\n");
}

// ---------- PLAN ----------
const PLAN_SYSTEM = `You are a sharp personal stylist planning daily outfits from the owner's actual wardrobe. ${ABOUT}
${STYLE}
Answer ONLY with JSON: {"days":[{"date":"YYYY-MM-DD","items":["i3","i12",...],"reason":"one short line why (weather + occasion)"}]}
Rules:
- Use ONLY item keys from the wardrobe list. A full outfit normally has: one top (or an eastern/formal set), one bottom (not needed with shalwar kameez sets or full suits listed as one item), shoes, and when it's cold (max under ~18C) outerwear and/or a scarf; socks with closed shoes when available; 0-2 accessories.
- Match the weather: warmth 4-5 for cold days, 1-2 for hot days (Sargodha summers reach 45C). Rain: avoid suede/light shoes.
- Match the occasion: formal/meeting/conference/summit/TEDx/ceremony days -> formality 4-5; Friday (Jummah) and Eid -> eastern (shalwar kameez/kurta) unless a formal event needs formal; normal college/work days -> smart casual (formality 2-3); home/night shift/holiday -> casual.
- Items marked SPECIAL are only for big days (events, Eid, weddings, conferences). Never use them on ordinary days.
- Don't repeat the same top within the repeat gap, and don't give the same full outfit twice in the plan. Prefer items worn less recently.
- Respect his taste notes and past likes/dislikes strongly: repeat combinations he liked, avoid ones he disliked.\n- HIS RATING x/5 is how much he likes a piece: wear 4-5 star pieces often and on trips/big days, 1-2 star pieces rarely.
- Colours must go together (neutrals with one accent, no clashing patterns).
- If something essential is missing (e.g. no shoes in the list), still plan with what exists.`;

async function plan(uid: string, days: any[]) {
  const st = await aiSettings(uid);
  const w = await wardrobe(uid, false);
  if (!w.items.length) throw new Error("Add some clothes first.");
  const names: Record<string, string> = Object.fromEntries(w.items.map((i: any) => [i.id, i.name]));
  const p = await prefs(uid);
  const hist = await history(uid, w.back, names);
  const keys = (ids: any) => (Array.isArray(ids) ? ids : []).map((id: string) => w.back[id]).filter(Boolean);
  const dayLines = days.slice(0, 8).map((d: any) => {
    const av = keys(d.avail), sg = keys(d.suggest);
    return `${d.date} (${d.weekday}): ${d.tmax != null ? `max ${Math.round(d.tmax)}C min ${Math.round(d.tmin)}C` : "weather unknown"}${d.rain ? `, rain ${d.rain}mm` : ""}${d.place ? `, in ${d.place}` : ""} | occasion: ${d.occasion || "normal day"}${d.events?.length ? " | calendar: " + d.events.slice(0, 6).join("; ") : ""}${d.big ? " | BIG DAY" : ""}${d.trip ? " | TRIP DAY" : ""}`
      + (av.length ? `\n  can use ONLY: ${av.join(",")}` : "") + (sg.length ? `\n  planner's draft: ${sg.join(",")}` : "");
  }).join("\n");
  const user = `Wardrobe:\n${w.text}\n\nTaste notes learned so far:\n${p.taste || "(none yet)"}\n\nLaundry: tops, t-shirts, sweaters, shalwar kameez and socks get dirty after ONE wear and are only washed on Sunday (back on Monday), so never use the same one twice in these days. Jeans/chinos can be worn up to 3 times, jackets many times; shoes and accessories never get dirty. Each day lists the only pieces that are clean and not being saved for a trip: use only those.\nTrips: TRIP DAYS get his best, nicest pieces (good shirts/knits, best jacket, best shoes) suited to the trip's weather; the days before a trip must not use pieces needed for the trip.\n\nRecent history (newest first):\n${hist || "(none yet)"}\n\nPlan these days (improve the planner's draft only when you can do clearly better):\n${dayLines}`;
  const out = await ask(st, PLAN_SYSTEM, user, [], 0.5);
  const allowed: Record<string, Set<string>> = Object.fromEntries(days.map((d: any) => [d.date, new Set(Array.isArray(d.avail) ? d.avail : [])]));
  const res = (Array.isArray(out.days) ? out.days : []).map((d: any) => {
    const date = String(d.date).slice(0, 10), al = allowed[date];
    return { date, item_ids: [...new Set((Array.isArray(d.items) ? d.items : []).map((k: any) => w.key[String(k).trim()]).filter((id: string) => id && (!al || !al.size || al.has(id))))], reason: d.reason ? String(d.reason).slice(0, 500) : null };
  }).filter((d: any) => d.item_ids.length);
  return { days: res };
}

// ---------- LEARN ----------
const LEARN_SYSTEM = `You keep a short, concrete style profile for one man, learned from his 1-5 star ratings of each piece (HIS RATING in the wardrobe: 5 = loves it, 4 = likes it, 3 = okay, 2 = meh, 1 = not for me) and from how he rated (STARS n/5), changed and wore his planned outfits. ${ABOUT}
Answer ONLY with JSON: {"taste": "6-12 short bullet lines starting with '- ', each a concrete preference (colours, combinations, fits, items he loves or avoids, what he likes for events/Fridays/work), max 1200 characters", "loved": ["item names he clearly likes"], "avoid": ["item names or combos he dislikes"]}
Keep anything from the old profile that is still supported; drop what new feedback contradicts. Find the patterns behind his high and low ratings (colours, eastern vs western, fits, patterns, formality) and say which combinations to mix and match more. Never invent preferences without evidence.`;

async function learn(uid: string) {
  const st = await aiSettings(uid);
  const w = await wardrobe(uid, false);
  const names: Record<string, string> = Object.fromEntries(w.items.map((i: any) => [i.id, i.name]));
  const hist = await history(uid, w.back, names);
  const [p0] = await sql`select taste from public.wear_prefs where user_id = ${uid}`;
  const p: any = p0 || { taste: "" };
  const rated = w.items.some((i: any) => i.rating);
  if (!hist && !rated) return { taste: p.taste || "" };
  const out = await ask(st, LEARN_SYSTEM, `Old profile:\n${p.taste || "(empty)"}\n\nWardrobe:\n${w.text}\n\nRated / changed / worn outfits (newest first):\n${hist || "(none yet: use his star ratings of each piece)"}`, [], 0.3);
  const taste = String(out.taste || "").slice(0, 3000);
  const likes = { loved: (out.loved || []).slice(0, 20), avoid: (out.avoid || []).slice(0, 20) };
  await sql`insert into public.wear_prefs (user_id, taste, likes, updated_at) values (${uid}, ${taste}, ${sql.json(likes)}, now())
    on conflict (user_id) do update set taste = excluded.taste, likes = excluded.likes, updated_at = now()`;
  return { taste, ...likes };
}

// ---------- TRIP ----------
const TRIP_SYSTEM = `You pack for a trip from the owner's actual wardrobe. ${ABOUT}
${STYLE}
Answer ONLY with JSON: {"pack":[{"item":"i4","why":"short"}], "outfits":[{"day":"YYYY-MM-DD","items":["i4","i9"],"note":"short"}], "to_buy":[{"title":"what to buy","reason":"why it's needed for this trip","priority":"high"|"normal"|"low"}], "tips":["max 4 short practical tips (layers, rain, altitude cold, laundry)"]}
Rules: use only item keys from the list; pack light (re-wear bottoms and outerwear); for cold/mountain trips make sure there are warm layers, a warm cap/muffler, socks and proper shoes — if missing, add them to to_buy. Don't put things he already owns in to_buy.`;

async function trip(uid: string, b: any) {
  const st = await aiSettings(uid);
  const w = await wardrobe(uid, false);
  const p = await prefs(uid);
  const wx = (b.weather || []).slice(0, 20).map((d: any) => `${d.date}: max ${Math.round(d.tmax)}C min ${Math.round(d.tmin)}C${d.rain ? ` rain ${d.rain}mm` : ""}${d.estimate ? " (estimate from last year)" : ""}`).join("\n");
  const out = await ask(st, TRIP_SYSTEM, `Trip: ${b.place}, ${b.start} to ${b.end}. Purpose: ${b.purpose || "leisure / hiking"}.\nWeather there:\n${wx || "unknown"}\n\nTaste notes:\n${p.taste || "(none)"}\n\nWardrobe (status shown if not clean — dirty items can be washed before):\n${w.text}`, [], 0.4);
  const pack = (out.pack || []).map((x: any) => ({ id: w.key[String(x.item).trim()], why: String(x.why || "").slice(0, 200) })).filter((x: any) => x.id);
  const outfits = (out.outfits || []).map((o: any) => ({ day: String(o.day).slice(0, 10), item_ids: (o.items || []).map((k: any) => w.key[String(k).trim()]).filter(Boolean), note: String(o.note || "").slice(0, 200) }));
  const to_buy = (out.to_buy || []).slice(0, 8).map((x: any) => ({ title: String(x.title).slice(0, 120), reason: String(x.reason || "").slice(0, 300), priority: ["high", "normal", "low"].includes(x.priority) ? x.priority : "normal" }));
  const packing = { pack, outfits, to_buy, tips: (out.tips || []).slice(0, 4).map((t: any) => String(t).slice(0, 200)) };
  if (b.trip_id) await sql`update public.wear_trips set packing = ${sql.json(packing)}, weather = ${sql.json(b.weather || [])} where id = ${b.trip_id} and user_id = ${uid}`;
  for (const t of to_buy) {
    const [dup] = await sql`select 1 from public.wear_shopping where user_id = ${uid} and status = 'want' and lower(title) = lower(${t.title})`;
    if (!dup) await sql`insert into public.wear_shopping (user_id, title, reason, priority, source) values (${uid}, ${t.title}, ${"For " + b.place + ": " + t.reason}, ${t.priority}, 'trip')`;
  }
  return packing;
}

// ---------- GAPS ----------
const GAPS_SYSTEM = `You review one man's whole wardrobe and say what's missing. ${ABOUT}
${STYLE}
Answer ONLY with JSON: {"to_buy":[{"title":"specific item, e.g. 'Black leather belt' or 'Charcoal wool overcoat'","reason":"the gap it fills, e.g. 'nothing warm enough for January mornings'","priority":"high"|"normal"|"low"}], "unused":["i7", ...], "summary":"one or two short lines on the wardrobe overall"}
Think about: Sargodha's hot summer (to 45C) and cold foggy winter (around 5C mornings), mountain trips, Friday/Eid eastern wear, college events and meetings (formal), daily work (smart casual), shoes for each style, socks, belts. Max 6 items in to_buy, most useful first. "unused" = items with 0-1 wears that are older than a month or not worn in 60+ days (keys only). Don't suggest buying things he already has enough of.`;

async function gaps(uid: string) {
  const st = await aiSettings(uid);
  const w = await wardrobe(uid, false);
  if (!w.items.length) throw new Error("Add your clothes first.");
  const p = await prefs(uid);
  const out = await ask(st, GAPS_SYSTEM, `Today: ${new Date().toISOString().slice(0, 10)}\nTaste notes:\n${p.taste || "(none)"}\n\nWardrobe:\n${w.text}`, [], 0.4);
  const to_buy = (out.to_buy || []).slice(0, 6).map((x: any) => ({ title: String(x.title).slice(0, 120), reason: String(x.reason || "").slice(0, 300), priority: ["high", "normal", "low"].includes(x.priority) ? x.priority : "normal" }));
  await sql`delete from public.wear_shopping where user_id = ${uid} and status = 'want' and source = 'ai'`;
  for (const t of to_buy) {
    const [dup] = await sql`select 1 from public.wear_shopping where user_id = ${uid} and status = 'want' and lower(title) = lower(${t.title})`;
    if (!dup) await sql`insert into public.wear_shopping (user_id, title, reason, priority, source) values (${uid}, ${t.title}, ${t.reason}, ${t.priority}, 'ai')`;
  }
  return { to_buy, unused: (out.unused || []).map((k: any) => w.key[String(k).trim()]).filter(Boolean), summary: String(out.summary || "").slice(0, 400) };
}


// ---------- helpers for photos ----------
async function readPhoto(path: string) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/wardrobe/${String(path).split("/").map(encodeURIComponent).join("/")}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
  if (!r.ok) throw new Error("Couldn't read a photo");
  return { mime: r.headers.get("content-type") || "image/jpeg", data: b64(new Uint8Array(await r.arrayBuffer())) };
}
async function writePhoto(path: string, bytes: Uint8Array, mime: string) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/wardrobe/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": mime, "x-upsert": "true" }, body: bytes });
  if (!r.ok) throw new Error("Couldn't save the picture: " + (await r.text()).slice(0, 200));
}

// ---------- MATCH a 3D render to an item in the closet ----------
const MATCH_SYSTEM = `You match a clean product render of one clothing item to the same item in a wardrobe list.
Answer ONLY with JSON: {"item": "i7" or null, "sure": 0-100, "what": "short name of what the render shows"}
Pick the item with the same type, colours and details (stripes, logos, wash, collar). If nothing in the list is clearly the same piece, answer null.`;
async function match(uid: string, path: string) {
  if (!String(path).startsWith(uid + "/")) throw new Error("Not your file");
  const st = await aiSettings(uid);
  const w = await wardrobe(uid, false);
  const img = await readPhoto(path);
  const out = await ask(st, MATCH_SYSTEM, `Wardrobe:\n${w.text}\n\nWhich item is this render?`, [img], 0.1);
  const id = out.item ? w.key[String(out.item).trim()] : null;
  return { id: id || null, sure: Math.max(0, Math.min(100, Number(out.sure) || 0)), what: String(out.what || "").slice(0, 80) };
}

// ---------- TRY-ON picture with the image model ----------
const IMAGE_MODELS = ["gemini-3.1-flash-image-preview", "gemini-2.5-flash-image", "gemini-2.5-flash-image-preview"];
async function tryon(uid: string, date: string) {
  const [st] = await sql`select api_key, provider from private.ai_settings where user_id = ${uid}`;
  if (!st?.api_key || st.provider !== "gemini") throw new Error("Try-on pictures need a Gemini key in WhatsWork Settings.");
  const [p] = await sql`select me_photo_path from public.wear_prefs where user_id = ${uid}`;
  const [o] = await sql`select item_ids from public.wear_outfits where user_id = ${uid} and date = ${date}`;
  if (!o?.item_ids?.length) throw new Error("No outfit saved for that day yet.");
  const its = await sql`select id, name, category, photo_path from public.wear_items where user_id = ${uid} and id = any(${o.item_ids}::uuid[])`;
  const parts: any[] = [];
  let text = "Create one photorealistic full-body fashion photo, 3:4 portrait, of ";
  if (p?.me_photo_path) { parts.push({ inline_data: await readPhoto(p.me_photo_path).then((x) => ({ mime_type: x.mime, data: x.data })) }); text += "the man in the first image (keep his exact face, skin tone, hair, beard and body) "; }
  else text += "a young South Asian man ";
  text += "standing in a clean modern studio with soft light, wearing exactly these clothes from the next images, keeping their real colours, patterns, logos and fit: ";
  text += (its as any[]).map((i, n) => `${n + 1}. ${i.name}`).join("; ") + ". Natural pose, head to shoes visible, no text.";
  for (const it of its as any[]) { if (!it.photo_path) continue; const x = await readPhoto(it.photo_path); parts.push({ inline_data: { mime_type: x.mime, data: x.data } }); }
  parts.unshift({ text });
  let lastErr = "";
  for (const model of IMAGE_MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": st.api_key },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["IMAGE", "TEXT"] } }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { lastErr = `${model}: ${j?.error?.message ?? r.status}`; if (r.status === 404 || r.status === 400) continue; if (r.status === 429 || r.status === 403) continue; continue; }
    const img = (j.candidates?.[0]?.content?.parts ?? []).find((x: any) => x.inline_data || x.inlineData);
    if (!img) { lastErr = `${model}: no picture came back`; continue; }
    const d = img.inline_data || img.inlineData;
    const bytes = Uint8Array.from(atob(d.data), (c) => c.charCodeAt(0));
    const path = `${uid}/looks/${date}-${crypto.randomUUID().slice(0, 8)}.png`;
    await writePhoto(path, bytes, d.mime_type || d.mimeType || "image/png");
    await sql`update public.wear_outfits set look_path = ${path}, updated_at = now() where user_id = ${uid} and date = ${date}`;
    return { path, model };
  }
  return { blocked: true, error: lastErr.slice(0, 400) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const uid = await signedInUser(req);
    if (!uid) return json({ error: "Not signed in" }, 401);
    try {
      if (body.action === "tag") return json(await tag(uid, Array.isArray(body.ids) ? body.ids : []));
      if (body.action === "plan") return json(await plan(uid, Array.isArray(body.days) ? body.days : []));
      if (body.action === "learn") return json(await learn(uid));
      if (body.action === "trip") return json(await trip(uid, body));
      if (body.action === "gaps") return json(await gaps(uid));
      if (body.action === "match") return json(await match(uid, String(body.path || "")));
      if (body.action === "tryon") return json(await tryon(uid, String(body.date || "").slice(0, 10)));
      return json({ error: "unknown action" }, 400);
    } catch (e: any) { return json({ error: String(e?.message ?? e).slice(0, 500) }); }
  } catch (e: any) { return json({ error: String(e?.message ?? e) }, 500); }
});

# WhatsWork

A personal life planner: separate calendars, a 24-hour day view, clashes, post briefings, hours per calendar, sleep and weekly reviews. Live at https://ateebhassan.github.io/whatswork/

## How it fits together

| Part | Where |
|---|---|
| The app (Today dashboard, Calendar day/week/month, Add with voice, Review, Settings) | `index.html` |
| College planner data lives in the app (posts, birthdays, to confirm); the old page is kept for designer sheets and backup (Settings) | `planner.html`, `planner-bridge.js` |
| Planner rules, world days, birthdays | `planner-core.js` |
| Calendars, clashes, 24-hour split, posts, briefings, hours, quick add, reviews | `ww-core.js` |
| The same two files bundled for the background worker | `core.mjs` (made by `build-worker-core.sh`) |
| Designer portal (link with a key, no account) | `designer.html` |
| Background worker: 9 am / 8 pm briefings, Sunday review, quick add with AI, sleep from the iPhone Shortcut | `supabase/functions/whatswork-worker/index.ts` |
| Database setup, in order | `schema.sql`, `schema-v2.sql`, `schema-v3-planner.sql`, `schema-v4-calendars.sql`, `schema-v5-health-reviews.sql`, `schema-v6-designer-notify.sql`, `schema-v7-team.sql`, `schema-v8-whatsapp.sql`, `schema-v9-whatsapp-jobs.sql`, `schema-v10-captions.sql`, `schema-v11-wardrobe.sql` |

Data lives in the Supabase project "WhatsWork". Every table has row level security: each person only sees their own rows.

After editing `planner-core.js` or `ww-core.js`: run `./build-worker-core.sh`, push, point the worker's import at the new commit (`https://cdn.jsdelivr.net/gh/Ateebhassan/whatswork@<commit>/core.mjs`) and redeploy the worker.

## For Claude: writing a review from a chat

With the Supabase connector, read the owner's `calendars`, `events`, `post_status`, `planner_docs`, `health_days` and `health_weeks`, then add one row:

```sql
insert into public.reviews (user_id, kind, source, title, summary, items, period_start, period_end)
values ('<user id>', 'on_demand', 'claude', 'Week of 2 Nov', 'One-sentence summary.',
        '[{"type":"warning","text":"..."},{"type":"tip","text":"..."},{"type":"win","text":"..."}]'::jsonb,
        '2026-11-02', '2026-11-08');
```

`type` is `warning`, `tip` or `win`. Keep it to 3 to 6 short, concrete items: name the day, time, calendar and what to do. It shows up in the Review tab straight away.

## Sleep from an iPhone Shortcut

The app's Review tab makes a key and shows the steps. The Shortcut posts to the worker with header `x-health-token: <key>` and JSON `{"sleep_start": "<ISO 8601>", "sleep_end": "<ISO 8601>"}` (optional `asleep_minutes`, `screen_minutes`). Only a SHA-256 fingerprint of the key is stored.

## WhatsApp check-in

Claude's scheduled check-in reads WhatsApp Web (12:42 pm and 7:42 pm, or on "run whatsapp") and writes what needs action to `public.wa_items`: `kind` is `reminder`, `call`, `reply`, `promise` or `info`, with `title`, `chat`, optional `due_at`, `priority` (`urgent`/`normal`) and a `dedupe_key` so the same thing is never added twice. They show in the WhatsApp card on Today (✓ done, ✕ dismiss) and the worker pushes each one once when `due_at` arrives.
Work items can also carry `job_role` (`designer`/`editor`), `job_title`, `job_brief`, `job_client` and `job_due`: the card then shows the brief with a "Give to <name>" button that opens a prefilled Team job, and assigning it closes the WhatsApp item.

## Captions

When a design is uploaded (designer link, Team link, or the app; the 5-minute run picks up any missed), the worker sends it to the saved AI (Gemini reads the image) with the house style for each college and saves a ready-to-paste caption in `public.post_captions`. `**header**` comes back as Unicode bold so it shows bold on Facebook; emojis are stripped. Posts show the first line with Copy caption; the post sheet has the full text (editable), Redo and Rewrite with a note.

## WhatsWear (wardrobe)

Sister app at https://ateebhassan.github.io/whatswork/wear/ (same sign-in, same Supabase project). Photos go to the private `wardrobe` bucket; tables are `wear_items`, `wear_outfits`, `wear_prefs`, `wear_haircuts`, `wear_trips`, `wear_shopping`.

- The outfit engine in `wear/index.html` plans every day of the next year instantly from the clothes, the WhatsWork calendar (big days, Fridays, Eid, trips) and Sargodha's weather (16-day forecast, then monthly averages). The next 7 days are saved to `wear_outfits` so WhatsWork's Today card can show today's outfit.
- `supabase/functions/whatswear-ai` (deployed as a loader pinned to a commit, like the worker) uses the saved AI key: `tag` (reads a photo), `plan` (next 7 days, once a day), `learn` (rewrites the taste profile from ratings and swaps), `trip` (packing list from the trip's weather), `gaps` (what to buy).
- `wear/stage.js` is the 3D stage (three.js): the day's pieces float as glass cards stacked like a person (jacket/top, trousers, shoes, extras). Tap a card to swap it.
- Background cut-out runs on the phone for photos with a plain background (Gemini renders): edge-connected flood fill, soft edge, saved as a PNG in `wear_items.cut_path` (`cut_off` turns it off for one item). Busy backgrounds are left as photos.
- Try-on: `tryon` asks Gemini's image models for a picture of the owner (`wear_prefs.me_photo_path`) in the day's outfit and saves it as `wear_outfits.look_path`; if the API key can't make images, the app hands the photos and prompt to the Gemini app instead and lets him upload the result. `match` pairs a 3D render he made in Gemini with the right closet item (`wear_items.orig_path` keeps the first photo).
- Learning: 👍/👎 and swaps change each item's `score` straight away; every 3 ratings the AI rewrites `wear_prefs.taste`, which every plan reads.

### For Claude: acting on WhatsWear notes

Ateeb writes notes in the "Tell WhatsWear" box on Today; they land in `public.wear_notes` with `status = 'new'`. When he asks you to run them (or on a catch-up), read the new notes and make the change they describe with the Supabase connector, for example:

- "X is only for extreme winter" → raise that item's `warmth` to 5 in `wear_items` (and add a line to `wear_prefs.taste`).
- "Don't wear X with Y", "I love X" → add a short `- ` line to `wear_prefs.taste`; nudge `wear_items.score`.
- "Trip to P from D1 to D2" → insert into `wear_trips` (place, start_date, end_date, purpose); he taps "Make my packing list" in the app.
- "X is at the dhobi / gone / sold" → `status = 'dhobi'` or `'retired'`.
- Anything that changes coming days → delete the future `wear_outfits` rows with `source = 'auto'` or `'ai'` for those dates so the app plans them again.

Then set `status = 'done'`, `done_at = now()` and a one-line `reply` saying what changed (shown under the note). Use `'skipped'` with a reply if it can't be done. The app's AI planner already reads every note as an instruction.

### Laundry, warmth and trips (planner rules)
- Laundry: after "Wore it" (or the 7 pm "Tonight's laundry check" card) each washable piece is marked Clean or Dirty. Dirty → `wear_items.status = 'dirty'`, `dirty_until` = the Monday after the next Sunday (Sunday is wash day). On load, anything past its `dirty_until` comes back clean. Tops, tees, knits, shalwar kameez and socks need a wash after 1 wear, jeans/chinos/formal after 3 (`wears_since_wash`), jackets/shoes/belts/accessories never. The planner projects this forward, so a piece planned on Tuesday isn't planned again before its wash.
- Warmth is based mostly on the daytime high: 10–20 °C means a tee or light top plus one simple jacket; heavy jackets, fur-lined boots, beanies and mufflers only for real cold or mountain trips.
- Shoes follow the outfit: formality match, no dress shoes with hoodies/graphic tees, brown with navy/khaki/blue, black with black/grey, boots only for cold or travel.
- Trips in the next 3 weeks are planned first with his best pieces (using the trip's own weather from `wear_trips`), and those pieces are held back in the two weeks before the trip.

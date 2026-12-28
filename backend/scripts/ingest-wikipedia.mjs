#!/usr/bin/env node
/**
 * Builds knowledge shards from Wikipedia and (optionally) publishes them to R2.
 *
 *   node scripts/ingest-wikipedia.mjs --langs am,om,ti
 *   node scripts/ingest-wikipedia.mjs --lang en --search Ethiopia --limit 5000 --publish
 *
 * Content is CC BY-SA 4.0; every entry carries an attribution line with its
 * source URL. Requests are serialised with a delay and a descriptive user agent
 * because Wikimedia's API policy requires both.
 */
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};
const has = (name) => args.includes(`--${name}`);

const LANGS = (flag("langs", "am,om,ti") || "am,om,ti").split(",").filter(Boolean);
const SEARCH = flag("search", "");
const LIMIT = Number(flag("limit", "0")) || 0;
const OUT = flag("out", "knowledge/generated");
const SHARD = Number(flag("shard", "5000"));
const PACK = Number(flag("pack", "800"));
const API = flag("api", "https://minchai-api.vercel.app");
const TOKEN = process.env.MINCH_ADMIN_TOKEN || flag("token", "");
const PUBLISH = has("publish");
const CURATED = has("curated");
const QUERIES_FILE = flag("queries", "");
const PER_QUERY = Number(flag("per-query", "150")) || 150;
const CAP = Number(flag("cap", "0")) || 0;
const TRIM = has("trim");
const STEM = flag("stem", "");
const MERGE_FROM = flag("merge-from", "");
const MERGE_INTO = flag("merge-into", "");
const MIN_CHARS = 80;
const MAX_CONTENT = 1400;
const UA = "MinchAI-Ingest/1.0 (https://minchai-api.vercel.app; offline knowledge packs)";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Curated English allowlist: Ethiopia and the Horn first, then practical
 * reference knowledge. Bulk Wikipedia is deliberately out of scope — every
 * entry here is a topic a Minch user plausibly asks about.
 */
const CURATED_QUERIES = [
  // Ethiopia and the Horn: places
  "Ethiopia", "Addis Ababa", "Oromia Region", "Amhara Region", "Tigray Region",
  "Somali Region", "Afar Region", "Sidama Region", "Benishangul-Gumuz Region",
  "Gambela Region", "Dire Dawa", "Mekelle", "Gondar", "Bahir Dar", "Hawassa",
  "Jimma", "Adama", "Dessie", "Harar", "Lalibela", "Axum", "Lake Tana",
  // Secondary cities: the ones people actually ask about, not just the capital.
  "Bishoftu", "Ambo", "Nekemte", "Debre Birhan", "Debre Markos", "Shashemene",
  "Arba Minch", "Wolaita Sodo", "Jijiga", "Semera", "Assosa", "Gambella",
  "Kombolcha", "Woldiya", "Debre Tabor", "Hosaena", "Dilla", "Bonga",
  "Moyale", "Gode", "Yirga Alem", "Butajira", "Ziway", "Metu", "Gimbi",
  "Debre Zeit", "Mojo", "Wonji", "Koka Reservoir", "Awash River",
  "Blue Nile", "Great Rift Valley", "Simien Mountains", "Danakil Depression",
  "Omo River", "Ethiopian Highlands", "Erta Ale", "Sof Omar Caves",
  // Ethiopia and the Horn: history, culture, institutions
  "History of Ethiopia", "Ethiopian Empire", "Kingdom of Aksum", "Zagwe dynasty",
  "Solomonic dynasty", "Battle of Adwa", "Derg", "Ethiopian Civil War",
  "Eritrean War of Independence", "Ethiopian cuisine", "Coffee production in Ethiopia",
  "Ethiopian Orthodox Tewahedo Church", "Ethiopian calendar", "Ge'ez script",
  "Ethiopian Airlines", "Economy of Ethiopia", "Ethiopian birr", "Agriculture in Ethiopia",
  "Education in Ethiopia", "Health in Ethiopia", "Wildlife of Ethiopia",
  "Ethiopian art", "Music of Ethiopia", "Sport in Ethiopia", "Ethiopian literature",
  // Neighbours and regional geography
  "Eritrea", "Djibouti", "Somalia", "Somaliland", "Sudan", "South Sudan", "Kenya",
  "Horn of Africa", "Nile", "Red Sea", "Gulf of Aden", "African Union",
  // Health
  "Malaria", "Tuberculosis", "HIV/AIDS", "Vaccination", "Maternal health",
  "Malnutrition", "Diarrhea", "Pneumonia", "Sanitation", "Water supply and sanitation",
  "Trachoma", "Breastfeeding", "Diabetes", "Hypertension", "First aid", "Antibiotic",
  "Oral rehydration therapy", "Family planning", "Mental health", "Immunization",
  // Agriculture and environment
  "Teff", "Sorghum", "Maize", "Wheat", "Enset", "Khat", "Irrigation", "Fertilizer",
  "Soil erosion", "Drought", "Desert locust", "Beekeeping", "Livestock", "Crop rotation",
  "Coffee", "Barley", "Chickpea", "Sesame", "Rainwater harvesting", "Agroforestry",
  "Food security", "Climate change", "Deforestation", "Land degradation",
  // Science, technology, practical knowledge
  "Photosynthesis", "Solar energy", "Electricity", "Internet", "Mobile phone",
  "Computer", "Water purification", "Vaccine", "Antimicrobial resistance",
  "Renewable energy", "Solar panel", "Biogas", "Radio", "Television",
  "Global Positioning System", "World Wide Web",
  // Reference: countries, capitals, world facts
  "List of sovereign states", "List of national capitals", "Africa", "Asia", "Europe",
  "United Nations", "World Bank", "Sustainable Development Goals", "World Health Organization",
  "Human rights", "Democracy", "Literacy", "Population",
  // Sport and major events
  "FIFA World Cup", "2018 FIFA World Cup", "Africa Cup of Nations", "Olympic Games",
  "Association football", "Sport of athletics", "Premier League",
  "UEFA Champions League", "Basketball", "Tennis", "Cricket", "Tour de France",
  "Ethiopia at the Olympics", "Marathon", "Haile Gebrselassie", "Kenenisa Bekele",
];

async function api(params, lang, attempt = 0) {
  const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  url.search = new URLSearchParams({ format: "json", formatversion: "2", ...params }).toString();
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    if (response.status === 429 || response.status >= 500) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    if (attempt >= 4) {
      throw error;
    }
    await sleep(1000 * 2 ** attempt);
    return api(params, lang, attempt + 1);
  }
}

async function listTitlesForQueries(lang, queries, perQuery) {
  const seen = new Set();
  for (const query of queries) {
    let offset = 0;
    let taken = 0;
    while (taken < perQuery) {
      const data = await api(
        {
          action: "query",
          list: "search",
          srsearch: query,
          srlimit: "50",
          ...(offset ? { sroffset: String(offset) } : {}),
        },
        lang,
      );
      const batch = data.query?.search ?? [];
      if (batch.length === 0) break;
      for (const row of batch) {
        if (taken >= perQuery) break;
        if (seen.has(row.title)) continue;
        seen.add(row.title);
        taken += 1;
      }
      if (data.continue?.sroffset === undefined) break;
      offset = data.continue.sroffset;
      await sleep(150);
    }
    process.stdout.write(`  query "${query}": ${taken} titles (total ${seen.size})\n`);
    await sleep(150);
  }
  return [...seen];
}

async function listTitles(lang, limit) {
  const titles = [];
  if (SEARCH) {
    let offset = 0;
    while (titles.length < (limit || 10_000)) {
      const data = await api(
        { action: "query", list: "search", srsearch: SEARCH, srlimit: "500", sroffset: String(offset) },
        lang,
      );
      const batch = data.query?.search ?? [];
      if (batch.length === 0) break;
      titles.push(...batch.map((row) => row.title));
      offset += batch.length;
      await sleep(250);
      if (data.continue?.sroffset === undefined) break;
      offset = data.continue.sroffset;
    }
    return titles;
  }

  let apcontinue;
  while (!limit || titles.length < limit) {
    const data = await api(
      { action: "query", list: "allpages", apnamespace: "0", aplimit: "500", ...(apcontinue ? { apcontinue } : {}) },
      lang,
    );
    const batch = data.query?.allpages ?? [];
    titles.push(...batch.map((row) => row.title));
    if (!data.continue?.apcontinue) break;
    apcontinue = data.continue.apcontinue;
    await sleep(250);
  }
  return limit ? titles.slice(0, limit) : titles;
}

const HORN = /ethiop|orom|amhara|tigray|eritre|somali|djibouti|sudan|horn of africa|addis ababa|aksum|axum|lalibela|gondar|harar|afar|sidama|benishangul|gambela|omo |nile|abay/i;

/**
 * Caps the corpus without losing the point of it: everything mentioning the Horn
 * is kept, and the remaining slots go to the earlier (higher-signal) queries.
 */
function capEntries(entries, cap) {
  if (!cap || entries.length <= cap) {
    return entries;
  }
  const ranked = entries.map((entry, index) => ({
    entry,
    index,
    horn: HORN.test(`${entry.title} ${entry.content} ${entry.keywords.join(" ")}`),
  }));
  const selected = [...ranked.filter((item) => item.horn), ...ranked.filter((item) => !item.horn)].slice(0, cap);
  return selected.sort((a, b) => a.index - b.index).map((item) => item.entry);
}

function sentenceCount(text) {
  const ends = text.match(/[.!?።፧]/g);
  return ends ? ends.length : 0;
}

function cleanCategory(raw) {
  return raw
    .replace(/^(Category|ክፍል|መደብ|ምድብ|Ramaddii|Gosoota)\s*:/i, "")
    .replace(/_/g, " ")
    .trim()
    .slice(0, 80);
}

function buildEntry(lang, page) {
  const extract = String(page.extract ?? "").replace(/\s+/g, " ").trim();
  if (extract.length < MIN_CHARS) return null;
  if (/may refer to|refers to the following|disambiguation/i.test(extract) && extract.length < 400) return null;
  // A single sentence is acceptable when it is substantial; pure dictionary
  // stubs ("X is a village") are not worth a retrieval slot.
  if (sentenceCount(extract) < 2 && extract.length < 200) return null;

  const categories = (page.categories ?? [])
    .map((category) => cleanCategory(String(category.title ?? "")))
    .filter((name) => name && !/disambiguation|stub|articles|pages/i.test(name));

  const title = String(page.title ?? "").trim();
  const keywords = [
    ...new Set(
      title
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 2)
        .concat(categories.slice(0, 3)),
    ),
  ].slice(0, 8);

  const content = extract.length > MAX_CONTENT
    ? `${extract.slice(0, extract.lastIndexOf(" ", MAX_CONTENT) || MAX_CONTENT)}…`
    : extract;

  return {
    id: `wiki-${lang}-${page.pageid}`,
    category: categories[0] ?? "encyclopedia",
    language: lang,
    title,
    keywords,
    content,
    attribution: `Wikipedia (${lang}) · CC BY-SA 4.0 · https://${lang}.wikipedia.org/?curid=${page.pageid}`,
  };
}

async function fetchEntries(lang, titles) {
  const entries = [];
  const skipped = { short: 0, redirect: 0 };
  for (let index = 0; index < titles.length; index += 20) {
    const batch = titles.slice(index, index + 20);
    const data = await api(
      {
        action: "query",
        prop: "extracts|categories",
        exintro: "1",
        explaintext: "1",
        exlimit: "20",
        cllimit: "10",
        redirects: "1",
        titles: batch.join("|"),
      },
      lang,
    );
    for (const page of data.query?.pages ?? []) {
      const entry = buildEntry(lang, page);
      if (entry) entries.push(entry);
      else if (page.extract) skipped.short += 1;
      else skipped.redirect += 1;
    }
    await sleep(220);
    if ((index / 20) % 25 === 0) {
      process.stdout.write(`  ${lang}: ${entries.length} kept / ${index + batch.length} scanned\n`);
    }
  }
  return { entries, skipped };
}

async function postPack(id, entries, lang) {
  const body = JSON.stringify({
    action: "upload_pack",
    id,
    title: `Wikipedia ${lang} · ${id}`,
    language: lang,
    gzip: true,
    entries,
  });
  const response = await fetch(`${API}/api/r2/packs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body,
  });
  if (!response.ok) {
    throw new Error(`publish ${id} failed: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  }
  const data = await response.json();
  return data.pack;
}

async function publishShards() {
  const shards = readdirSync(OUT).filter((name) => name.endsWith(".jsonl")).sort();
  if (shards.length === 0) {
    throw new Error(`no shards in ${OUT}; run ingestion first`);
  }
  let packs = 0;
  const published = [];
  const stems = shards.map((name) => name.replace(/\.jsonl$/, ""));
  for (const name of shards) {
    const entries = readFileSync(join(OUT, name), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const lang = entries[0]?.language ?? "auto";
    for (let start = 0; start < entries.length; start += PACK) {
      const chunk = entries.slice(start, start + PACK);
      const id = `${name.replace(/\.jsonl$/, "")}-${String(start / PACK).padStart(3, "0")}`;
      published.push(await postPack(id, chunk, lang));
      packs += 1;
      process.stdout.write(`  published ${id} (${chunk.length})\n`);
    }
  }
  console.log(`published ${packs} packs to ${API}`);
  await syncManifest(published, stems);
}

/**
 * Dropping a shard (or deduping one) leaves its old pack ids in the manifest,
 * pointing at objects nobody re-uploaded. Replace those stems wholesale.
 */
async function syncManifest(published, stems) {
  // The public manifest is gone (always-online pivot); admin reads need the token.
  const current = await fetch(`${API}/api/r2/packs?admin=1`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  }).then((response) => (response.ok ? response.json() : { packs: [] }));
  const replaces = (id) => stems.some((stem) => id === stem || id.startsWith(`${stem}-`));
  const kept = (current.packs ?? []).filter((pack) => !replaces(pack.id));
  const merged = [...new Map([...kept, ...published].map((pack) => [pack.id, pack])).values()];
  const response = await fetch(`${API}/api/r2/packs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ action: "replace_manifest", packs: merged }),
  });
  if (!response.ok) {
    throw new Error(`manifest sync failed: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  }
  const total = merged.reduce((sum, pack) => sum + pack.count, 0);
  console.log(`manifest: ${merged.length} packs, ${total} entries`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if ((PUBLISH || has("publish-only")) && !TOKEN) {
    throw new Error("--publish needs MINCH_ADMIN_TOKEN");
  }
  if (has("publish-only")) {
    await publishShards();
    return;
  }

  const totals = {};

  if (MERGE_FROM && MERGE_INTO) {
    const sources = MERGE_FROM.split(",").map((item) => item.trim()).filter(Boolean);
    const seen = new Set();
    const merged = [];
    for (const source of sources) {
      const pattern = new RegExp(`^${source}-\\d{3}\\.jsonl$`);
      const files = readdirSync(OUT).filter((name) => pattern.test(name)).sort();
      for (const name of files) {
        for (const line of readFileSync(join(OUT, name), "utf8").split("\n")) {
          if (!line) continue;
          const entry = JSON.parse(line);
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          merged.push(entry);
        }
      }
      for (const name of files) {
        if (source !== MERGE_INTO) unlinkSync(join(OUT, name));
      }
      console.log(`merged ${source}: ${merged.length} total`);
    }
    const capped = capEntries(merged, CAP || merged.length);
    const pattern = new RegExp(`^${MERGE_INTO}-\\d{3}\\.jsonl$`);
    for (const name of readdirSync(OUT).filter((name) => pattern.test(name))) unlinkSync(join(OUT, name));
    for (let start = 0; start < capped.length; start += SHARD) {
      const chunk = capped.slice(start, start + SHARD);
      const name = `${MERGE_INTO}-${String(start / SHARD).padStart(3, "0")}.jsonl`;
      writeFileSync(join(OUT, name), chunk.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      console.log(`  wrote ${name} (${chunk.length})`);
    }
    console.log(`merge done: ${merged.length} -> ${capped.length} in ${MERGE_INTO}`);
    return;
  }

  for (const lang of LANGS) {
    const stem = STEM || (CURATED ? `wiki-${lang}-curated` : `wiki-${lang}`);
    if (TRIM) {
      const pattern = new RegExp(`^${stem}-\\d{3}\\.jsonl$`);
      const existing = readdirSync(OUT).filter((name) => pattern.test(name)).sort();
      const entries = existing.flatMap((name) =>
        readFileSync(join(OUT, name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
      );
      const capped = capEntries(entries, CAP || entries.length);
      for (const name of existing) unlinkSync(join(OUT, name));
      for (let start = 0; start < capped.length; start += SHARD) {
        const chunk = capped.slice(start, start + SHARD);
        const name = `${stem}-${String(start / SHARD).padStart(3, "0")}.jsonl`;
        writeFileSync(join(OUT, name), chunk.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
        console.log(`  wrote ${name} (${chunk.length})`);
      }
      console.log(`${lang}: trimmed ${entries.length} -> ${capped.length}`);
      totals[lang] = capped.length;
      continue;
    }

    const target = join(OUT, `${stem}-000.jsonl`);
    if (existsSync(target)) {
      console.log(`${lang}: shard already exists, skipping (delete it to re-ingest)`);
      continue;
    }
    console.log(`${lang}: listing titles${SEARCH ? ` for "${SEARCH}"` : ""}${CURATED ? " (curated allowlist)" : ""}`);
    const titles = CURATED
      ? await listTitlesForQueries(
          lang,
          QUERIES_FILE
            ? JSON.parse(readFileSync(QUERIES_FILE, "utf8"))
            : CURATED_QUERIES,
          PER_QUERY,
        )
      : await listTitles(lang, LIMIT);
    console.log(`${lang}: ${titles.length} titles, fetching intros`);
    const { entries: fetched, skipped } = await fetchEntries(lang, titles);
    // Pagination can hand back the same page twice when an article is moved
    // mid-crawl; duplicate ids would be silently dropped at publish time.
    const entries = capEntries(
      [...new Map(fetched.map((entry) => [entry.id, entry])).values()],
      CAP,
    );
    console.log(`${lang}: kept ${entries.length} (skipped short=${skipped.short}, missing=${skipped.redirect}, dupes=${fetched.length - entries.length})`);

    for (let start = 0; start < entries.length; start += SHARD) {
      const chunk = entries.slice(start, start + SHARD);
      const name = `${stem}-${String(start / SHARD).padStart(3, "0")}.jsonl`;
      writeFileSync(join(OUT, name), chunk.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      console.log(`  wrote ${name} (${chunk.length})`);
    }
    totals[lang] = entries.length;

    if (PUBLISH) {
      await publishShards();
    }
  }
  console.log("done", JSON.stringify(totals));
}

main().catch((error) => {
  console.error("ingest failed:", error.message);
  process.exit(1);
});

// Bilder zu den Nachrichten für Kinder: je Leseliste mit `kid.inOrder` ohne `kid.image` eine Illustration über die
// Bild-API von OpenAI. Das Bild landet unter bilder/nachrichten/<liste>.webp, die Liste bekommt `kid.image` und der
// Baum eine neue Version (die App übernimmt `kid` nur mit neuem Baum).
//
// Umgebung:
//   OPENAI_API_KEY   Schlüssel der Bild-API – nur in der Umgebung, nie im Repo
//   BILD_MODELL      Modell (Standard gpt-image-2); BILD_QUALITAET low | medium | high (Standard medium)
//
// Aufruf: node scripts/bilder.mjs            Bilder erzeugen
//         node scripts/bilder.mjs --probe    nur zeigen, welche Bilder mit welcher Beschreibung entstünden
// Danach: Bilder ansehen, node scripts/pruefe.mjs, committen.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./katalog-lib.mjs";

const API = "https://api.openai.com/v1/images/generations";
const MODELL = process.env.BILD_MODELL || "gpt-image-2";
const QUALITAET = process.env.BILD_QUALITAET || "medium";
const probe = process.argv.includes("--probe");

const KATALOG = join(ROOT, "katalog.json");
const katalog = JSON.parse(readFileSync(KATALOG, "utf8"));

/** Sätze aller Lesedateien nach ID */
function saetze() {
  const map = new Map();
  for (const w of katalog.words.filter((w) => w.file.includes("lesen-"))) {
    for (const zeile of readFileSync(join(ROOT, w.file), "utf8").split(/\r?\n/)) {
      const [id, de] = zeile.split(";").map((s) => s?.trim());
      if (id && de && !id.startsWith("#") && id !== "id") map.set(id, de);
    }
  }
  return map;
}

function beschreibung(liste, text) {
  return [
    "Freundliche Bilderbuch-Illustration für Grundschulkinder zu dieser Kindernachricht:",
    `„${liste.kid.name ?? liste.name}“: ${text}`,
    "Stil: warme, helle Farben, weiche Formen, flach gezeichnet, fröhlich und ruhig, kein Foto.",
    "Ohne Schrift, ohne Buchstaben, ohne Zahlen, ohne Logos, ohne echte oder bekannte Personen, nichts Gruseliges.",
  ].join("\n");
}

async function erzeuge(prompt, schluessel) {
  const antwort = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${schluessel}` },
    body: JSON.stringify({ model: MODELL, prompt, size: "1536x1024", quality: QUALITAET, output_format: "webp", output_compression: 80, n: 1 }),
  });
  const json = await antwort.json().catch(() => ({}));
  if (!antwort.ok) throw new Error(`Bild-API antwortet mit ${antwort.status}: ${json?.error?.message ?? "ohne Meldung"}`);
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw new Error("Bild-API: keine Bilddaten in der Antwort");
  return Buffer.from(b64, "base64");
}

const offen = katalog.lists.filter((l) => l.kid?.inOrder && !l.kid.image && Array.isArray(l.ids));
if (!offen.length) {
  console.log("Alle Nachrichtentexte haben schon ein Bild.");
  process.exit(0);
}
const schluessel = process.env.OPENAI_API_KEY;
if (!probe && !schluessel) {
  console.error("OPENAI_API_KEY fehlt. Bitte als Umgebungsvariable setzen (nicht ins Repo schreiben).");
  process.exit(1);
}

const text = saetze();
let neu = 0;
for (const liste of offen) {
  const fehlend = liste.ids.filter((id) => !text.has(id));
  if (fehlend.length) {
    console.error(`✗ ${liste.id}: Sätze fehlen (${fehlend.join(", ")})`);
    continue;
  }
  const prompt = beschreibung(liste, liste.ids.map((id) => text.get(id)).join(" "));
  const datei = `bilder/nachrichten/${liste.id}.webp`;
  if (probe) {
    console.log(`\n${datei}\n${prompt}`);
    continue;
  }
  try {
    const bild = await erzeuge(prompt, schluessel);
    mkdirSync(dirname(join(ROOT, datei)), { recursive: true });
    writeFileSync(join(ROOT, datei), bild);
    liste.kid.image = datei;
    neu++;
    console.log(`✓ ${datei} (${Math.round(bild.length / 1024)} KB)`);
  } catch (e) {
    console.error(`✗ ${liste.id}: ${e.message}`);
  }
}

if (neu) {
  katalog.areas.version += 1;
  writeFileSync(KATALOG, JSON.stringify(katalog, null, 2).replace(/\n/g, "\r\n") + "\r\n");
  console.log(`\n${neu} Bilder, Baum jetzt Version ${katalog.areas.version}. Bitte ansehen und node scripts/pruefe.mjs laufen lassen.`);
}
if (!probe && neu < offen.length) process.exit(1);

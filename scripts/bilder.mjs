// Bilder für den Grundschulmodus über die Bild-API von OpenAI.
//
// Nachrichten: je Leseliste mit `kid.inOrder` ohne `kid.image` eine Illustration unter
//   bilder/nachrichten/<liste>.webp; die Liste bekommt `kid.image`.
// Fragen (--fragen <liste,liste,…>): je Karte der Listen ohne Bild eine Illustration unter
//   bilder/fragen/<karten-id>.webp; hat jede Karte einer Liste ihr Bild, bekommt die Liste `kid.questionImages`.
//   Vorhandene Bilder bleiben – ein abgebrochener Lauf setzt beim nächsten Aufruf fort.
// Bei jeder Änderung an `kid` bekommt der Baum eine neue Version (die App übernimmt `kid` nur mit neuem Baum).
//
// Umgebung:
//   OPENAI_API_KEY   Schlüssel der Bild-API – nur in der Umgebung, nie im Repo
//   BILD_MODELL      Modell (Standard gpt-image-2); BILD_QUALITAET low | medium | high (Standard medium)
//
// Aufruf: node scripts/bilder.mjs                              Nachrichtenbilder erzeugen
//         node scripts/bilder.mjs --fragen wissen-igel,…       Bilder zu den Fragen dieser Listen erzeugen
//         … --neu ig-0004,ig-0005                              diese Fragebilder neu erzeugen (vorhandene ersetzen)
//         … --motiv "sa-0026=Zwei Kinder winken …"             Motiv eines Fragebilds vorgeben und es neu erzeugen (mehrfach möglich)
//         … --probe                                            nur zeigen, welche Bilder mit welcher Beschreibung entstünden
// Danach: Bilder ansehen, node scripts/pruefe.mjs, committen.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./katalog-lib.mjs";

const API = "https://api.openai.com/v1/images/generations";
const MODELL = process.env.BILD_MODELL || "gpt-image-2";
const QUALITAET = process.env.BILD_QUALITAET || "medium";
/** Gleichzeitige Anfragen an die Bild-API */
const PARALLEL = 4;
const probe = process.argv.includes("--probe");
const fragenArg = process.argv.indexOf("--fragen");
const fragenListen = fragenArg >= 0 ? (process.argv[fragenArg + 1] ?? "").split(",").filter(Boolean) : null;
// --neu <karten-id,…>: diese Fragebilder neu erzeugen, auch wenn es sie schon gibt
const neuArg = process.argv.indexOf("--neu");
// --motiv "<karten-id>=<Beschreibung>" (mehrfach): Motiv dieses Fragebilds selbst vorgeben; erzeugt es neu
const motive = new Map(
  process.argv
    .flatMap((a, i) => (a === "--motiv" ? [process.argv[i + 1] ?? ""] : []))
    .map((m) => [m.slice(0, m.indexOf("=")).trim(), m.slice(m.indexOf("=") + 1).trim()])
    .filter(([id, text]) => id && text),
);
const neuIds = [...(neuArg >= 0 ? (process.argv[neuArg + 1] ?? "").split(",").filter(Boolean) : []), ...motive.keys()];

const KATALOG = join(ROOT, "katalog.json");
const katalog = JSON.parse(readFileSync(KATALOG, "utf8"));

const STIL = [
  "Stil: warme, helle Farben, weiche Formen, flach gezeichnet, fröhlich und ruhig, kein Foto.",
  "Ohne Schrift, ohne Buchstaben, ohne Zahlen, ohne Logos, ohne Flaggen mit Text, ohne echte oder bekannte Personen, nichts Gruseliges.",
];

/** Zeilen „id; Feld; Feld; …“ der Dateien, nach ID */
function zeilen(dateien) {
  const map = new Map();
  for (const datei of dateien) {
    for (const zeile of readFileSync(join(ROOT, datei), "utf8").split(/\r?\n/)) {
      const [id, ...felder] = zeile.split(";").map((s) => s?.trim());
      if (id && felder[0] && !id.startsWith("#") && id !== "id") map.set(id, felder);
    }
  }
  return map;
}

function nachrichtPrompt(liste, text) {
  return [
    "Freundliche Bilderbuch-Illustration für Grundschulkinder zu dieser Kindernachricht:",
    `„${liste.kid.name ?? liste.name}“: ${text}`,
    ...STIL,
  ].join("\n");
}

function fragePrompt(liste, frage, antwort, hinweis, motiv) {
  return [
    "Freundliche Bilderbuch-Illustration für Grundschulkinder zu dieser Quizfrage:",
    `„${frage}“ (Thema: ${liste.kid.name ?? liste.name})`,
    `Richtige Antwort: „${antwort}“.${hinweis ? ` Sachlich dazu: ${hinweis}` : ""}`,
    ...(motiv ? [`Motiv – genau so zeichnen, das geht allem Folgenden vor: ${motiv}`] : []),
    "Zeige, worum es in der Frage geht – das Tier, den Ort, die Jahreszeit oder die Szene. Die Antwort soll nicht das Hauptmotiv sein,",
    "aber nichts im Bild darf ihr widersprechen oder etwas sachlich Falsches zeigen (falsche Tageszeit, falsches Futter, falscher Ort).",
    "Im Zweifel lieber ein kleiner Hinweis auf die Antwort als etwas Falsches.",
    "Kommen in der Frage Anzahlen vor, zeige diese Dinge genau in der genannten Anzahl oder nur ein einzelnes davon – nie eine andere Anzahl, die Kinder zählen nach.",
    "Bei Rechengeschichten die Ausgangslage aus dem ersten Satz zeigen, bevor etwas dazukommt oder weggenommen wird – keine halb erzählte Szene, deren Zahlen nicht zusammenpassen.",
    "Tiere und Menschen anatomisch richtig: keine zusätzlichen Arme, Beine oder Finger.",
    "Alles physikalisch möglich: Äste wachsen sichtbar aus dem Stamm, Tiere sitzen, stehen oder laufen auf festem Grund; wer springt, springt sichtbar von etwas ab.",
    "Keine Landkarten mit Grenzen im Inneren eines Landes, die stimmen meist nicht.",
    "Ein klares Motiv in der Mitte, einfacher heller Hintergrund, gut erkennbar auch klein.",
    ...STIL,
  ].join("\n");
}

async function erzeuge(prompt, size, schluessel) {
  const antwort = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${schluessel}` },
    body: JSON.stringify({ model: MODELL, prompt, size, quality: QUALITAET, output_format: "webp", output_compression: 80, n: 1 }),
  });
  const json = await antwort.json().catch(() => ({}));
  if (!antwort.ok) throw new Error(`Bild-API antwortet mit ${antwort.status}: ${json?.error?.message ?? "ohne Meldung"}`);
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw new Error("Bild-API: keine Bilddaten in der Antwort");
  return Buffer.from(b64, "base64");
}

/** Aufträge { datei, prompt, size } abarbeiten, PARALLEL zugleich; gibt die geschriebenen Dateien zurück */
async function abarbeiten(auftraege, schluessel) {
  const fertig = new Set();
  let naechster = 0;
  async function arbeiter() {
    while (naechster < auftraege.length) {
      const { datei, prompt, size } = auftraege[naechster++];
      try {
        const bild = await erzeuge(prompt, size, schluessel);
        mkdirSync(dirname(join(ROOT, datei)), { recursive: true });
        writeFileSync(join(ROOT, datei), bild);
        fertig.add(datei);
        console.log(`✓ ${datei} (${Math.round(bild.length / 1024)} KB)`);
      } catch (e) {
        console.error(`✗ ${datei}: ${e.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, arbeiter));
  return fertig;
}

/** Nachrichten: Aufträge und was danach an `kid` zu setzen ist */
function nachrichten() {
  const text = zeilen(katalog.words.filter((w) => w.file.includes("lesen-")).map((w) => w.file));
  const auftraege = [];
  const setzen = [];
  for (const liste of katalog.lists.filter((l) => l.kid?.inOrder && !l.kid.image && Array.isArray(l.ids))) {
    const fehlend = liste.ids.filter((id) => !text.has(id));
    if (fehlend.length) {
      console.error(`✗ ${liste.id}: Sätze fehlen (${fehlend.join(", ")})`);
      continue;
    }
    const datei = `bilder/nachrichten/${liste.id}.webp`;
    auftraege.push({ datei, size: "1536x1024", prompt: nachrichtPrompt(liste, liste.ids.map((id) => text.get(id)[0]).join(" ")) });
    setzen.push({ liste, dateien: [datei], setze: () => (liste.kid.image = datei) });
  }
  return { auftraege, setzen };
}

/** Fragen: je Karte ohne Bild ein Auftrag; die Liste bekommt `questionImages`, sobald alle Bilder da sind */
function fragen(ids) {
  const karten = zeilen(katalog.cards.map((c) => c.file));
  const auftraege = [];
  const setzen = [];
  for (const id of ids) {
    const liste = [...katalog.lists, ...katalog.cardLists].find((l) => l.id === id);
    if (!liste?.kid || !Array.isArray(liste.ids)) {
      console.error(`✗ ${id}: keine Liste im Grundschulmodus mit festen IDs`);
      continue;
    }
    const dateien = liste.ids.map((k) => `bilder/fragen/${k}.webp`);
    liste.ids.forEach((k, i) => {
      if (existsSync(join(ROOT, dateien[i])) && !neuIds.includes(k)) return;
      const [frage, antwort, , , , hinweis] = karten.get(k) ?? [];
      if (!frage || !antwort) return console.error(`✗ ${k}: Karte nicht gefunden`);
      auftraege.push({ datei: dateien[i], size: "1024x1024", prompt: fragePrompt(liste, frage, antwort, hinweis, motive.get(k)) });
    });
    if (!liste.kid.questionImages) setzen.push({ liste, dateien, setze: () => (liste.kid.questionImages = true) });
  }
  return { auftraege, setzen };
}

const { auftraege, setzen } = fragenListen ? fragen(fragenListen) : nachrichten();
if (probe) {
  for (const a of auftraege) console.log(`\n${a.datei} (${a.size})\n${a.prompt}`);
  console.log(`\n${auftraege.length} Bilder würden entstehen.`);
  process.exit(0);
}
const schluessel = process.env.OPENAI_API_KEY;
if (auftraege.length && !schluessel) {
  console.error("OPENAI_API_KEY fehlt. Bitte als Umgebungsvariable setzen (nicht ins Repo schreiben).");
  process.exit(1);
}

const fertig = await abarbeiten(auftraege, schluessel);
// `kid` nur setzen, wenn alle Bilder der Liste da sind
const geaendert = setzen.filter(({ dateien }) => dateien.every((d) => existsSync(join(ROOT, d))));
for (const s of geaendert) s.setze();
if (geaendert.length) {
  katalog.areas.version += 1;
  writeFileSync(KATALOG, JSON.stringify(katalog, null, 2).replace(/\n/g, "\r\n") + "\r\n");
}
console.log(`\n${fertig.size} von ${auftraege.length} Bildern erzeugt, ${geaendert.length} Listen ergänzt${geaendert.length ? `, Baum jetzt Version ${katalog.areas.version}` : ""}.`);
if (fertig.size) console.log("Bitte Bilder ansehen und node scripts/pruefe.mjs laufen lassen.");
if (fertig.size < auftraege.length) process.exit(1);

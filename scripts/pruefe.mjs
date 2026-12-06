#!/usr/bin/env node
/**
 * Prüft den Katalog: Wortdateien, IDs, Niveaus, Dubletten, Formen und katalog.json.
 *
 *   node scripts/pruefe.mjs                 Fehler und Zusammenfassung
 *   node scripts/pruefe.mjs --dubletten     zusätzlich alle Wortpaare, die in mehreren Dateien stehen,
 *                                           mit vorgeschlagener Haupt-ID (Grundwortschatz, sonst älteste Quelle)
 *   node scripts/pruefe.mjs woerter/x.txt   nur diese Dateien prüfen (Dubletten weiter gegen den ganzen Katalog)
 *
 * Exit-Code 1 bei Fehlern. Hinweise (⚠) brechen nicht ab.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ALIAS_DATEI, basis, hauptVorschlag, leseAliase, norm, paarSchluessel, ROOT, SPRACHEN } from "./katalog-lib.mjs";

const args = process.argv.slice(2);
const DUBLETTEN = args.includes("--dubletten");
const nurDateien = args.filter((a) => !a.startsWith("--")).map((a) => a.replace(/\\/g, "/"));

const LEVELS = new Set(["A1", "A2", "B1", "B2", "C1", "C2"]);
const ID = /^(?:(fr|es|it|no|nl)-)?([a-z]{2})-(\d{4})$/;
const FELDER = ["id", "Deutsch", "*", "Weitere Antworten", "Niveau", "Themen", "Beispiel *", "Beispiel Deutsch"];

let fehler = 0;
let hinweise = 0;
const err = (ort, text) => {
  fehler++;
  console.log(`✗ ${ort}: ${text}`);
};
const warn = (ort, text) => {
  hinweise++;
  console.log(`⚠ ${ort}: ${text}`);
};

const katalog = JSON.parse(readFileSync(join(ROOT, "katalog.json"), "utf8"));
const quellen = new Map(katalog.words.map((w, i) => [w.file, { ...w, rang: i }]));

// ---------- Wortdateien ----------
const ids = new Map(); // id → Ort
const paarVon = new Map(); // id → lang|de|antwort
const paare = new Map(); // lang|de|antwort → [{id, datei, rang}]
const lemmas = { de: new Set(), en: new Set(), fr: new Set(), es: new Set(), it: new Set(), no: new Set(), nl: new Set() };
let woerter = 0;

const dateien = readdirSync(join(ROOT, "woerter")).filter((f) => f.endsWith(".txt")).map((f) => `woerter/${f}`);
for (const datei of dateien) {
  const pruefen = !nurDateien.length || nurDateien.includes(datei);
  const lesen = datei.includes("lesen-");
  const text = readFileSync(join(ROOT, datei), "utf8");
  const zeilen = text.split(/\r?\n/);
  let kopf = null;
  let lang = null;
  let praefix = null;
  let anzahl = 0;
  const imDatei = new Set();

  zeilen.forEach((roh, i) => {
    const ort = `${datei}:${i + 1}`;
    const zeile = roh.trim();
    if (!zeile || zeile.startsWith("#")) return;
    const f = zeile.split(";").map((x) => x.trim());
    if (!kopf) {
      kopf = f;
      lang = SPRACHEN[f[2]];
      if (pruefen) {
        if (f.length !== 8 || !lang) err(ort, `Kopfzeile muss lauten: id; Deutsch; Englisch|Französisch|Spanisch|Italienisch|Norwegisch|Niederländisch; Weitere Antworten; Niveau; Themen; Beispiel <Sprache>; Beispiel Deutsch`);
        else if (f[6] !== `Beispiel ${f[2]}` || FELDER.some((n, k) => n !== "*" && !n.includes("*") && n !== f[k])) err(ort, `Kopfzeile weicht ab: ${zeile}`);
      }
      return;
    }
    anzahl++;
    woerter++;
    const [id, de, antwort, weitere, niveau, themen, bspZiel, bspDe] = f;
    if (id) {
      if (ids.has(id)) err(ort, `id ${id} gibt es schon (${ids.get(id)})`);
      ids.set(id, ort);
    }
    // Grundformen in formen/de.txt stehen ohne Klammerhinweis („Bank“ für „Bank (Geldinstitut)“)
    if (de) {
      lemmas.de.add(norm(de));
      lemmas.de.add(basis(de));
    }
    if (antwort && lang) {
      for (const a of [antwort, ...(weitere ? weitere.split(",") : [])]) lemmas[lang].add(norm(a.trim().replace(/^to /i, "")));
      lemmas[lang].add(norm(antwort));
    }
    const schluessel = paarSchluessel(lang, de, antwort);
    if (id) paarVon.set(id, schluessel);
    if (de && (antwort || lesen)) {
      if (!paare.has(schluessel)) paare.set(schluessel, []);
      paare.get(schluessel).push({ id, datei, rang: quellen.get(datei)?.rang ?? 9999 });
    }
    if (!pruefen) return;

    if (f.length !== 8) return err(ort, `${f.length} statt 8 Felder (genau 7 „;“)`);
    const m = ID.exec(id);
    if (!m) err(ort, `id „${id}“ hat nicht die Form xx-0001 bzw. fr-xx-0001 (Präfix fr, es, it, no oder nl)`);
    else {
      const p = `${m[1] ? m[1] + "-" : ""}${m[2]}`;
      if (praefix && p !== praefix) err(ort, `id-Präfix ${p} statt ${praefix} wie in der ersten Zeile`);
      praefix ??= p;
      const sprachePraefix = m[1] ?? "en";
      if (!lesen && lang && sprachePraefix !== lang) err(ort, `id ${id} passt nicht zur Sprache ${lang} (Präfix ${lang === "en" ? "ohne" : lang + "-"})`);
    }
    if (!de) err(ort, "Deutsch fehlt");
    if (!antwort && !lesen) err(ort, "Antwort fehlt");
    if (niveau && !LEVELS.has(niveau)) err(ort, `Niveau „${niveau}“ ist keins von A1 … C2`);
    if (!niveau && !lesen) warn(ort, "kein Niveau");
    if (!themen) warn(ort, "kein Thema");
    if (/[()/]/.test(antwort ?? "")) warn(ort, `Antwort „${antwort}“ enthält Klammer oder Schrägstrich (wird vorgelesen)`);
    if (bspZiel && antwort && !lesen && !bspZiel.toLowerCase().includes(norm(antwort).replace(/^(to|le|la|les|l'|el|los|las|il|lo|gli|i) /, "").split(" ")[0].slice(0, 4))) {
      // nur grober Hinweis: Wortstamm sollte im Beispiel vorkommen
    }
    if (bspDe && !bspZiel && !lesen) warn(ort, "deutsches Beispiel ohne Beispiel in der Zielsprache");
    if (imDatei.has(schluessel)) err(ort, `„${de} – ${antwort}“ steht doppelt in dieser Datei (der Parser würde die Zeile verwerfen)`);
    imDatei.add(schluessel);
  });

  if (!pruefen) continue;
  const q = quellen.get(datei);
  if (!q) warn(datei, `steht noch nicht in katalog.json (${anzahl} Wörter)`);
  else if (q.count !== anzahl) err(datei, `katalog.json sagt count ${q.count}, die Datei hat ${anzahl} Wörter`);
  else if ((lang ?? "en") !== (q.lang ?? "en") && !datei.includes("lesen-")) err(datei, `Sprache ${lang} passt nicht zu katalog.json (${q.lang ?? "en"})`);
}

for (const q of katalog.words) if (!existsSync(join(ROOT, q.file))) err("katalog.json", `Datei ${q.file} fehlt`);

// ---------- Aliase ----------
const aliase = leseAliase();
if (aliase.size || katalog.aliases) {
  const a = katalog.aliases;
  if (!a) err("katalog.json", `aliases fehlt, ${ALIAS_DATEI} hat ${aliase.size} Zeilen – node scripts/aliase.mjs`);
  else if (a.file !== ALIAS_DATEI || a.count !== aliase.size || !Number.isInteger(a.version))
    err("katalog.json", `aliases muss lauten { file: "${ALIAS_DATEI}", version: <Zahl>, count: ${aliase.size} }`);
  for (const [alias, haupt] of aliase) {
    const ort = `${ALIAS_DATEI}: ${alias}`;
    if (!ids.has(alias)) err(ort, "Alias-ID gibt es in keiner Wortdatei");
    if (!ids.has(haupt)) err(ort, `Haupt-ID ${haupt} gibt es in keiner Wortdatei`);
    if (alias === haupt) err(ort, "zeigt auf sich selbst");
    if (aliase.has(haupt)) err(ort, `Haupt-ID ${haupt} ist selbst ein Alias (Kette)`);
    if (ids.has(alias) && ids.has(haupt) && paarVon.get(alias) !== paarVon.get(haupt))
      warn(ort, `Wortpaar weicht von ${haupt} ab (${paarVon.get(alias)} / ${paarVon.get(haupt)}) – gewollt?`);
  }
}

// ---------- Dubletten über Dateien hinweg ----------
const mehrfach = [...paare.entries()].filter(([, v]) => new Set(v.map((x) => x.datei)).size > 1);
/** Noch offen: mehr als eine ID der Gruppe ist kein Alias, das Wort stünde in der App mehrfach */
const offen = (v) => v.filter((x) => !aliase.has(x.id)).length > 1;
const hauptIds = new Set(aliase.values());
const ohneAlias = mehrfach.filter(([, v]) => offen(v));
let neueDubletten = 0;
for (const [k, v] of ohneAlias) {
  const betroffen = nurDateien.length ? v.filter((x) => nurDateien.includes(x.datei)) : [];
  if (betroffen.length) {
    neueDubletten++;
    const [, de, antwort] = k.split("|");
    warn(betroffen.map((x) => x.datei).join(", "), `„${de} – ${antwort}“ steht schon im Katalog als ${v.filter((x) => !betroffen.includes(x)).map((x) => x.id).join(", ")} – weglassen oder mit node scripts/aliase.mjs als Alias führen`);
  }
}
if (!nurDateien.length && ohneAlias.length) warn("Dubletten", `${ohneAlias.length} Wortpaare in mehreren Dateien ohne Alias – node scripts/aliase.mjs`);
if (DUBLETTEN) {
  console.log("\n# Dubletten: Wortpaar → Haupt-ID ← weitere IDs (* = noch ohne Alias)");
  for (const [k, v] of mehrfach) {
    const h = v.find((x) => hauptIds.has(x.id)) ?? hauptVorschlag(v);
    console.log(`${offen(v) ? "* " : ""}${k.replace(/\|/g, " | ")}  →  ${h.id}  ←  ${v.filter((x) => x !== h).map((x) => x.id).join(", ")}`);
  }
}

// ---------- Formen ----------
const formenDir = join(ROOT, "formen");
let formen = 0;
if (existsSync(formenDir)) {
  for (const f of readdirSync(formenDir).filter((x) => x.endsWith(".txt"))) {
    const datei = `formen/${f}`;
    if (nurDateien.length && !nurDateien.includes(datei)) continue;
    const lang = f.replace(".txt", "");
    if (!lemmas[lang]) {
      err(datei, "Dateiname muss de.txt, en.txt, fr.txt, es.txt, it.txt, no.txt oder nl.txt sein");
      continue;
    }
    let kopf = false;
    const gesehen = new Set();
    readFileSync(join(formenDir, f), "utf8").split(/\r?\n/).forEach((roh, i) => {
      const ort = `${datei}:${i + 1}`;
      const zeile = roh.trim();
      if (!zeile || zeile.startsWith("#")) return;
      const t = zeile.split(";").map((x) => x.trim());
      if (!kopf) {
        kopf = true;
        if (zeile.replace(/\s/g, "") !== "Form;Grundform;Art") err(ort, "Kopfzeile muss lauten: Form; Grundform; Art");
        return;
      }
      formen++;
      if (t.length !== 3 || t.some((x) => !x)) return err(ort, "genau drei gefüllte Felder: Form; Grundform; Art");
      const [form, grund] = t;
      if (norm(form) === norm(grund)) err(ort, "Form gleich Grundform – Zeile weglassen");
      const k = `${norm(form)}|${norm(grund)}`;
      if (gesehen.has(k)) err(ort, `„${form} → ${grund}“ steht doppelt`);
      gesehen.add(k);
      const g = norm(grund.replace(/^to /i, ""));
      if (!lemmas[lang].has(g) && !lemmas[lang].has(norm(grund))) warn(ort, `Grundform „${grund}“ steht nicht im Katalog (${lang})`);
    });
  }
}

// ---------- Karten (Wissen, Grammatik) ----------
// Kopfzeile, Pflichtfelder, eindeutige IDs, count; Kartenlisten zeigen nur auf vorhandene Karten oder Wörter
let karten = 0;
const kartenIds = new Set();
for (const q of katalog.cards ?? []) {
  const pfad = join(ROOT, q.file);
  if (!existsSync(pfad)) {
    err("katalog.json", `Datei ${q.file} fehlt`);
    continue;
  }
  let kopf = null;
  let n = 0;
  readFileSync(pfad, "utf8").split(/\r?\n/).forEach((roh, i) => {
    const zeile = roh.trim();
    const ort = `${q.file}:${i + 1}`;
    if (!zeile || zeile.startsWith("#")) return;
    const f = zeile.split(";").map((x) => x.trim());
    if (!kopf) {
      kopf = f.map((x) => x.toLowerCase());
      for (const pflicht of ["id", "antwort"]) if (!kopf.includes(pflicht)) err(ort, `Spalte „${pflicht}“ fehlt in der Kopfzeile`);
      if (!kopf.includes("frage") && !kopf.includes("angabe")) err(ort, "Spalte „Frage“ oder „Angabe“ fehlt in der Kopfzeile");
      return;
    }
    const feld = (name) => f[kopf.indexOf(name)] ?? "";
    const id = feld("id");
    if (!/^[a-z]{2}(-[a-z]{2})?-\d{4}$/.test(id)) err(ort, `ungültige id „${id}“`);
    if (kartenIds.has(id) || ids.has(id)) err(ort, `id ${id} doppelt`);
    kartenIds.add(id);
    if (!(feld("frage") || feld("angabe"))) err(ort, "Frage fehlt");
    if (!feld("antwort")) err(ort, "Antwort fehlt");
    if (q.kind === "form" && !feld("stichwort")) err(ort, "Stichwort fehlt");
    if (feld("niveau") && !LEVELS.has(feld("niveau"))) err(ort, `Niveau „${feld("niveau")}“`);
    n++;
  });
  if (n !== q.count) err("katalog.json", `${q.file}: count ${q.count}, in der Datei ${n}`);
  karten += n;
}
for (const l of katalog.cardLists ?? []) {
  const fehlend = (l.ids ?? []).filter((id) => !kartenIds.has(id) && !ids.has(id));
  if (fehlend.length) err("katalog.json", `Liste ${l.id}: ${fehlend.length} unbekannte IDs (${fehlend.slice(0, 3).join(", ")} …)`);
  if (l.count !== (l.ids ?? []).length) err("katalog.json", `Liste ${l.id}: count ${l.count}, IDs ${(l.ids ?? []).length}`);
}

// ---------- Grundschulmodus: `kid` an Listen ----------
// Pfad aus Namen mit „/“ getrennt (oberste Ebene = Kachel), optional Anzeigename und Kurzname für den Zahlenknopf
for (const l of [...(katalog.lists ?? []), ...(katalog.cardLists ?? [])]) {
  if (l.kid === undefined) continue;
  const { path, name, short, modes, image, inOrder, questionImages, ...rest } = l.kid;
  // Bilder je Frage: bilder/fragen/<ID>.webp für jede Karte der Liste (scripts/bilder.mjs --fragen)
  if (questionImages !== undefined && questionImages !== true) err("katalog.json", `Liste ${l.id}: kid.questionImages nur true`);
  if (questionImages === true) {
    const ohne = (l.ids ?? []).filter((id) => !existsSync(join(ROOT, "bilder", "fragen", `${id}.webp`)));
    if (!l.ids) err("katalog.json", `Liste ${l.id}: kid.questionImages braucht feste IDs`);
    else if (ohne.length) err("katalog.json", `Liste ${l.id}: ${ohne.length} Fragen ohne Bild unter bilder/fragen/ (${ohne.slice(0, 3).join(", ")} …)`);
  }
  // Modi: Anhören, Selbst vorlesen, Quiz – ohne Angabe nur einer (Leselisten Vorlesen, sonst Quiz)
  if (modes !== undefined && (!Array.isArray(modes) || !modes.length || modes.some((m) => !["listen", "read", "quiz"].includes(m)) || new Set(modes).size !== modes.length))
    err("katalog.json", `Liste ${l.id}: kid.modes nur aus listen, read, quiz, ohne doppelte`);
  if (Array.isArray(modes) && modes.includes("quiz") && l.task === "read") err("katalog.json", `Liste ${l.id}: Leseliste ohne Quiz (kid.modes)`);
  // Bild: Datei im Repo (bilder/…), wird mit der Webseite ausgeliefert
  if (image !== undefined && (typeof image !== "string" || !/^bilder\/[\w\-./]+\.(png|jpe?g|webp)$/.test(image) || image.includes("..") || !existsSync(join(ROOT, image))))
    err("katalog.json", `Liste ${l.id}: kid.image „${image}“ fehlt oder ist kein Bild unter bilder/`);
  if (inOrder !== undefined && inOrder !== true) err("katalog.json", `Liste ${l.id}: kid.inOrder nur true`);
  if (inOrder && !l.ids) err("katalog.json", `Liste ${l.id}: kid.inOrder braucht feste IDs`);
  const teile = typeof path === "string" ? path.split("/") : [];
  if (!teile.length || teile.some((t) => !t.trim() || t !== t.trim())) err("katalog.json", `Liste ${l.id}: kid.path „${path}“ ungültig`);
  if (name !== undefined && (typeof name !== "string" || !name.trim())) err("katalog.json", `Liste ${l.id}: kid.name leer`);
  if (short !== undefined && (typeof short !== "string" || !short.trim() || short.length > 5)) err("katalog.json", `Liste ${l.id}: kid.short höchstens 5 Zeichen`);
  if (Object.keys(rest).length) err("katalog.json", `Liste ${l.id}: kid kennt ${Object.keys(rest).join(", ")} nicht`);
}

console.log(
  `\n${dateien.length} Wortdateien, ${woerter} Wörter, ${mehrfach.length} Wortpaare in mehreren Dateien` +
    (nurDateien.length ? `, davon ${neueDubletten} in den geprüften Dateien` : "") +
    `${formen ? `, ${formen} Formen` : ""}${karten ? `, ${karten} Karten` : ""}. ${fehler} Fehler, ${hinweise} Hinweise.`,
);
process.exit(fehler ? 1 : 0);

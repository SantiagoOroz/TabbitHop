/**
 * Import of chord sheets (Cifra Club format) into the library, plus the helpers that let the
 * app receive a page from Cifra Club: a search link, a pasted URL, and a bookmarklet that runs
 * on the Cifra Club page and opens the app with the page text in the URL hash.
 *
 * Cifra Club blocks requests from other sites, so the app never downloads the page itself.
 */
import type { CifraInfo, SongFile, SongRecord } from '../core/contracts';
import { getSong, listSongs, newSongRecord, saveSong } from '../db';
import { cifraToAlphaTex, parseCifra, type ParsedCifra } from './cifra';
import { cifraTempo, strumPattern } from './builtin/tempos';
import { easyDiffers, easyVersion, songDifficulty, type Difficulty, type EasyVersion } from './difficulty';
import { t } from '../i18n';

export interface CifraImportInput {
  raw: string;
  title?: string;
  artist?: string;
  url?: string | null;
  builtinId?: string;
  /** Version for a new song (default 'facil'). Ignored when the song already exists. */
  version?: 'facil' | 'original';
}

export interface HashPayload {
  raw: string;
  title?: string;
  artist?: string;
  url?: string;
}

const HASH_PREFIX = '#cifra=';

/** Lowercase, without accents, for comparing titles. */
function comparable(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
}

/** Characters that are not allowed in file names on Windows. */
function safeFileName(title: string): string {
  return title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'cancion';
}

/**
 * Imports a chord sheet as a song (folder "Cifra Club", or "Incluidas" for built-in songs).
 * If the same song is already in the library (same builtin id, same source URL, or same
 * title and artist), that record is updated instead: its tab, chord sheet, id, attempts and
 * other files are kept. Returns the song id.
 */
export async function importCifra(input: CifraImportInput): Promise<number> {
  const parsed = parseCifra(input.raw, { title: input.title, artist: input.artist });
  const title = parsed.title.trim() || 'Sin título';
  const artist = parsed.artist.trim();
  const url = input.url ?? null;

  const songs0 = await listSongs();
  const existing0 = songs0.find(
    (s) =>
      (input.builtinId !== undefined && s.cifra?.builtinId === input.builtinId) ||
      (url !== null && s.cifra?.sourceUrl === url) ||
      (s.cifra !== undefined &&
        comparable(s.title) === comparable(title) &&
        comparable(s.artist) === comparable(artist)),
  );
  // Existing songs keep their version; missing = 'facil'.
  const version: 'facil' | 'original' = existing0
    ? existing0.cifra?.version ?? 'facil'
    : input.version ?? 'facil';
  const tabParsed = version === 'facil' ? easyVersion(parsed).parsed : parsed;
  const alphaTex = cifraToAlphaTex(tabParsed, {
    tempo: cifraTempo(input.builtinId ?? existing0?.cifra?.builtinId),
    strum: strumPattern(existing0?.cifra?.strum, input.builtinId ?? existing0?.cifra?.builtinId),
  });

  const tabFile: SongFile = {
    role: 'tab',
    name: `${safeFileName(title)}.atex`,
    blob: new Blob([alphaTex], { type: 'text/plain' }),
  };
  const cifra: CifraInfo = {
    text: parsed.text,
    key: parsed.key,
    capo: parsed.capo,
    tuning: parsed.tuning,
    tuningName: parsed.tuningName,
    sourceUrl: url,
    version,
    ...(existing0?.cifra?.strum ? { strum: existing0.cifra.strum } : {}),
    ...(input.builtinId ? { builtinId: input.builtinId } : {}),
  };

  // Only chord-sheet songs match by title: never put an .atex in front of a song's own Guitar Pro file.
  const existing = existing0;

  if (existing && existing.id !== undefined) {
    const others = existing.files.filter(
      (f) => !(f.role === 'tab' && /\.(atex|alphatex)$/i.test(f.name)),
    );
    await saveSong({
      ...existing,
      title,
      artist,
      files: [tabFile, ...others],
      cifra,
    });
    return existing.id;
  }

  const record: SongRecord = newSongRecord({
    title,
    artist,
    folder: input.builtinId ? 'Incluidas' : 'Cifra Club',
    files: [tabFile],
    cifra,
  });
  return saveSong(record);
}

/** Replaces the stored tab of a chord-sheet song with the chosen version. Keeps the original text. */
export async function setCifraVersion(
  songId: number,
  version: 'facil' | 'original',
  strum?: 'x4' | 'x1' | 'song',
): Promise<void> {
  const rec = await getSong(songId);
  if (!rec || !rec.cifra) throw new Error(t('La canción no tiene cifra.'));
  const title = rec.title.trim() || 'Sin título';
  const parsed = parseCifra(rec.cifra.text, { title: rec.title, artist: rec.artist });
  const tab = version === 'facil' ? easyVersion(parsed).parsed : parsed;
  const tabFile: SongFile = {
    role: 'tab',
    name: `${safeFileName(title)}.atex`,
    blob: new Blob([cifraToAlphaTex(tab, { tempo: cifraTempo(rec.cifra.builtinId), strum: strumPattern(strum ?? rec.cifra.strum, rec.cifra.builtinId) })], { type: 'text/plain' }),
  };
  const others = rec.files.filter((f) => !(f.role === 'tab' && /\.(atex|alphatex)$/i.test(f.name)));
  await saveSong({ ...rec, files: [tabFile, ...others], cifra: { ...rec.cifra, version, strum: strum ?? rec.cifra.strum } });
}

export interface CifraVersionData {
  /** Parsed original text (with the song's capo, key and tuning from the stored info). */
  original: ParsedCifra;
  easy: EasyVersion;
  /** Version in use: parsed is the sheet the user sees and plays. */
  version: 'facil' | 'original';
  parsed: ParsedCifra;
  /** Difficulty of the version in use. */
  difficulty: Difficulty;
  /** Difficulty of the easy version. */
  easyDifficulty: Difficulty;
  /** Difficulty of the original version. */
  originalDifficulty: Difficulty;
  /** False when the easy version is the same as the original (nothing to simplify). */
  hasEasy: boolean;
}

/** Parses a stored chord sheet once and works out both versions and their difficulty. */
export function cifraVersionData(info: CifraInfo): CifraVersionData {
  const original = parseCifra(info.text);
  // The stored info is authoritative for capo, key and tuning.
  original.capo = info.capo;
  original.key = info.key;
  original.tuning = [...info.tuning];
  original.tuningName = info.tuningName;
  const easy = easyVersion(original);
  const version = info.version ?? 'facil';
  const originalDifficulty = songDifficulty(original);
  return {
    original,
    easy,
    version,
    parsed: version === 'original' ? original : easy.parsed,
    difficulty: version === 'original' ? originalDifficulty : easy.difficulty,
    easyDifficulty: easy.difficulty,
    originalDifficulty,
    hasEasy: easyDiffers(original, easy),
  };
}

/** True for a http(s) link to cifraclub.com.br or cifraclub.com (any subdomain). */
export function isCifraClubUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return /(^|\.)cifraclub\.(com\.br|com)$/i.test(url.hostname);
}

/** Cifra Club's own search page for a query. */
export function cifraClubSearchUrl(query: string): string {
  return `https://www.cifraclub.com.br/?q=${encodeURIComponent(query)}`;
}

/**
 * Reads the payload that the bookmarklet puts in the hash: `#cifra=<encodeURIComponent(JSON)>`
 * with JSON `{ t: title, a: artist, u: url, x: text }`. Returns null when the hash is not a
 * valid payload. Never throws.
 */
export function readHashPayload(hash: string): HashPayload | null {
  try {
    if (!hash.startsWith(HASH_PREFIX)) return null;
    const data: unknown = JSON.parse(decodeURIComponent(hash.slice(HASH_PREFIX.length)));
    if (!data || typeof data !== 'object') return null;
    const p = data as Record<string, unknown>;
    if (typeof p.x !== 'string' || p.x.trim() === '') return null;
    const out: HashPayload = { raw: p.x };
    if (typeof p.t === 'string' && p.t.trim() !== '') out.title = p.t.trim();
    if (typeof p.a === 'string' && p.a.trim() !== '') out.artist = p.a.trim();
    if (typeof p.u === 'string' && isCifraClubUrl(p.u)) out.url = p.u;
    return out;
  } catch {
    return null;
  }
}

/**
 * A `javascript:` link for the bookmarklet. Run on a Cifra Club song page, it reads the
 * title, artist, URL and chord sheet, and opens `appUrl` with them in the hash.
 * The code is percent-encoded, which browsers decode before running a javascript: URL.
 */
export function bookmarkletHref(appUrl: string): string {
  const code = `(function(){
var h1=document.querySelector('h1');
var pre=document.querySelector('pre');
if(!pre){alert(${JSON.stringify(t('Abre la página de una canción de Cifra Club (la que muestra los acordes).'))});return;}
var t=h1?h1.innerText.trim():'';
var a='';
var hs=document.querySelectorAll('h1,h2');
var seen=false;
for(var i=0;i<hs.length;i++){
if(hs[i].tagName==='H1')seen=true;
else if(seen){a=hs[i].innerText.trim();break;}
}
var kinds={};
var hdr=[];
var re=/^(Tom|Tono|Key|Capotraste|Cejilla|Capo|Afina\\S*|Tuning)\\s*(:|na\\s|en\\s)\\s*\\S/i;
var lines=document.body.innerText.split('\\n');
for(var j=0;j<lines.length;j++){
var line=lines[j].trim();
var m=re.exec(line);
if(!m)continue;
var w=m[1].toLowerCase();
var k=(w==='tom'||w==='tono'||w==='key')?'key':((w==='capo'||w==='capotraste'||w==='cejilla')?'capo':'tuning');
if(kinds[k])continue;
kinds[k]=true;
hdr.push(line);
}
var body=(pre.innerText||pre.textContent||'').replace(/\\u200b/g,'');
var x=(hdr.length?hdr.join('\\n')+'\\n\\n':'')+body;
var p={t:t,a:a,u:location.href.split('#')[0].split('?')[0],x:x};
window.open(${JSON.stringify(appUrl)}+'#cifra='+encodeURIComponent(JSON.stringify(p)),'_blank');
})();`;
  return 'javascript:' + encodeURIComponent(code);
}

/**
 * Tempo (BPM) at which each built-in chord sheet is practised. A chord sheet has one chord
 * per bar of four beats, so this is the song's real pulse adjusted so that the chord changes
 * fall where they do in the recording. Approximate: the speed control goes up to 200 %.
 * Unknown songs (imported from Cifra Club) use DEFAULT_CIFRA_TEMPO.
 */
export const DEFAULT_CIFRA_TEMPO = 100;

/**
 * Strum pattern of one bar, in eighths (see CifraStrum). Fuego: measured on the guitar intro of
 * the bundled recording.
 */
const STRUMS: Record<string, string> = {
  'intoxicados/fuego': 'D-DU-UDU',
};

/** The song's own strum pattern, or null when it is not known. */
export function songStrum(builtinId: string | undefined): string | null {
  return builtinId ? STRUMS[builtinId] ?? null : null;
}

/** Pattern to write in the tab for the player's choice (default: the song's own rhythm if known). */
export function strumPattern(choice: 'x4' | 'x1' | 'song' | undefined, builtinId: string | undefined): string {
  if (choice === 'x4' || choice === 'x1') return choice;
  return songStrum(builtinId) ?? 'x4';
}

const TEMPOS: Record<string, number> = {
  'intoxicados/fuego': 120,
  'andres-calamaro/cuando-no-estas': 72,
  'callejeros/creo': 76,
  'intoxicados/nunca-quise': 82,
  'los-autenticos-decadentes/loco-me-volvio-loco': 130,
  'andres-calamaro/flaca': 112,
  'almendra/plegaria-para-un-nino-dormido': 66,
  'la-vela-puerca/para-no-verme-mas': 140,
  'ciro-los-persas/me-gusta': 100,
  'the-smiths/back-to-the-old-house': 120,
  'arbol/el-fantasma': 90,
  'los-caligaris/kilometros': 163,
  'harry-styles/sign-of-the-times': 119,
  'arctic-monkeys/505': 140,
  'enanitos-verdes/lamento-boliviano': 124,
  'john-lennon/beautiful-boy-darling-boy': 76,
  'america/a-horse-with-no-name': 126,
  'los-piojos/verano-del-92': 124,
  'creedence-clearwater-revival/bad-moon-rising': 178,
  'john-denver/leaving-on-a-jet-plane': 100,
  'intoxicados/se-fue-al-cielo': 90,
  'callejeros/una-nueva-noche-fria': 70,
  'bob-marley/three-little-birds': 148,
  'bob-dylan/knockin-on-heavens-door': 136,
  'los-fabulosos-cadillacs/vasos-vacios': 110,
  'green-day/good-riddance-time-of-your-life': 94,
  'andres-calamaro/estadio-azteca': 76,
  'tradicional/bella-ciao': 120,
  'tradicional/cielito-lindo': 110,
  'tradicional/la-cucaracha': 120,
  'joseito-fernandez/guantanamera': 100,
  'santana/oye-como-va': 98,
  'ritchie-valens/la-bamba': 150,
  'the-beatles/twist-and-shout': 124,
  'the-troggs/wild-thing': 100,
  'the-kingsmen/louie-louie': 120,
  'the-beatles/eleanor-rigby': 137,
  'the-beatles/love-me-do': 148,
  'lynyrd-skynyrd/sweet-home-alabama': 98,
  'johnny-cash/ring-of-fire': 108,
  'you-are-my-sunshine/you-are-my-sunshine': 96,
  'ben-e-king/stand-by-me': 118,
  'john-denver/take-me-home-country-roads': 82,
  'van-morrison/brown-eyed-girl': 148,
  'the-cranberries/zombie': 84,
  'jimi-hendrix/hey-joe': 80,
};

export function cifraTempo(builtinId?: string): number {
  return (builtinId && TEMPOS[builtinId]) || DEFAULT_CIFRA_TEMPO;
}

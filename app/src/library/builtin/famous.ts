/** Famous English-language songs, only so the list looks familiar: key and main chords, no lyrics. */
import type { BuiltinCifra } from './cifras';

function song(artist: string, slug: string, title: string, name: string, text: string): BuiltinCifra {
  return { id: `${artist}/${slug}`, title, artist: name, url: `https://www.cifraclub.com.br/${artist}/${slug}/`, text: text.trim() };
}

export const FAMOUS_CIFRAS: readonly BuiltinCifra[] = [
  song('oasis', 'wonderwall', 'Wonderwall', 'Oasis', 'Tom: Em\nCapo: 1\n\n[Verse]\nEm7 G Dsus4 A7sus4\n\n[Chorus]\nCadd9 Dsus4 A7sus4 A7sus4'),
  song('the-beatles', 'let-it-be', 'Let It Be', 'The Beatles', 'Tom: C\n\n[Verse]\nC G Am F\n\n[Chorus]\nAm G F C\n\n[Chorus 2]\nC G F C'),
  song('eagles', 'hotel-california', 'Hotel California', 'Eagles', 'Tom: Bm\n\n[Verse]\nBm F# A E\n\n[Verse 2]\nG D Em F#\n\n[Chorus]\nG D F# Bm'),
  song('the-beatles', 'yesterday', 'Yesterday', 'The Beatles', 'Tom: F\n\n[Verse]\nF Em A7 Dm\n\n[Verse 2]\nBb C F'),
  song('john-lennon', 'imagine', 'Imagine', 'John Lennon', 'Tom: C\n\n[Verse]\nC Cmaj7 F\n\n[Chorus]\nF Am Dm G'),
  song('leonard-cohen', 'hallelujah', 'Hallelujah', 'Leonard Cohen', 'Tom: C\n\n[Verse]\nC Am C Am\n\n[Verse 2]\nF G C G\n\n[Chorus]\nF G Am F\n\n[Chorus 2]\nG E7 Am'),
  song('ed-sheeran', 'perfect', 'Perfect', 'Ed Sheeran', 'Tom: G\n\n[Verse]\nG Em C D\n\n[Chorus]\nEm C G D'),
  song('vance-joy', 'riptide', 'Riptide', 'Vance Joy', 'Tom: Am\nCapo: 1\n\n[Verse]\nAm G C C\n\n[Chorus]\nAm G C C'),
  song('jason-mraz', 'im-yours', "I'm Yours", 'Jason Mraz', 'Tom: B\n\n[Verse]\nB F# G#m E\n\n[Chorus]\nB F# G#m E'),
  song('adele', 'someone-like-you', 'Someone Like You', 'Adele', 'Tom: A\n\n[Verse]\nA E F#m D\n\n[Chorus]\nA E F#m D'),
  song('tom-petty', 'free-fallin', "Free Fallin'", 'Tom Petty', 'Tom: D\n\n[Verse]\nD Dsus4 D Dsus4\n\n[Chorus]\nA G D D'),
  song('pink-floyd', 'wish-you-were-here', 'Wish You Were Here', 'Pink Floyd', 'Tom: G\n\n[Intro]\nEm7 G Em7 G\n\n[Verse]\nEm7 G Em7 G\n\n[Verse 2]\nEm7 A7sus4 G'),
  song('guns-n-roses', 'sweet-child-o-mine', "Sweet Child O' Mine", "Guns N' Roses", 'Tom: D\n\n[Intro]\nD C G D\n\n[Chorus]\nC G D D'),
  song('deep-purple', 'smoke-on-the-water', 'Smoke on the Water', 'Deep Purple', 'Tom: G\n\n[Riff]\nG Bb C G Bb Db C'),
  song('bob-dylan', 'blowin-in-the-wind', "Blowin' in the Wind", 'Bob Dylan', 'Tom: C\n\n[Verse]\nC F C F\n\n[Chorus]\nC F G G'),
  song('the-beatles', 'hey-jude', 'Hey Jude', 'The Beatles', 'Tom: F\n\n[Verse]\nF C C7 F\n\n[Bridge]\nF7 Bb F C F'),
  song('led-zeppelin', 'stairway-to-heaven', 'Stairway to Heaven', 'Led Zeppelin', 'Tom: Am\n\n[Intro]\nAm Am/G# C/G D/F#\n\n[Verse]\nFmaj7 G Am Am'),
  song('metallica', 'nothing-else-matters', 'Nothing Else Matters', 'Metallica', 'Tom: Em\n\n[Verse]\nEm D C G\n\n[Chorus]\nB7 Em'),
  song('eric-clapton', 'wonderful-tonight', 'Wonderful Tonight', 'Eric Clapton', 'Tom: G\n\n[Verse]\nG D C D\n\n[Chorus]\nC D G D'),
  song('oasis', 'dont-look-back-in-anger', "Don't Look Back In Anger", 'Oasis', 'Tom: C\n\n[Verse]\nC G Am E\n\n[Verse 2]\nF G C C'),
  song('radiohead', 'creep', 'Creep', 'Radiohead', 'Tom: G\n\n[Verse]\nG B C Cm'),
  song('u2', 'with-or-without-you', 'With or Without You', 'U2', 'Tom: D\n\n[Verse]\nD A Bm G'),
  song('plain-white-ts', 'hey-there-delilah', 'Hey There Delilah', "Plain White T's", 'Tom: D\n\n[Verse]\nD F#m D F#m\n\n[Chorus]\nBm G Bm G A'),
  song('old-crow-medicine-show', 'wagon-wheel', 'Wagon Wheel', 'Old Crow Medicine Show', 'Tom: G\n\n[Verse]\nG D Em C\n\n[Chorus]\nG D C C'),
  song('bruno-mars', 'count-on-me', 'Count on Me', 'Bruno Mars', 'Tom: C\n\n[Verse]\nC Em F Am\n\n[Chorus]\nF C G Am'),
  song('passenger', 'let-her-go', 'Let Her Go', 'Passenger', 'Tom: C\n\n[Verse]\nC G Am F\n\n[Chorus]\nF C G Am'),
  song('ed-sheeran', 'thinking-out-loud', 'Thinking Out Loud', 'Ed Sheeran', 'Tom: D\n\n[Verse]\nD D/F# G A\n\n[Chorus]\nD D/F# G A'),
  song('coldplay', 'viva-la-vida', 'Viva La Vida', 'Coldplay', 'Tom: C\n\n[Verse]\nC D G Em\n\n[Chorus]\nC D G Em'),
  song('coldplay', 'yellow', 'Yellow', 'Coldplay', 'Tom: G\n\n[Verse]\nG D C C\n\n[Chorus]\nG D C C'),
  song('queen', 'dont-stop-me-now', "Don't Stop Me Now", 'Queen', 'Tom: F\n\n[Verse]\nF Am Dm Bb\n\n[Chorus]\nC Bb F'),
  song('fleetwood-mac', 'dreams', 'Dreams', 'Fleetwood Mac', 'Tom: F\n\n[Verse]\nFmaj7 G\n\n[Chorus]\nFmaj7 G Am'),
  song('the-police', 'every-breath-you-take', 'Every Breath You Take', 'The Police', 'Tom: A\n\n[Verse]\nA F#m D E'),
  song('bon-jovi', 'livin-on-a-prayer', "Livin' On A Prayer", 'Bon Jovi', 'Tom: Em\n\n[Verse]\nEm C D Em\n\n[Chorus]\nC D G D'),
  song('the-beatles', 'here-comes-the-sun', 'Here Comes the Sun', 'The Beatles', 'Tom: A\n\n[Verse]\nA D E D\n\n[Bridge]\nG D A E'),
  song('tracy-chapman', 'fast-car', 'Fast Car', 'Tracy Chapman', 'Tom: C\n\n[Verse]\nC G Em D'),
];

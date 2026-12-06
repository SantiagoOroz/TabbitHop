/**
 * Songs that ship with the app, so there is always something to practise even without
 * internet or when importing from Cifra Club fails. Taken from the user's Cifra Club
 * favourites (2026-12-02) plus very basic songs for beginners ("Para empezar"): key, capo,
 * tuning, chord progression per section and the main riffs. Lyrics only where noted. The text uses the same format as Cifra Club, so it goes through the
 * same parser (src/library/cifra.ts) as an imported song.
 */

import { FAMOUS_CIFRAS } from './famous';

export interface BuiltinCifra {
  /** Stable id (artist/song slug in Cifra Club). */
  id: string;
  title: string;
  artist: string;
  url: string;
  /** Cifra Club text: header lines (Tom, Capotraste, Afinação) and the body. */
  text: string;
}

const CC = 'https://www.cifraclub.com.br';

function song(path: string, title: string, artist: string, text: string): BuiltinCifra {
  return { id: path.replace(/^\/|\/$/g, ''), title, artist, url: `${CC}${path}`, text: text.trim() };
}

const OWN_CIFRAS: readonly BuiltinCifra[] = [
  song('/intoxicados/fuego/', 'Fuego', 'Intoxicados', String.raw`
Tom: D

[Intro]
D  A  G  A
D  A  G  A

[Primera Parte]
D  A  G  A
D  A  G  A
D                                   A                                   G                                   A
Esta vez es en serio                                                    No estoy mintiendo                  Algo se prende fuego
D                                   A                                   G                                   A
Se que mucha veces dije                                                 Que el lobo venia pero esta vez     El lobo esta aca
D                                   A                                   G                                   A
Se prende fuego                     Mi pelo mi piano                    Mis discos                          La ropa y el perro
D                                   Em                                  G                                   A
Puede ser que otra vez              No sea cierto pero                  Siento como el fuego                Me quema por dentro

[Segunda Parte]
D  A  G  A
D  A  G  A
D                                   A                                   G                                   A
Esta vez es en serio                                                    No estoy mintiendo                  Algo se prende fuego
D                                   A                                   G                                   A
Se que mucha veces dije                                                 Que el lobo venia pero esta vez     El lobo esta aca
D                                   A                                   G                                   A
Se prende fuego                     Mi pelo mi piano                    Mis discos                          La ropa y el perro
D                                   Em                                  G                                   A
Puede ser que otra vez              No sea cierto pero                  Siento como el fuego                Me quema por dentro
D  A  G  A
D  A  G  A

[Puente]
Bm                                  Em                                  G                                   A
Dame un balde de agua                                                   O de arena                          Pásame el matafuegos
F#m                                 F#m                                 G                                   A
El incendio esta cerca                                                  Y no voy a quemarme                 Sin antes pelear

[Tercera Parte]
D                                   A                                   G                                   A
Se prende fuego                     Mi pelo mi piano                    Mis discos                          La ropa y el perro
D                                   Em                                  G                                   A
Puede ser que otra vez              No sea cierto pero                  Siento como el fuego                Me quema por dentro
D                                   A                                   G                                   A
Fuego Fuego Fuego                   Fuego                               Fuego                               Fuego
D                                   A                                   G                                   A
Fuego Fuego Fuego                   Fuego                               Fuego                               Fuego

[Estribillo]
D                                   A                                   G                                   A
Estamos Enfermos                                                        Fuego                               Fuego
D                                   A                                   G                                   A
Estamos Enfermos                                                        Fuego                               Fuego
D                                   A                                   G                                   A
Fuego Fuego Fuego                   Fuego                               Fuego                               Fuego
D                                   A                                   G                                   A
Fuego Fuego Fuego                   Fuego                               Fuego                               Fuego
D                                   A                                   G                                   A
Estamos Enfermos                                                        Perdonennos                         Perdonennos
D                                   A                                   G                                   A
Estamos Enfermos                                                        Perdonennos                         Perdonennos
D                                   A                                   G                                   A
Fuego Fuego Fuego                   Fuego                               Fuego                               Fuego
D                                   A                                   G                                   A
Fuego Fuego Fuego                   Fuego                               Fuego                               Fuego
D                                   A                                   G                                   A
Estamos Enfermos                                                        Fuego                               Fuego
D                                   A                                   G                                   A
Estamos Enfermos                                                        Fuego                               Fuego

[Final]
D  A  D
`),

  song('/andres-calamaro/cuando-no-estas/', 'Cuando No Estás', 'Andrés Calamaro', String.raw`
Tom: C

[Intro] C  Am  C  Am

[Primeira Parte]
C  Am  C  Am
C  Dm  G
C  Am  C  Am
C  Am  Dm  G

[Refrão]
C  E7  Am  F
C  E7  F  G

[Tab - Interlúdio]
E|----------------------------------------------------|
B|----------------------------------------------------|
G|---------------5h7-5--------------------------------|
D|----------------------5h7-5-------------------------|
A|-----------------------------/5-3-------------------|
E|----------------------------------------------------|

E|----------------------------------------------------|
B|----------------------------------------------------|
G|------------------5--5h7p5--------------------------|
D|---------------/7----------7/-----------------------|
A|----------------------------------------------------|
E|----------------------------------------------------|

[Segunda Parte]
C  Am  C  Am
C  Am  Dm  G7

[Solo] C  E7  Am  F
       C  E7  F  G

[Final] C  E7  F  G
        C  E7  F  G  C
`),

  song('/callejeros/creo/', 'Creo', 'Callejeros', String.raw`
Tom: D

[Intro] G6  G9  D  A
        A2  A  A2

[Tab - Intro]
E|--0--0-0--0-0-0--5--5-5--5-5-5------------|
B|--0--0-0--0-0-0--0--0-0--0-0-0------------|
G|--0--0-0--0-0-0--0--0-0--0-0-0------------|
D|------------------------------------------|
A|------------------------------------------|
E|------------------------------------------|

E|--0--0-0--0-0-0--14-14-14-14--14-14-14----|
B|--0--0-0--0-0-0--0--0--0--0---0--0--0-----|
G|--0--0-0--0-0-0--0--0--0--0---0--0--0-----|
D|------------------------------------------|
A|------------------------------------------|
E|------------------------------------------|

E|--0--0-0--0-0-0--7-7-7-7--7-7-7-----------|
B|--0--0-0--0-0-0--0-0-0-0--0-0-0-----------| (2x)
G|--0--0-0--0-0-0--0-0-0-0--0-0-0-----------|
D|------------------------------------------|
A|------------------------------------------|
E|------------------------------------------|

[Primeira Parte]
G  D  A
G  D  A
Bm  F#m
G  D  A

[Refrão]
G  D  Bm  G  A
G  D  A  G  D

[Solo] Em  Bm  F#m  D  A

[Refrão Final]
G  D  Bm  G  A  G
D  A  G  D  A
G  D  Bm  G  A  G
D  A  G  D  G  D
`),

  song('/intoxicados/nunca-quise/', 'Nunca Quise', 'Intoxicados', String.raw`
Tom: A

[Intro] D  E  A
        D  E  A
        D  E  F#m
        Bm  E

[Tab - Intro]
E|------------------------------------------|
B|------------------------------------------|
G|---------9/11--13/14--11------------------| (2x)
D|------------------------------------------|
A|---------7/9---11/12--9-------------------|
E|------------------------------------------|

E|------------------------------------------|
B|------------------------------------------|
G|----9/7-6-----------4--6---7--4-----------|
D|------------------------------------------|
A|----7/5-4-----------2--4---5--2-----------|
E|------------------------------------------|

[Primeira Parte]
D  Bm  C#m  F#m
Bm  E  A  A7
D  Bm  C#m  F#m
Bm  E  A  A7

[Refrão]
D  E  A
D  E  A
D  E  A  F#m
Bm  E

[Interlúdio] D  E  A  D  E  A
             D  E  A  F#m  Bm  E
`),

  song('/los-autenticos-decadentes/loco-me-volvio-loco/', 'Loco (Tu Forma de Ser)', 'Los Auténticos Decadentes', String.raw`
Tom: A

[Intro] A  C#m7  Cm7  Bm7  E7
        A  C#m7  Cm7  Bm7  E7

[Primeira Parte]
A  C#m7  Cm7  Bm7  E7
A  C#m7  Cm7  Bm7  E7

[Refrão]
A  C#m7  Cm7  Bm7  E7
A  C#m7  Cm7  Bm7  E7

[Tab - Solo 1]
E|-12-12-12-10-10-10-9--9--9----9--10-9--10-|
B|-14-14-14-12-12-12-10-10-10---10-12-10-12-|
G|------------------------------------------|
D|------------------------------------------|
A|------------------------------------------|
E|------------------------------------------|

E|-12----12-12-14-12----12h14p12-11h13p11---|
B|-14----14-14-14-14----14-------13---------|
G|------------------------------------------|
D|------------------------------------------|
A|------------------------------------------|
E|------------------------------------------|

E|-10---10-10-9--7----7-7-5--4-4-4-5-5-5-7--|
B|-12---12-12-10-9----9-9-7--5-5-5-7-7-7-9--|
G|------------------------------------------|
D|------------------------------------------|
A|------------------------------------------|
E|------------------------------------------|

[Final] A  C#m7  Cm7  Bm7  E7  A
`),

  song('/andres-calamaro/flaca/', 'Flaca', 'Andrés Calamaro', String.raw`
Tom: G

[Intro] G  B7  Em  C
        G  D  G  D

[Tab - Solo Intro]
E|--------------------------------------------|
B|-3----------3-4------------4-5--------------|
G|----4-2---4--------4-2---4--------4-2---2-4-|
D|--------5--------------5--------------5-----|
A|--------------------------------------------|
E|--------------------------------------------|

E|--------------------------------------------|
B|-3-------------3-------------3--------------|
G|-----5-5-----4-----4-2---2-4------4-2-------|
D|-----------------------5--------------5-----|
A|--------------------------------------------|
E|--------------------------------------------|

[Refrão]
G  B7  Em  C
G  D  G  D

[Primeira Parte]
G  B7  Em  C
G  D  G  D

[Final] G  D  G  D
        G  B7  Em  C
        G  D  G  D
`),

  song('/almendra/plegaria-para-un-nino-dormido/', 'Plegaria para un niño dormido', 'Almendra', String.raw`
Tom: Em

[Intro]
E|-3-----3-----------------------|
B|----0-----0--------------------|
G|-------------------------------| (2x)
D|-------------------------------|
A|-2-----------------------------|
E|-------------------------------|

E|-1-----1-----1-----1-----0----|
B|----0-----0-----0-----0--0----|
G|-------------------------1----|
D|-2-----------2-----------2----|
A|-0-----------3-----------2----|
E|-------------------------0----|

[Primeira Parte]
Em  Em/G  C7M  B7(4)  B7
Em  Em/G  C7M  B7(4)  B7  G7M  Bm  F
E  Am  Am/G
F#7  D
G  C  D  G  C  D
C  D  G  C
Bm7  B7(4)  B7

[Tab - Solo]
E|----------------15-------19------------------------------------------|
B|-------------12----15-17----12--15h17-15-----------------------------|
G|-12-11-12-14-----------------------------16-14-12--12-14-16----------|
D|------------------------------------------------------------12-12-14-|
A|---------------------------------------------------------------------|
E|---------------------------------------------------------------------|
`),

  song('/la-vela-puerca/para-no-verme-mas/', 'Para No Verme Más', 'La Vela Puerca', String.raw`
Tom: Bb (com forma de A)
Capotraste: 1ª casa

[Intro] Am  G  C
        Am  G  C

[Primeira Parte]
Am  G  C  Am  G  C
Am  G  C  F  C
G  Am

[Refrão]
F  C  G
F  C  G
F  C  G
F  C  G
`),

  song('/ciro-los-persas/me-gusta/', 'Me Gusta', 'Ciro y los Persas', String.raw`
Tom: D

[Intro] A  Em  D  D4  D

[Primeira Parte]
A  Em  D  D4  D
A  Em  D  D4  D

[Refrão]
A  Em  D  D4  D
A  Em  D  D4  D

[Ponte]
G  C  G  C
Bm  F  D  D4  D

[Tab - Solo]
E|----------------------------------------------------|
B|-/14--14\12--12-12/10--10----10/12--14--------------|
G|----------------------------------------------------|
D|----------------------------------------------------|
A|----------------------------------------------------|
E|----------------------------------------------------|

E|----------------------------------------------------|
B|-17-17-17\15--15\14--14\12--12\10--10/12--12--12\10-|
G|----------------------------------------------------|
D|----------------------------------------------------|
A|----------------------------------------------------|
E|----------------------------------------------------|

[Final] A  Em  D
        A  Em  D  A
`),

  song('/the-smiths/back-to-the-old-house/', 'Back To The Old House', 'The Smiths', String.raw`
Tom: C

[Intro] C  Am7  F  C  Am7  F
        C  Am7  F  C

[Tab - Riff]
E|---------------------------------0------------------|
B|-0---1-1-------------------0---1--------------------|
G|-----------------0-2---0-------------------0-2---0--|
D|---2-----------2-----3-------2-----------2-----3----|
A|-3-------3-2-0-----3-------3-------3-2-0-----3------|
E|-----------------------3-------------------------3--|

E|-----------------0---------------0---------0--------|
B|-0---1---------1---1---0---1---3---3-1-3-----1---0--|
G|-------0---------------------------------2----------|
D|---2-----------------3-------2---------0-------3----|
A|-3-------3-2-0-----3-------3-----------------3------|
E|-----------------------3-------------------------3--|

[Primeira Parte]
D9  F  C  Am7  F
C  Am7  F  C  Am7  F  C

[Segunda Parte]
F9  G
F9  G
F9  G
Em7  C  D9

[Final] C  Am7  F  C  Am7  F
        C  Am7  F  C
`),

  song('/arbol/el-fantasma/', 'El Fantasma', 'Árbol', String.raw`
Tom: G

[Primeira Parte]
G  D/F#  Em  C
G  D/F#  Em  C

[Refrão]
G  D/F#  Em  C
G  D/F#  Em  C

[Interlúdio] G  D/F#  Am  D#º

[Tab - Interlúdio 1]
E|-8h10----8-10---8----8-------8--7----7------7--|
B|------12----------12---10-12------10---8-10----|
G|-----------------------------------------------|
D|-----------------------------------------------|
A|-----------------------------------------------|
E|-----------------------------------------------|

E|------7------7-----7-8--7-8-10--8-10-11--------|
B|-8-10---8-10----10-----------------------------|
G|-----------------------------------------------|
D|-----------------------------------------------|
A|-----------------------------------------------|
E|-----------------------------------------------|

[Refrão Final]
Bb  F/A  Gm  Eb
Bb  F/A  Gm  Eb
Bb  F/A  Cm  Gbº
`),

  song('/los-caligaris/kilometros/', 'Kilómetros', 'Los Caligaris', String.raw`
Tom: G

[Intro] G  Bm  C7M  D
        G  Bm  C7M  D

[Primeira Parte]
G  Bm  C  D  D7
G  Bm  C  D  D7
C  D  Bm  Em
A7  D  D7
G  D

[Refrão]
Am  D/A  G/D  F
C  D  Em
C  D  G

[Final] G  B  C  D
        G  B  C  Am  D
`),

  song('/harry-styles/sign-of-the-times/', 'Sign Of The Times', 'Harry Styles', String.raw`
Tom: F

[Intro] F  Dm  C

[Primeira Parte]
F  Dm  C
F  Dm  C

[Refrão]
F  Dm  C  C7

[Tab - Refrão]
E|-1/13--------------------------------------------|
B|-1/13----8h10-8----8-----------------------------|
G|----------------10---7---------9b7-9b7-9b7-5-----|
D|---------------------------------------------8-7-|
A|-------------------------------------------------|
E|-------------------------------------------------|

E|-------------------------------------------------|
B|-------------------------------------------------|
G|--------5h7-5------b9r7b9r7-5---5----------------|
D|----5h7-------7-5-------------7------------------|
A|-------------------------------------------------|
E|-------------------------------------------------|

[Ponte]
F  Dm  C  Bb
F  Dm  C  Bb

[Final] Bb  F
`),

  song('/arctic-monkeys/505/', '505', 'Arctic Monkeys', String.raw`
Tom: Dm

[Intro] Dm  Em  Dm  Em

[Refrão]
Dm  Em  Dm  Em
Dm  Em  Dm  Em

[Tab - Refrão]
E|-12-10--8--------------------------------------------|
B|-----------12--10------------------------------------|
G|-----------------------------------------------------| (4x)
D|-----------------------------------------------------|
A|-----------------------------------------------------|
E|-----------------------------------------------------|

E|-----------------------------------------------------|
B|-----------------------------------------------------|
G|-----------------------------------------------------|
D|-10-10-10-10\9-9-9--9-9-9-9/14-14-14-14-14-14-14-----|
A|-----------------------------------------------------|
E|-----------------------------------------------------|

E|-----------------------------------------------------|
B|-----------------------------------------------------|
G|-----------------------------------------------------|
D|-14-12--10--9------9--10-----------------------------|
A|---------------12------------------------------------|
E|-----------------------------------------------------|
`),

  song('/enanitos-verdes/lamento-boliviano/', 'Lamento Boliviano', 'Los Enanitos Verdes', String.raw`
Tom: Em

[Primeira Parte]
Em  Bm  Am  Em  B7
Em  Bm  Am  Em  B7

[Refrão]
Em  Bm  Am  Em  B7
Em  Bm  Am  Em  B7

[Solo] Em  Bm  Am  Em  B7

[Tab - Solo]
E|------------------------------------------|
B|-------7-8-7--------------7-8~------------|
G|-----9-------9----------7-----------------|
D|-/9------------9~-----9-------------------|
A|------------------------------------------|
E|------------------------------------------|

E|-------------------------------------12---|
B|----------------------------------12------|
G|-9p7-9/11-------------------14b16---------|
D|----------7----9p7~-----------------------|
A|------------------------------------------|
E|------------------------------------------|

[Final] Em  Bm  Em  Bm
        Am  Bm  Em  B7
`),

  song('/john-lennon/beautiful-boy-darling-boy/', 'Beautiful Boy (Darling Boy)', 'John Lennon', String.raw`
Tom: D

[Intro]
E|--7-5---2--0-----0--2----|
B|--7-5---3--0--3--0--3----|
G|--------------2----------|
D|-------------------------|
A|-------------------------|
E|-------------------------|

E|--7-5---2--0--2--0-------|
B|--7-5---3--0--3--0--3----|
G|--------------------2----|
D|-------------------------|
A|-------------------------|
E|-------------------------|

[Primeira Parte]
D  D6  D  D6
D  D6  D  D6
Em7  D  D6  D  D6
Em7  Bm

[Refrão]
Bm  Bm7M  Bm7  B7
G  D7  G  D7
G  D7  A7
`),

  // ---------------------------------------------------------------- Para empezar
  // Very basic songs (2-5 open chords, strummed, no lead), found on Cifra Club on 2026-12-02.

  song('/america/a-horse-with-no-name/', 'A Horse With No Name', 'America', String.raw`
Tom: Em

[Intro] Em  D6(9)/F#
        Em  D6(9)/F#

[Primeira Parte]
Em  D6(9)/F#  Em  D6(9)/F#
Em  D6(9)/F#  Em  D6(9)/F#

[Refrão]
Em  D6(9)/F#  Em  D6(9)/F#
Em  D6(9)/F#  Em  D6(9)/F#
`),

  song('/los-piojos/verano-del-92/', 'Verano del 92', 'Los Piojos', String.raw`
Tom: D

[Intro] G  D  A

[Primeira Parte]
D  A
A  D
D  A
A  D

[Refrão]
G  D  A
G  D  A
G  D  A
G  D  A
`),

  song('/creedence-clearwater-revival/bad-moon-rising/', 'Bad Moon Rising', 'Creedence Clearwater Revival', String.raw`
Tom: D

[Intro] D  A  G  D

[Primeira Parte]
D  A  G  D
D  A  G  D
D  A  G  D
D  A  G  D

[Refrão]
G  D
A  G  D
G  D
A  G  D
`),

  song('/john-denver/leaving-on-a-jet-plane/', 'Leaving On A Jet Plane', 'John Denver', String.raw`
Tom: G

[Primeira Parte]
G  C
G  C
G  C  D
G  C
G  C
G  C  D

[Refrão]
G  C
G  C
G  C  D
G  C
G  C
G  C  D
`),

  song('/intoxicados/se-fue-al-cielo/', 'Se Fue Al Cielo', 'Intoxicados', String.raw`
Tom: G

[Primeira Parte]
G  C  G
G  C  G
G  C  G
G  C  G

[Refrão]
D  D  G
D  C  G
`),

  song('/callejeros/una-nueva-noche-fria/', 'Una Nueva Noche Fría', 'Callejeros', String.raw`
Tom: D

[Primeira Parte]
G  D
A  G
D  A  G  D
G  D
A  G  D
A  G  D

[Refrão]
A  D  G
A  D  G
A  G
D  A  G  D
`),

  song('/bob-marley/three-little-birds/', 'Three Little Birds', 'Bob Marley', String.raw`
Tom: A

[Refrão]
A
D  A
A
D  A
A  E
D  A

[Primeira Parte]
A  E  A
D  A
A  E
D  A
`),

  song('/bob-dylan/knockin-on-heavens-door/', "Knockin' On Heaven's Door", 'Bob Dylan', String.raw`
Tom: G

[Primeira Parte]
G  D  Am
G  D  C
G  D  Am
G  D  C

[Refrão]
G  D  Am
G  D  C
G  D  Am
G  D  C
`),

  song('/los-fabulosos-cadillacs/vasos-vacios/', 'Vasos Vacíos', 'Los Fabulosos Cadillacs', String.raw`
Tom: G

[Primeira Parte]
G  Em  C  D
G  Em  C  D
G  Em  C  D
G  Em  C  D

[Estribillo]
C  G  D  Em
C  D  G  D
C  G  D  Em
C  D  G  D

[Final] C  G  Em  D
`),

  song('/green-day/good-riddance-time-of-your-life/', 'Good Riddance (Time Of Your Life)', 'Green Day', String.raw`
Tom: G

[Intro] G  C9  D
        G  C9  D

[Primeira Parte]
G  C9  D
G  C9  D
Em  D  C  G
Em  D  C  G

[Refrão]
Em  G
Em  G
Em  D

[Final] G  C9  D  G
`),

  song('/andres-calamaro/estadio-azteca/', 'Estadio Azteca', 'Andrés Calamaro', String.raw`
Tom: G

[Primeira Parte]
Em  C
G  B7
Em  C
G  B7  Em

[Refrão]
C  G
B7  Em
C  G
B7  Em
`),
  // ---------------------------------------------------------------- Muy fáciles
  // Added 2026-12-03 for a beginner: standard tuning, no capo, open chords only, strummed.
  // Progressions written from memory (simplified, no lyrics): check them against the song.

  // Public-domain hymn (words 1779), with its lyrics so the lyric line under the chords can be shown.
  song('/tradicional/amazing-grace/', 'Amazing Grace', 'Tradicional', String.raw`
Tom: G

[Estrofa 1]
G       G7         C         G
Amazing grace, how sweet the sound
G          Em        D
That saved a wretch like me
G      G7        C          G
I once was lost, but now am found
G          D         G
Was blind, but now I see

[Estrofa 2]
G    G7         C                  G
Twas grace that taught my heart to fear
G         Em       D
And grace my fears relieved
G   G7           C          G
How precious did that grace appear
G        D       G
The hour I first believed
`),

  song('/tradicional/bella-ciao/', 'Bella Ciao', 'Tradicional', String.raw`
Tom: Am

[Estrofa]
Am  Am  E7  Am
Am  Am  E7  Am
Am  Dm  Am  E7
Am  Dm  Am  E7  Am
`),

  song('/tradicional/cielito-lindo/', 'Cielito Lindo', 'Tradicional', String.raw`
Tom: G

[Estrofa]
G  D7  G  D7
G  C  G  D7  G

[Coro]
G  D7  G
G  C  G  D7  G
`),

  song('/tradicional/la-cucaracha/', 'La Cucaracha', 'Tradicional', String.raw`
Tom: C

[Estrofa]
C  C  G7  C
C  C  G7  C

[Coro]
C  G7  C
C  G7  C
`),

  song('/joseito-fernandez/guantanamera/', 'Guantanamera', 'Joseíto Fernández', String.raw`
Tom: C

[Estrofa]
C  G7  C  G7
C  G7  C

[Coro]
C  G7  C  G7
C  G7  C
`),

  song('/santana/oye-como-va/', 'Oye Como Va', 'Santana', String.raw`
Tom: Am

[Intro] Am  D
        Am  D

[Estrofa]
Am  D  Am  D
Am  D  Am  D
`),

  song('/ritchie-valens/la-bamba/', 'La Bamba', 'Ritchie Valens', String.raw`
Tom: D

[Estrofa]
D  G  A  G
D  G  A  G

[Coro]
D  G  A  G
D  G  A  D
`),

  song('/the-beatles/twist-and-shout/', 'Twist and Shout', 'The Beatles', String.raw`
Tom: D

[Estrofa]
D  G  A
D  G  A
D  G  A

[Coro]
D  G  A
D  G  A
`),

  song('/the-troggs/wild-thing/', 'Wild Thing', 'The Troggs', String.raw`
Tom: A

[Estrofa]
A  D  E  D
A  D  E  D

[Coro]
A  D  E  D
A  D  E  D
`),

  song('/the-kingsmen/louie-louie/', 'Louie Louie', 'The Kingsmen', String.raw`
Tom: A

[Estrofa]
A  D  Em  D
A  D  Em  D

[Coro]
A  D  Em  D
A  D  Em  D
`),

  song('/the-beatles/eleanor-rigby/', 'Eleanor Rigby', 'The Beatles', String.raw`
Tom: Em

[Estrofa]
Em  C  Em  C
Em  C  Em

[Coro]
C  Em  C  Em
C  Em
`),

  song('/the-beatles/love-me-do/', 'Love Me Do', 'The Beatles', String.raw`
Tom: G

[Estrofa]
G  C  G  C
G  C  D  C
G  C  G

[Coro]
G  C  G  C
G  C  D  G
`),

  song('/lynyrd-skynyrd/sweet-home-alabama/', 'Sweet Home Alabama', 'Lynyrd Skynyrd', String.raw`
Tom: D

[Intro] D  C  G
        D  C  G

[Estrofa]
D  C  G
D  C  G
D  C  G
D  C  G

[Coro]
C  G  D
C  G  D
`),

  song('/johnny-cash/ring-of-fire/', 'Ring of Fire', 'Johnny Cash', String.raw`
Tom: G

[Estrofa]
G  C  G
G  C  G  D
G  C  G  D  G

[Coro]
G  C  G
D  G
`),

  song('/you-are-my-sunshine/you-are-my-sunshine/', 'You Are My Sunshine', 'Tradicional', String.raw`
Tom: G

[Estrofa]
G  G  C  G
G  G  D7  G

[Coro]
G  G  C  G
G  D7  G
`),

  song('/ben-e-king/stand-by-me/', 'Stand By Me', 'Ben E. King', String.raw`
Tom: G

[Intro] G  Em  C  D
        G  Em  C  D

[Estrofa]
G  Em  C  D
G  Em  C  D

[Coro]
G  Em  C  D
G  Em  C  D  G
`),

  song('/john-denver/take-me-home-country-roads/', 'Take Me Home, Country Roads', 'John Denver', String.raw`
Tom: G

[Estrofa]
G  Em  D  C
G  Em  D  C

[Coro]
G  D  Em  C
G  D  C  G
`),

  song('/van-morrison/brown-eyed-girl/', 'Brown Eyed Girl', 'Van Morrison', String.raw`
Tom: G

[Intro] G  C  G  D

[Estrofa]
G  C  G  D
G  C  G  D

[Coro]
C  D  G  Em
C  D  G  D
`),

  song('/the-cranberries/zombie/', 'Zombie', 'The Cranberries', String.raw`
Tom: Em

[Intro] Em  C  G  D
        Em  C  G  D

[Estrofa]
Em  C  G  D
Em  C  G  D

[Coro]
Em  C  G  D
Em  C  G  D
`),

  song('/jimi-hendrix/hey-joe/', 'Hey Joe', 'Jimi Hendrix', String.raw`
Tom: C

[Estrofa]
C  G  D  A  E
C  G  D  A  E

[Coro]
C  G  D  A  E
C  G  D  A  E
`),
];

export const BUILTIN_CIFRAS: readonly BuiltinCifra[] = [...OWN_CIFRAS, ...FAMOUS_CIFRAS];

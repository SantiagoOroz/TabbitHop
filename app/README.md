# TabbitHop (la app de AprenderGuitarra)

App web que corre en el navegador (Chrome o Edge). Tus canciones se guardan solo en ese navegador: nada se sube a internet.

## Usarla

- **Con el link** (GitHub Pages): ábrelo en Chrome o Edge. Opcionalmente, "Instalar app" desde la barra de direcciones.
- **En local** (para desarrollar): `npm install`, luego `npm run dev` y abre `http://localhost:5173`.

Auriculares siempre que toques con la pista: si no, el micrófono oye la pista y "toca por ti".

## Primer uso (una sola vez)

1. **Micrófono y calibración → Diagnóstico**: comprueba que la app oye bien tu guitarra.
2. **Micrófono y calibración → Calibración**: mide la latencia (sin esto, todo parece atrasado).
3. En Windows, si la guitarra casi no se oye, desactiva las "Mejoras de audio" del micrófono.

## Secciones

| Sección | Qué hace |
|---|---|
| **Hoy** | Pantalla de inicio. La ruta del día en 4 saltos: calentamiento, cambios de acordes en 60 s, el repaso que toca y tu canción más reciente. Cada salto se marca como hecho con lo que guardaste hoy, y Hop, la mascota, se para en el siguiente. A la derecha, la semana con tu racha y los repasos pendientes. |
| **Biblioteca** | Importa tabs (Guitar Pro .gp3–.gp8/.gpx, MusicXML, alphaTex) y audio (mp3, wav, ogg, flac, m4a). Arrastra archivos o carpetas. Los archivos con el mismo nombre se agrupan en una canción, y las pistas separadas se reconocen por el nombre: "(Guitar)", "(Vocals)", "(Drums)"… También lee `beats.json`. Añade canciones de **Cifra Club** (buscar, pegar un link, marcador o texto): ver abajo. **MIDI no:** alphaTab no lo abre. Ábrelo en TuxGuitar o MuseScore y expórtalo como .gp5 o MusicXML. |
| **Práctica** | Tab con cursor y reproducción por sintetizador o por el audio original sincronizado. Velocidad 25–150 % sin deformar el sonido. Tono ±6 semitonos. Mezclador de pistas (la guitarra original empieza silenciada). Bucle por compases, metrónomo que sigue la canción y cuenta previa. Modos: **Tocar con la pista** (puntúa notas, timing y limpieza), **Espera la nota**, **Entrenador de velocidad** (sube 5 % por pasada limpia) y **Solo escuchar**. Graba cada intento para compararlo con el original. **Mapa de errores** sobre la tab y "Tus puntos débiles". |
| **Calentamiento** | Rutinas aleatorias (escalas, arpegios, cambios de acordes, cromático) que se tocan en Práctica con verificación. |
| **Entrenadores** | Metrónomo libre (subdivisiones, acentos, tap tempo), cambios de acordes en 60 s, notas en las cuerdas 6 y 5, y ritmo. |
| **Progreso** | Repaso espaciado ("Para hoy"), intentos por semana, evolución por canción, mapa de calor, grabaciones y exportar historial. |
| **Micrófono y calibración** | Las pruebas de la Fase 1: diagnóstico, notas, acordes, calibración y resultados. |

## Canciones de Cifra Club

En **Biblioteca → Agregar canciones de Cifra Club**:

- **Buscar:** escribe el artista o la canción. Las canciones incluidas aparecen con "Agregar", sin internet. Si no están, usa el link "Buscar … en Cifra Club".
- **Pegar un link:** pega el link de una canción de Cifra Club y se abre en otra pestaña. Allí pulsa el marcador **«→ Guitarra»**.
- **Marcador «→ Guitarra» (una sola vez):** arrástralo a la barra de marcadores (Ctrl+Mayús+B la muestra). En cualquier canción de Cifra Club, púlsalo: la canción se importa sola y se abre en Práctica. Cifra Club bloquea las descargas desde otras webs, por eso se usa el marcador y no un enlace directo.
- **Pegar el texto:** en la página de Cifra Club, Ctrl+A y Ctrl+C, y pega el texto en la Biblioteca.
- **Canciones incluidas:** una lista de canciones ya preparadas que funcionan sin conexión.

En Práctica, las canciones de Cifra Club muestran el **capo**, el **tono**, la **afinación** (con las cuerdas que hay que afinar) y la cifra completa con los acordes resaltados. Como una cifra no tiene ritmo, se abren en **Espera la nota**; también puedes bajar la velocidad.

## Sincronizar una tab con su MP3

En Práctica → "Sincronizar audio y tab":

- Pulsa **T** cuando empiece el compás 1, o ajusta el desfase con los botones ±10/±50 ms.
- Si la canción se va desfasando, ve a un compás posterior y usa **"Fijar compás N aquí"**.

## Pistas separadas (quitar la guitarra del MP3)

Ver [`../tools/README.md`](../tools/README.md). Puedes usar el script `preparar_cancion.py` o Ultimate Vocal Remover. Después arrastra la carpeta resultante a la Biblioteca.

## Comandos

- `npm test`: tests (vitest). Las grabaciones reales de `tests/fixtures/` no se suben al repo; sin ellas, ese test se salta.
- `npm run build`: comprueba los tipos y compila en `dist/`.

## Mapa del código

- `src/core/`: contratos compartidos y conversión de relojes.
- `src/audio/`: micrófono, reproductor de pistas (Signalsmith Stretch), metrónomo y grabadora.
- `src/dsp/`: altura, cromagrama, onsets, tempo y filtros.
- `src/music/`: notas, acordes y verificación contra lo esperado.
- `src/practice/`: eventos esperados de la tab, matcher en vivo, puntuación, speed trainer, heatmap, calentamientos, perfil de técnicas y repaso.
- `src/library/` y `src/db.ts`: importación y base de datos (Dexie / IndexedDB).
- `src/ui/`: vistas. `src/ui/brand.ts` tiene el logo y las expresiones de Hop; `src/ui/views/today.ts`, la pantalla Hoy.
- `../marca/`: propuestas de marca y el diseño de TabbitHop.

## Android (APK, 100% local)

La app se empaqueta con Capacitor (`android/`): todo corre dentro del celular, sin servidor.

```
npm run android                      # build + copiar a android/
cd android && ./gradlew.bat assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Requisitos: JDK 21 y Android SDK (platform 36); `android/local.properties` con `sdk.dir`.
`gradle.properties` lleva `android.overridePathCheck=true` porque la ruta del proyecto tiene "ó".

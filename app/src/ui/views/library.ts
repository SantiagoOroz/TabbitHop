import { difficultyPill, el, type AppContext, type ViewHandle } from '../shared';
import { t, locale } from '../../i18n';
import type { SongFileRole, SongRecord, StemKind } from '../../core/contracts';
import {
  deleteSong,
  getSong,
  listSongs,
  requestPersistentStorage,
  saveSong,
  storageEstimate,
} from '../../db';
import { classifyFile, importFiles, parseBeatsJson } from '../../library/import';
import { capoLabel } from '../../library/cifra';
import { difficultyKey, withManualRating } from '../../library/difficultyOverride';
import {
  bookmarkletHref,
  cifraClubSearchUrl,
  cifraVersionData,
  importCifra,
  isCifraClubUrl,
  type CifraImportInput,
  type CifraVersionData,
} from '../../library/cifraImport';
import { BUILTIN_CIFRAS, type BuiltinCifra } from '../../library/builtin/cifras';

/** localStorage key for the chosen sort order of the song list. */
const SORT_KEY = 'aprender-guitarra.orden-biblioteca';
/** localStorage key: included songs already added once (so deleted ones are not re-added). */
const SEEDED_KEY = 'tabbithop.builtins-seeded';

function loadSeeded(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SEEDED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveSeeded(ids: Set<string>): void {
  try {
    window.localStorage.setItem(SEEDED_KEY, JSON.stringify([...ids]));
  } catch {
    // Not kept: the songs would be offered again next time.
  }
}

/** Folder names are stored in Spanish; shown translated. */
const folderLabel = (folder: string): string => t(folder);

/** Cached per song object: the list re-renders often. */
const versionCache = new WeakMap<SongRecord, CifraVersionData>();
function versionOf(song: SongRecord): CifraVersionData | null {
  if (!song.cifra) return null;
  let data = versionCache.get(song);
  if (!data) {
    data = cifraVersionData(song.cifra);
    versionCache.set(song, data);
  }
  return data;
}

function loadSortChoice(): 'titulo' | 'facil' {
  try {
    return window.localStorage.getItem(SORT_KEY) === 'facil' ? 'facil' : 'titulo';
  } catch {
    return 'titulo';
  }
}

function saveSortChoice(value: 'titulo' | 'facil'): void {
  try {
    window.localStorage.setItem(SORT_KEY, value);
  } catch {
    // Storage blocked or full: the choice simply is not kept.
  }
}

function builtinInput(b: BuiltinCifra): CifraImportInput {
  return { raw: b.text, title: b.title, artist: b.artist, url: b.url, builtinId: b.id };
}

const ACCEPT =
  '.gp,.gp3,.gp4,.gp5,.gpx,.gp7,.gp8,.musicxml,.xml,.mxl,.mid,.midi,.atex,.alphatex,.mp3,.wav,.ogg,.flac,.m4a,.aac,.opus,.json';

const ROLE_LABELS: Record<SongFileRole, string> = {
  tab: t('Tablatura'),
  mix: t('Audio completo'),
  stem: t('Pista separada'),
};

const STEM_LABELS: Record<StemKind, string> = {
  guitar: t('Guitarra'),
  vocals: t('Voz'),
  drums: t('Batería'),
  bass: t('Bajo'),
  piano: t('Piano / teclas'),
  other: t('Resto (sin guitarra)'),
};

const STEM_KINDS = Object.keys(STEM_LABELS) as StemKind[];

const BOOKMARK_SVG =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg>';

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(locale());
}

function button(text: string, onClick: () => void, className?: string): HTMLButtonElement {
  const btn = el('button', { text, className, attrs: { type: 'button' } });
  btn.addEventListener('click', onClick);
  return btn;
}

function selectOf<T extends string>(
  options: readonly T[],
  value: T,
  labels: Record<T, string>,
  onChange: (value: T) => void,
  ariaLabel: string,
): HTMLSelectElement {
  const sel = el(
    'select',
    { attrs: { 'aria-label': ariaLabel } },
    options.map((o) => el('option', { text: labels[o], attrs: { value: o } })),
  );
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value as T));
  return sel;
}

/** Makes a File report its path inside a dropped folder, like a folder-picker file does. */
function setRelativePath(file: File, path: string): File {
  Object.defineProperty(file, 'webkitRelativePath', { value: path, configurable: true });
  return file;
}

/** Collects the files below a dropped entry, with paths relative to the drop. */
async function walkEntry(entry: FileSystemEntry, prefix: string, out: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    out.push(setRelativePath(file, prefix + entry.name));
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) break;
    for (const child of batch) await walkEntry(child, `${prefix}${entry.name}/`, out);
  }
}

/** Biblioteca view: import, search, edit and delete songs. */
export function mountLibrary(root: HTMLElement, app: AppContext): ViewHandle {
  let songs: SongRecord[] = [];
  let query = '';
  let persistAsked = false;
  /** Folder names the user collapsed; kept across re-renders. */
  const closedFolders = new Set<string>();

  const status = el('p', { className: 'small muted', attrs: { role: 'status' } });
  const fileInput = el('input', {
    attrs: { type: 'file', multiple: '', accept: ACCEPT, hidden: '', 'aria-label': t('Importar archivos') },
  });
  const folderInput = el('input', {
    attrs: {
      type: 'file',
      multiple: '',
      webkitdirectory: '',
      directory: '',
      hidden: '',
      'aria-label': t('Importar carpeta'),
    },
  });
  const dropZone = el('div', {
    className: 'drop-zone',
    text: t('Arrastra aquí canciones o carpetas'),
  });
  const search = el('input', {
    className: 'library-search',
    attrs: { type: 'search', placeholder: t('Buscar por título o artista'), 'aria-label': t('Buscar canciones') },
  });
  const list = el('div', { className: 'library-list' });
  let sortMode: 'titulo' | 'facil' = loadSortChoice();
  const sortSelect = el(
    'select',
    { attrs: { 'aria-label': t('Ordenar canciones') } },
    [
      el('option', { text: t('Título'), attrs: { value: 'titulo' } }),
      el('option', { text: t('Más fáciles primero'), attrs: { value: 'facil' } }),
    ],
  );
  sortSelect.value = sortMode;
  sortSelect.addEventListener('change', () => {
    sortMode = sortSelect.value === 'facil' ? 'facil' : 'titulo';
    saveSortChoice(sortMode);
    renderList();
  });
  const sortLabel = el('label', { className: 'sort-field' }, [el('span', { text: t('Ordenar: ') }), sortSelect]);
  const footer = el('p', { className: 'small muted' });
  const dialog = el('dialog', { className: 'song-dialog' });

  function setStatus(text: string, isError = false): void {
    status.textContent = text;
    status.className = isError ? 'error' : 'small muted';
  }

  async function runImport(files: File[]): Promise<void> {
    if (files.length === 0) return;
    setStatus(t('Importando {n} archivo(s)…', { n: files.length }));
    try {
      if (!persistAsked) {
        persistAsked = true;
        void requestPersistentStorage();
      }
      const ids = await importFiles(files);
      setStatus(
        ids.length > 0
          ? t('Listo: {n} canción(es) añadida(s) o actualizada(s).', { n: ids.length })
          : t('No se reconoció ningún archivo. Revisa los formatos aceptados.'),
      );
      await refresh();
    } catch (err) {
      setStatus(t('Error al importar: {error}', { error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  // Dropping: capture the entries synchronously, the DataTransfer is gone after the event.
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('over');
    const dt = e.dataTransfer;
    if (!dt) return;
    const fallback = Array.from(dt.files);
    const entries = Array.from(dt.items).map((item) =>
      typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null,
    );
    void (async () => {
      setStatus(t('Leyendo archivos…'));
      const files: File[] = [];
      let usedEntries = false;
      for (const entry of entries) {
        if (!entry) continue;
        usedEntries = true;
        await walkEntry(entry, '', files);
      }
      await runImport(usedEntries ? files : fallback);
    })();
  });

  fileInput.addEventListener('change', () => {
    const picked = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    void runImport(picked);
  });
  folderInput.addEventListener('change', () => {
    const picked = Array.from(folderInput.files ?? []);
    folderInput.value = '';
    void runImport(picked);
  });
  search.addEventListener('input', () => {
    query = search.value;
    renderList();
  });

  function songRow(song: SongRecord): HTMLElement {
    const badges: string[] = [];
    if (song.files.some((f) => f.role === 'tab')) badges.push(t('Tablatura'));
    if (song.files.some((f) => f.role === 'mix')) badges.push(t('Audio'));
    const stems = song.files.filter((f) => f.role === 'stem').length;
    if (stems > 0) badges.push(stems === 1 ? t('1 pista separada') : t('{n} pistas separadas', { n: stems }));
    if (song.bpm !== null) badges.push(`${Math.round(song.bpm)} BPM`);
    let levelNode: HTMLElement | null = null;
    if (song.cifra) {
      const data = versionOf(song);
      badges.push(song.cifra.builtinId ? t('Incluida') : 'Cifra Club');
      if (data && data.parsed.capo > 0) badges.push(capoLabel(data.parsed.capo));
      if (song.cifra.tuningName !== 'Estándar') badges.push(t(song.cifra.tuningName));
      if (data) {
        const key = difficultyKey(song);
        levelNode = el('div', { className: 'song-level' }, [difficultyPill(withManualRating(key, data.difficulty))]);
        if (data.version === 'original' && data.hasEasy) {
          levelNode.append(el('span', { className: 'muted small', text: t(' fácil: {n}/10', { n: data.easyDifficulty.rating }) }));
        }
      }
    }

    const practice = button(t('Practicar'), () => {
      if (song.id !== undefined) app.navigate('practica', { songId: song.id });
    }, 'primary');
    const edit = button(t('Editar'), () => openEditor(song));
    const remove = button(t('Borrar'), () => void removeSong(song), 'danger');

    const fav = el('button', {
      className: `fav-btn${song.favorite ? ' on' : ''}`,
      attrs: {
        type: 'button',
        'aria-pressed': String(Boolean(song.favorite)),
        'aria-label': song.favorite ? t('Quitar de favoritas') : t('Marcar como favorita'),
        title: song.favorite ? t('Quitar de favoritas') : t('Marcar como favorita'),
      },
    });
    fav.innerHTML = BOOKMARK_SVG;
    fav.addEventListener('click', () => void toggleFavorite(song));

    return el('div', { className: 'song-row' }, [
      fav,
      el('div', { className: 'song-info' }, [
        el('div', {}, [
          el('strong', { text: song.title }),
          ...(song.artist ? [el('span', { className: 'muted', text: ` · ${song.artist}` })] : []),
        ]),
        el(
          'div',
          { className: 'badges' },
          badges.map((b) => el('span', { className: 'badge', text: b })),
        ),
        ...(levelNode ? [levelNode] : []),
        el('div', {
          className: 'muted small',
          text: song.lastPlayedAt !== null ? t('Último uso: {date}', { date: formatDate(song.lastPlayedAt) }) : t('Sin practicar todavía'),
        }),
      ]),
      el('div', { className: 'song-actions' }, [practice, edit, remove]),
    ]);
  }

  function emptyState(): HTMLElement {
    return el('div', { className: 'panel' }, [
      el('p', { text: t('Todavía no hay canciones.') }),
      el('p', {
        className: 'muted',
        text: t('Para empezar, importa una tablatura Guitar Pro (.gp, .gpx…) para ver la partitura, un audio (.mp3, .wav…) para escucharlo, o ambos a la vez.'),
      }),
      el('p', {
        className: 'muted',
        text: t('Para que se agrupen, deben tener el mismo nombre, por ejemplo "Mi canción.gp" y "Mi canción.mp3".'),
      }),
    ]);
  }

  function renderList(): void {
    list.replaceChildren();
    if (songs.length === 0) {
      list.append(emptyState());
      return;
    }
    const q = query.trim().toLowerCase();
    const shown = q
      ? songs.filter((s) => `${s.title} ${s.artist}`.toLowerCase().includes(q))
      : songs;
    if (shown.length === 0) {
      list.append(el('p', { className: 'muted', text: t('No hay canciones que coincidan con la búsqueda.') }));
      return;
    }

    const sortSongs = (items: SongRecord[]): void => {
      items.sort((a, b) => {
        if (sortMode === 'facil') {
          const da = versionOf(a)?.difficulty;
          const db = versionOf(b)?.difficulty;
          const sa = da ? withManualRating(difficultyKey(a), da).score : Number.POSITIVE_INFINITY;
          const sb = db ? withManualRating(difficultyKey(b), db).score : Number.POSITIVE_INFINITY;
          if (sa !== sb) return sa - sb;
        }
        return a.title.localeCompare(b.title, locale());
      });
    };
    const favs = shown.filter((s) => s.favorite);
    if (favs.length > 0) {
      sortSongs(favs);
      const box = el('details', { className: 'folder folder-fav' });
      box.open = !closedFolders.has('★');
      box.addEventListener('toggle', () => {
        if (box.open) closedFolders.delete('★');
        else closedFolders.add('★');
      });
      box.append(el('summary', { text: t('Favoritas ({n})', { n: favs.length }) }));
      for (const song of favs) box.append(songRow(song));
      list.append(box);
    }

    const byFolder = new Map<string, SongRecord[]>();
    for (const song of shown) {
      if (song.favorite) continue;
      const folder = song.folder || 'General';
      const bucket = byFolder.get(folder);
      if (bucket) bucket.push(song);
      else byFolder.set(folder, [song]);
    }
    const folders = [...byFolder].sort(([a], [b]) => a.localeCompare(b, locale()));
    for (const [folder, items] of folders) {
      sortSongs(items);
      const details = el('details', { className: 'folder' });
      details.open = !closedFolders.has(folder);
      details.addEventListener('toggle', () => {
        if (details.open) closedFolders.delete(folder);
        else closedFolders.add(folder);
      });
      details.append(el('summary', { text: `${folderLabel(folder)} (${items.length})` }));
      for (const song of items) details.append(songRow(song));
      list.append(details);
    }
  }

  async function toggleFavorite(song: SongRecord): Promise<void> {
    try {
      await saveSong({ ...song, favorite: !song.favorite });
      await refresh();
    } catch (err) {
      setStatus(t('No se pudo guardar: {error}', { error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  async function removeSong(song: SongRecord): Promise<void> {
    if (song.id === undefined) return;
    const ok = window.confirm(
      t('¿Borrar "{title}"? Se borrarán también sus intentos y grabaciones. No se puede deshacer.', { title: song.title }),
    );
    if (!ok) return;
    try {
      await deleteSong(song.id);
      setStatus(t('"{title}" borrada.', { title: song.title }));
      await refresh();
    } catch (err) {
      setStatus(t('No se pudo borrar: {error}', { error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  function openEditor(song: SongRecord): void {
    // Working copy: changes are saved only when the user presses "Guardar".
    const draft: SongRecord = {
      ...song,
      files: song.files.map((f) => ({ ...f })),
      syncPoints: song.syncPoints.slice(),
      stemVolumes: { ...song.stemVolumes },
    };
    const dialogMsg = el('p', { className: 'small muted', attrs: { role: 'status' } });
    const titleIn = el('input', { attrs: { type: 'text', required: '', 'aria-label': t('Título') } });
    titleIn.value = draft.title;
    const artistIn = el('input', { attrs: { type: 'text', 'aria-label': t('Artista') } });
    artistIn.value = draft.artist;
    const folderIn = el('input', { attrs: { type: 'text', list: 'lib-folder-options', 'aria-label': t('Carpeta') } });
    folderIn.value = draft.folder;
    const knownFolders = [...new Set(songs.map((s) => s.folder))].sort((a, b) => a.localeCompare(b, locale()));
    const datalist = el(
      'datalist',
      { attrs: { id: 'lib-folder-options' } },
      knownFolders.map((f) => el('option', { attrs: { value: f } })),
    );

    const filesBox = el('div', { className: 'dialog-files' });
    const beatsBox = el('div', { className: 'small' });

    function renderFiles(): void {
      filesBox.replaceChildren();
      if (draft.files.length === 0) {
        filesBox.append(el('p', { className: 'muted small', text: t('Esta canción no tiene archivos.') }));
      }
      draft.files.forEach((f, i) => {
        const roleSel = selectOf<SongFileRole>(
          ['tab', 'mix', 'stem'],
          f.role,
          ROLE_LABELS,
          (role) => {
            f.role = role;
            if (role === 'stem') f.stem ??= 'guitar';
            else delete f.stem;
            renderFiles();
          },
          t('Tipo de {name}', { name: f.name }),
        );
        const children: HTMLElement[] = [
          el('span', { className: 'file-name', text: f.name }),
          roleSel,
        ];
        if (f.role === 'stem') {
          children.push(
            selectOf<StemKind>(
              STEM_KINDS,
              f.stem ?? 'guitar',
              STEM_LABELS,
              (stem) => {
                f.stem = stem;
              },
              t('Instrumento de {name}', { name: f.name }),
            ),
          );
        }
        children.push(
          button(
            t('Quitar'),
            () => {
              draft.files.splice(i, 1);
              renderFiles();
            },
            'danger',
          ),
        );
        filesBox.append(el('div', { className: 'dialog-file-row' }, children));
      });

      beatsBox.replaceChildren();
      if (draft.beats) {
        beatsBox.append(
          el('span', { text: t('Tiempos de pulso cargados{bpm}. ', { bpm: draft.bpm ? ` (${Math.round(draft.bpm)} BPM)` : '' }) }),
          button(t('Quitar tiempos'), () => {
            draft.beats = null;
            draft.bpm = null;
            renderFiles();
          }),
        );
      } else {
        beatsBox.append(el('span', { className: 'muted', text: t('Sin tiempos de pulso (beats.json).') }));
      }
    }

    const addInput = el('input', { attrs: { type: 'file', multiple: '', accept: ACCEPT, hidden: '', 'aria-label': t('Añadir archivos') } });
    addInput.addEventListener('change', () => {
      const picked = Array.from(addInput.files ?? []);
      addInput.value = '';
      void (async () => {
        const skipped: string[] = [];
        for (const file of picked) {
          const cls = classifyFile(file.name);
          if (cls === null) {
            skipped.push(file.name);
            continue;
          }
          if (cls === 'beats') {
            const parsed = parseBeatsJson(await file.text());
            if (parsed) {
              draft.beats = parsed.beats;
              draft.bpm = parsed.bpm;
            } else skipped.push(file.name);
            continue;
          }
          draft.files = draft.files.filter((f) => f.name !== file.name);
          draft.files.push({ role: cls.role, ...(cls.stem ? { stem: cls.stem } : {}), name: file.name, blob: file });
        }
        dialogMsg.textContent = skipped.length > 0 ? t('No se añadieron: {files}.', { files: skipped.join(', ') }) : '';
        renderFiles();
      })();
    });

    const form = el('form', { className: 'dialog-form' }, [
      el('h2', { text: t('Editar canción') }),
      el('label', { className: 'field' }, [el('span', { text: t('Título') }), titleIn]),
      el('label', { className: 'field' }, [el('span', { text: t('Artista') }), artistIn]),
      el('label', { className: 'field' }, [el('span', { text: t('Carpeta') }), folderIn, datalist]),
      el('h3', { text: t('Archivos') }),
      filesBox,
      beatsBox,
      el('div', { className: 'row' }, [
        button(t('Añadir archivos'), () => addInput.click()),
        addInput,
      ]),
      dialogMsg,
      el('div', { className: 'row' }, [
        el('button', { className: 'primary', text: t('Guardar'), attrs: { type: 'submit' } }),
        button(t('Cancelar'), () => dialog.close()),
      ]),
    ]);

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = titleIn.value.trim();
      if (title === '') {
        dialogMsg.textContent = t('El título no puede estar vacío.');
        return;
      }
      draft.title = title;
      draft.artist = artistIn.value.trim();
      draft.folder = folderIn.value.trim() || 'General';
      void (async () => {
        try {
          await saveSong(draft);
          dialog.close();
          await refresh();
        } catch (err) {
          dialogMsg.textContent = t('No se pudo guardar: {error}', { error: err instanceof Error ? err.message : String(err) });
        }
      })();
    });

    dialog.replaceChildren(form);
    renderFiles();
    dialog.showModal();
  }

  async function renderFooter(): Promise<void> {
    const est = await storageEstimate();
    footer.textContent = est
      ? t('Espacio usado en este navegador: {used} MB de {quota} MB disponibles. Todo se guarda solo aquí; nada se sube a ningún servidor.', { used: est.usedMB.toFixed(1), quota: est.quotaMB.toFixed(0) })
      : t('Todo se guarda solo en este navegador; nada se sube a ningún servidor.');
  }

  // ------------------------------------------------ Add songs (accordion)

  const cifraStatus = el('p', { className: 'small muted', attrs: { role: 'status' } });

  function setCifraStatus(text: string, isError = false): void {
    cifraStatus.replaceChildren(text);
    cifraStatus.className = isError ? 'error' : 'small muted';
  }

  /** Builtin ids already in the library. */
  function ownBuiltinIds(): Set<string> {
    return new Set(songs.flatMap((s) => (s.cifra?.builtinId ? [s.cifra.builtinId] : [])));
  }

  async function showImported(id: number): Promise<void> {
    const rec = await getSong(id);
    cifraStatus.replaceChildren(
      t('Listo: «{title}» agregada. ', { title: rec?.title ?? t('Canción') }),
      button(t('Practicar'), () => app.navigate('practica', { songId: id, mode: 'wait' }), 'primary'),
    );
    cifraStatus.className = 'small';
  }

  async function importAndShow(input: CifraImportInput): Promise<void> {
    setCifraStatus(t('Importando…'));
    try {
      const id = await importCifra(input);
      await refresh();
      await showImported(id);
    } catch (err) {
      setCifraStatus(t('No se pudo importar: {error}', { error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  /** The included songs are added on their own, once; deleted ones stay deleted until restored. */
  async function seedBuiltins(force: boolean): Promise<boolean> {
    const have = ownBuiltinIds();
    const seeded = force ? new Set<string>() : loadSeeded();
    const todo = BUILTIN_CIFRAS.filter((b) => !have.has(b.id) && !seeded.has(b.id));
    for (const b of BUILTIN_CIFRAS) seeded.add(b.id);
    if (todo.length === 0) {
      saveSeeded(seeded);
      return false;
    }
    for (const b of todo) await importCifra(builtinInput(b));
    saveSeeded(seeded);
    return true;
  }

  // Cifra Club: search link, link paste, bookmarklet, text paste.
  const searchInput = el('input', {
    attrs: { type: 'search', placeholder: t('Artista o canción'), 'aria-label': t('Buscar en Cifra Club') },
  });
  const searchForm = el('form', { className: 'cifra-form' }, [
    searchInput,
    el('button', { text: t('Buscar en Cifra Club ↗'), attrs: { type: 'submit' } }),
  ]);
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = searchInput.value.trim();
    if (q) window.open(cifraClubSearchUrl(q), '_blank', 'noopener');
  });

  const linkInput = el('input', {
    attrs: { type: 'url', placeholder: 'https://www.cifraclub.com.br/…', 'aria-label': t('Link de Cifra Club') },
  });
  const linkMsg = el('p', { className: 'small muted', attrs: { role: 'status' } });
  const linkForm = el('form', { className: 'cifra-form' }, [
    linkInput,
    el('button', { text: t('Abrir'), attrs: { type: 'submit' } }),
  ]);
  linkForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const url = linkInput.value.trim();
    if (!isCifraClubUrl(url)) {
      linkMsg.textContent = t('Eso no parece un link de Cifra Club.');
      linkMsg.className = 'error';
      return;
    }
    window.open(url, '_blank', 'noopener');
    linkMsg.textContent = t('Ahora, en esa página, pulsa el marcador «→ Guitarra».');
    linkMsg.className = 'small';
  });

  const bookmarklet = el('a', {
    className: 'bookmarklet',
    text: '→ Guitarra',
    attrs: {
      href: bookmarkletHref(location.href.split('#')[0]),
      draggable: 'true',
      title: t('Arrástralo a la barra de marcadores'),
    },
  });
  const bookmarkMsg = el('p', { className: 'small muted', attrs: { role: 'status' } });
  bookmarklet.addEventListener('click', (e) => {
    e.preventDefault();
    bookmarkMsg.textContent = t('Arrástralo a la barra de marcadores; no se usa haciendo clic aquí.');
  });

  const pasteRaw = el('textarea', {
    attrs: { rows: '8', 'aria-label': t('Texto de la cifra'), placeholder: t('Pega aquí el texto de la cifra') },
  });
  const pasteTitle = el('input', { attrs: { type: 'text', placeholder: t('Título (opcional)'), 'aria-label': t('Título de la cifra') } });
  const pasteArtist = el('input', { attrs: { type: 'text', placeholder: t('Artista (opcional)'), 'aria-label': t('Artista de la cifra') } });
  const pasteBox = el('div', { className: 'cifra-paste' }, [
    el('p', { className: 'small muted', text: t('En la página de Cifra Club: Ctrl+A, Ctrl+C, y pégalo aquí.') }),
    pasteRaw,
    el('div', { className: 'row' }, [pasteTitle, pasteArtist]),
    button(t('Agregar'), () => {
      const raw = pasteRaw.value;
      if (raw.trim() === '') {
        setCifraStatus(t('Pega primero el texto de la cifra.'), true);
        return;
      }
      void importAndShow({
        raw,
        title: pasteTitle.value.trim() || undefined,
        artist: pasteArtist.value.trim() || undefined,
      });
    }, 'primary'),
  ]);

  const restoreBtn = button(t('Restaurar canciones incluidas'), () => {
    void (async () => {
      setCifraStatus(t('Agregando canciones incluidas…'));
      try {
        await seedBuiltins(true);
        await refresh();
        setCifraStatus(t('Listo: las canciones incluidas están en la carpeta «Incluidas».'));
      } catch (err) {
        setCifraStatus(t('No se pudo importar: {error}', { error: err instanceof Error ? err.message : String(err) }), true);
      }
    })();
  });

  function section(title: string, ...children: (Node | string)[]): HTMLElement {
    return el('div', { className: 'add-section' }, [el('h3', { text: title }), ...children]);
  }

  const addBox = el('details', { className: 'add-songs' }, [
    el('summary', {}, [
      el('span', { className: 'add-plus', text: '+' }),
      el('span', { text: t('Agregar canciones') }),
    ]),
    el('div', { className: 'add-body' }, [
      section(
        t('Importar archivos'),
        el('p', {
          className: 'small muted',
          text: t('Tablaturas (.gp, .gpx, .musicxml, .mid…), audio (.mp3, .wav…) y beats.json. Si comparten nombre se agrupan. Todo queda solo en este navegador.'),
        }),
        el('div', { className: 'row' }, [
          button(t('Importar archivos'), () => fileInput.click(), 'primary'),
          button(t('Importar carpeta'), () => folderInput.click()),
          fileInput,
          folderInput,
        ]),
        dropZone,
        status,
      ),
      section(
        t('Desde Cifra Club'),
        el('p', { className: 'small muted', text: t('Se guarda la cifra, el capo y la afinación.') }),
        searchForm,
        linkForm,
        linkMsg,
        el('p', { className: 'small' }, [
          t('Marcador (una sola vez): arrástralo a tu barra de marcadores y púlsalo en cualquier canción de Cifra Club. '),
          bookmarklet,
        ]),
        bookmarkMsg,
        el('details', { className: 'cifra-paste-box' }, [el('summary', { text: t('Pegar el texto de la cifra') }), pasteBox]),
        cifraStatus,
      ),
      section(t('Canciones incluidas'), el('div', { className: 'row' }, [restoreBtn])),
    ]),
  ]);

  async function refresh(): Promise<void> {
    try {
      if (await seedBuiltins(false)) songs = await listSongs();
      else songs = await listSongs();
      renderList();
      await renderFooter();
    } catch (err) {
      setStatus(t('No se pudo leer la biblioteca: {error}', { error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  const header = el('div', { className: 'library-head' }, [
    el('h2', { text: t('Canciones') }),
    el('p', { className: 'small muted', text: t('Toca el marcador ★ de una canción para dejarla arriba.') }),
  ]);

  root.replaceChildren(header, addBox, search, sortLabel, list, footer, dialog);
  return {
    onShow() {
      void refresh();
    },
  };
}

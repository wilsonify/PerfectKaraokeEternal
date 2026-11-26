/*
 * Room song catalog.
 *
 * KaraokeEternal sends its library as `library/PUSH`:
 * `{ version, artists: { result, entities }, songs: { result, entities } }`.
 * The guest only needs a flat, searchable song list; this module validates the
 * payload (it comes over the network), flattens it, and searches it.
 */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Lowercase, accent-free, punctuation-free text for matching. */
export function normalizeSearchText (value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `185` becomes `3:05`; unknown or invalid durations become `0:00`. */
export function formatDuration (seconds) {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return '0:00'

  const whole = Math.round(total)
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

/**
 * Flatten a library payload into `{ version, songs: [...] }`, sorted by artist
 * then title. Entries that are not usable as a song selection are dropped.
 */
export function buildCatalog (library) {
  const artistEntities = library?.artists?.entities
  const songEntities = library?.songs?.entities
  const songs = []
  const seen = new Set()

  if (!songEntities || typeof songEntities !== 'object') return { version: null, songs }

  const ids = Array.isArray(library?.songs?.result)
    ? library.songs.result
    : Object.keys(songEntities)

  for (const rawId of ids) {
    const songId = Number(rawId)
    const song = songEntities[rawId]

    if (!Number.isSafeInteger(songId) || songId < 1 || seen.has(songId)) continue
    if (!song || typeof song.title !== 'string' || song.title.trim() === '') continue

    const artistName = artistEntities?.[song.artistId]?.name
    if (typeof artistName !== 'string' || artistName.trim() === '') continue

    seen.add(songId)
    songs.push({
      songId,
      title: song.title,
      artist: artistName,
      duration: Number(song.duration) || 0,
      search: normalizeSearchText(`${artistName} ${song.title}`),
    })
  }

  songs.sort((a, b) => collator.compare(a.artist, b.artist) || collator.compare(a.title, b.title))

  const version = Number(library?.version)
  return { version: Number.isFinite(version) ? version : null, songs }
}

/**
 * Multi-token search over artist and title, best matches first. An empty query
 * lists the catalog from the start so the guest can browse without typing.
 */
export function searchCatalog (catalog, query, limit = 80) {
  const songs = Array.isArray(catalog?.songs) ? catalog.songs : []
  const tokens = normalizeSearchText(query).split(' ').filter(Boolean)

  if (tokens.length === 0) return songs.slice(0, limit)

  const results = []

  for (const song of songs) {
    if (!song || typeof song.search !== 'string') continue

    let score = 0
    let matched = true

    for (const token of tokens) {
      if (!song.search.includes(token)) {
        matched = false
        break
      }

      score += scoreToken(song, token)
    }

    if (matched) results.push({ song, score })
  }

  results.sort((a, b) =>
    b.score - a.score
    || collator.compare(a.song.title, b.song.title)
    || collator.compare(a.song.artist, b.song.artist))

  return results.slice(0, limit).map(result => result.song)
}

function scoreToken (song, token) {
  const title = song.title.toLowerCase()
  const artist = song.artist.toLowerCase()
  let score = 1

  if (title.startsWith(token)) score += 6
  else if (new RegExp(`\\b${escapeRegExp(token)}`).test(title)) score += 4
  else if (title.includes(token)) score += 2

  if (artist.startsWith(token)) score += 5
  else if (new RegExp(`\\b${escapeRegExp(token)}`).test(artist)) score += 3
  else if (artist.includes(token)) score += 1

  return score
}

function escapeRegExp (value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

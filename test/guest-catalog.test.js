import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCatalog, formatDuration, normalizeSearchText, searchCatalog } from '../js/guest/catalog.js'

const LIBRARY = {
  version: 1700000000000,
  artists: {
    result: [1, 2],
    entities: {
      1: { artistId: 1, name: 'The Beatles', songIds: [11, 12] },
      2: { artistId: 2, name: 'Queen', songIds: [21] },
    },
  },
  songs: {
    result: [11, 12, 21],
    entities: {
      11: { songId: 11, artistId: 1, title: 'Hey Jude', duration: 431, numMedia: 1 },
      12: { songId: 12, artistId: 1, title: 'Twist and Shout', duration: 165, numMedia: 1 },
      21: { songId: 21, artistId: 2, title: 'Bohemian Rhapsody', duration: 354, numMedia: 2 },
    },
  },
}

test('flattens the room library into a sorted song catalog', () => {
  const catalog = buildCatalog(LIBRARY)

  assert.equal(catalog.version, LIBRARY.version)
  assert.deepEqual(catalog.songs.map(song => song.songId), [21, 11, 12])
  assert.deepEqual(catalog.songs[1], {
    songId: 11,
    title: 'Hey Jude',
    artist: 'The Beatles',
    duration: 431,
    search: 'the beatles hey jude',
  })
})

test('drops catalog entries that cannot be selected', () => {
  const catalog = buildCatalog({
    artists: { entities: { 1: { name: 'Only Artist' } } },
    songs: {
      result: [1, 2, 3, 4],
      entities: {
        1: { songId: 1, artistId: 1, title: 'Real Song', duration: 100 },
        2: { songId: 2, artistId: 99, title: 'No Artist', duration: 100 },
        3: { songId: 3, artistId: 1, title: '', duration: 100 },
        4: { songId: 4, artistId: 1, title: 'Duplicate', duration: 100 },
      },
    },
  })

  // Sorted by title: "Duplicate" before "Real Song".
  assert.deepEqual(catalog.songs.map(song => song.songId), [4, 1])
})

test('treats an unusable library payload as an empty catalog', () => {
  for (const payload of [null, {}, { songs: { entities: 'nope' } }, { songs: { entities: {} } }]) {
    assert.deepEqual(buildCatalog(payload), { version: null, songs: [] })
  }
})

test('searches artist and title together, case and accent insensitive', () => {
  const catalog = buildCatalog(LIBRARY)

  assert.deepEqual(searchCatalog(catalog, 'hey').map(song => song.title), ['Hey Jude'])
  assert.deepEqual(searchCatalog(catalog, 'beatles twist').map(song => song.title), ['Twist and Shout'])
  assert.deepEqual(searchCatalog(catalog, 'BEATLES').map(song => song.title), ['Hey Jude', 'Twist and Shout'])
  assert.deepEqual(searchCatalog(catalog, 'rhapsody queen').map(song => song.title), ['Bohemian Rhapsody'])
  assert.deepEqual(searchCatalog(catalog, 'zzz'), [])
})

test('matches the artist with extra keywords, not just the title', () => {
  const catalog = buildCatalog({
    artists: { entities: { 1: { name: 'Blue Öyster Cult' } } },
    songs: { result: [1], entities: { 1: { songId: 1, artistId: 1, title: 'Dont Fear the Reaper' } } },
  })

  assert.deepEqual(searchCatalog(catalog, 'oyster reaper').map(song => song.songId), [1])
  assert.equal(normalizeSearchText('Blue Öyster Cult'), 'blue oyster cult')
})

test('an empty search browses the catalog and respects the result limit', () => {
  const catalog = buildCatalog(LIBRARY)
  assert.deepEqual(searchCatalog(catalog, '').map(song => song.songId), [21, 11, 12])
  assert.deepEqual(searchCatalog(catalog, '   ').map(song => song.songId), [21, 11, 12])
  assert.equal(searchCatalog(catalog, '', 2).length, 2)
  assert.equal(searchCatalog(catalog, 'beatles', 1).length, 1)
})

test('formats durations for the result list', () => {
  assert.equal(formatDuration(431), '7:11')
  assert.equal(formatDuration(65), '1:05')
  assert.equal(formatDuration(0), '0:00')
  assert.equal(formatDuration(undefined), '0:00')
  assert.equal(formatDuration('nope'), '0:00')
})

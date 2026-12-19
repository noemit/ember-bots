export type ReadingPosition = { id: string; offset: number };
const storageKey = 'ember-reading-positions-v1';

// Device-local, bounded, and deliberately independent of explicit read acknowledgements.
function readPositions(): Map<string, ReadingPosition> {
  try {
    return new Map(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
  } catch {
    return new Map();
  }
}

export function readingPosition(key: string | null): ReadingPosition | null {
  const value = key && readPositions().get(key);
  return value && typeof value.id === 'string' && Number.isFinite(value.offset) ? value : null;
}

export function rememberReadingPosition(key: string, position: ReadingPosition | null) {
  const positions = readPositions();
  positions.delete(key);
  if (position) positions.set(key, position);
  try {
    localStorage.setItem(storageKey, JSON.stringify([...positions].slice(-100)));
  } catch { /* Storage can be disabled in a remote browser. */ }
}

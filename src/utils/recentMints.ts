// Badges whose mint receipt was confirmed on-chain in this browser. The
// indexer can lag the chain by a minute or more, so badge lists built from it
// are merged with these until it catches up, instead of hiding a fresh mint.
const KEY = 'recent-badge-mints'
const TTL_MS = 60 * 60 * 1000

type RecentMint = { address: string; badgeId: number; at: number }

const read = (): RecentMint[] => {
  try {
    const mints = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(mints) ? mints : []
  } catch {
    return []
  }
}

export function recordRecentMint(address: string, badgeId: number): void {
  const now = Date.now()
  const a = address.toLowerCase()
  const mints = read().filter(
    (m) => now - m.at < TTL_MS && !(m.address === a && m.badgeId === badgeId)
  )
  mints.push({ address: a, badgeId, at: now })
  localStorage.setItem(KEY, JSON.stringify(mints))
}

export function withRecentMints(address: string, badgeIds: number[]): number[] {
  const now = Date.now()
  const a = address.toLowerCase()
  const recent = read()
    .filter((m) => m.address === a && now - m.at < TTL_MS)
    .map((m) => m.badgeId)
  return [...new Set([...badgeIds, ...recent])]
}

// Merge users rows that share an address in different letter cases, then make
// that impossible with a unique index on lower(address).
//
// The oldest row (lowest id) is kept. Nothing the user earned is dropped:
// completions, poaps and quests move to the kept row (completions for the same
// credential are merged into one), jsonb fields are merged key by key, empty
// scalar fields are filled from the duplicate, and other users pointing at the
// duplicate (sybil_user_id, referrer) are repointed. A wallet flagged as a
// sybil of its own duplicate is unflagged.

const JSONB_FIELDS = [
  'ba_stamps',
  'socials',
  'achievements',
  'gitcoin_stamps',
  'donations',
]
const SCALAR_FIELDS = [
  'ens_name',
  'ens_avatar',
  'community',
  'newsletter_email',
  'referrer',
]

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v)
const earliest = (a, b) => (!a ? b : !b ? a : a < b ? a : b)

function mergeCompletion(keep, dup) {
  return {
    created_at: earliest(keep.created_at, dup.created_at),
    updated_at: new Date(),
    is_quest_completed: !!(keep.is_quest_completed || dup.is_quest_completed),
    is_quest_conversion: !!(
      keep.is_quest_conversion || dup.is_quest_conversion
    ),
    quest_completed_at: earliest(
      keep.quest_completed_at,
      dup.quest_completed_at
    ),
    credential_asked_at: earliest(
      keep.credential_asked_at,
      dup.credential_asked_at
    ),
    credential_claimed_at: earliest(
      keep.credential_claimed_at,
      dup.credential_claimed_at
    ),
    // a recorded claim transaction is history: keep whichever row has one
    transaction_hash: keep.transaction_hash || dup.transaction_hash,
    transaction_at: keep.transaction_hash
      ? keep.transaction_at
      : dup.transaction_at || keep.transaction_at,
  }
}

async function mergeUser(knex, keepId, dupId, log) {
  const keep = await knex('users').where('id', keepId).first()
  const dup = await knex('users').where('id', dupId).first()

  // 1. completions: merge same-credential rows, move the rest
  const dupCompletions = await knex('completions').where('user_id', dupId)
  for (const c of dupCompletions) {
    const k = await knex('completions')
      .where({ user_id: keepId, credential_id: c.credential_id })
      .orderBy('id')
      .first()
    if (k) {
      await knex('completions').where('id', k.id).update(mergeCompletion(k, c))
      await knex('completions').where('id', c.id).del()
      log.completionsMerged++
    } else {
      await knex('completions').where('id', c.id).update({ user_id: keepId })
      log.completionsMoved++
    }
  }
  log.poapsMoved += await knex('poaps')
    .where('user_id', dupId)
    .update({ user_id: keepId })
  log.questsMoved += await knex('quests')
    .where('user_id', dupId)
    .update({ user_id: keepId })

  // 2. user fields
  const update = { updated_at: new Date() }
  for (const f of JSONB_FIELDS) {
    if (isObject(keep[f]) || isObject(dup[f])) {
      // keep's values win on conflicting keys
      update[f] = { ...(dup[f] || {}), ...(keep[f] || {}) }
    } else if (keep[f] == null && dup[f] != null) update[f] = dup[f]
  }
  for (const f of SCALAR_FIELDS) {
    if (keep[f] == null && dup[f] != null) update[f] = dup[f]
  }
  update.created_at = earliest(keep.created_at, dup.created_at)
  // a real sybil link to another wallet survives; a link to its own copy does not
  const link = (id) => (id === dupId || id === keepId ? null : id)
  update.sybil_user_id = link(keep.sybil_user_id) ?? link(dup.sybil_user_id)
  if (update.referrer === dupId) update.referrer = null
  if (keep.smart_nft_start_at || dup.smart_nft_start_at)
    update.smart_nft_start_at = earliest(
      keep.smart_nft_start_at,
      dup.smart_nft_start_at
    )
  // jsonb columns need explicit serialization for pg
  for (const f of JSONB_FIELDS)
    if (f in update && update[f] != null) update[f] = JSON.stringify(update[f])
  await knex('users').where('id', keepId).update(update)

  // 3. other users pointing at the duplicate
  log.sybilRepointed += await knex('users')
    .where('sybil_user_id', dupId)
    .whereNot('id', keepId)
    .update({ sybil_user_id: keepId })
  log.referrerRepointed += await knex('users')
    .where('referrer', dupId)
    .whereNot('id', keepId)
    .update({ referrer: keepId })
  // dupId itself may still reference keepId; clear before delete
  await knex('users')
    .where('id', dupId)
    .update({ sybil_user_id: null, referrer: null })

  await knex('users').where('id', dupId).del()
  log.usersDeleted++
}

export async function up(knex) {
  const groups = (
    await knex.raw(
      `select lower(address) as addr, array_agg(id order by id) as ids
       from users group by lower(address) having count(*) > 1`
    )
  ).rows
  const log = {
    groups: groups.length,
    usersDeleted: 0,
    completionsMoved: 0,
    completionsMerged: 0,
    poapsMoved: 0,
    questsMoved: 0,
    sybilRepointed: 0,
    referrerRepointed: 0,
  }
  for (const { ids } of groups) {
    const [keepId, ...dupIds] = ids
    for (const dupId of dupIds) await mergeUser(knex, keepId, dupId, log)
  }
  // eslint-disable-next-line no-console
  console.log('mergeDuplicateUsers', JSON.stringify(log))
  await knex.raw(
    'create unique index users_address_lower_unique on users (lower(address))'
  )
}

export async function down(knex) {
  // the merge itself is not reversible; a JSON backup is taken before applying
  await knex.raw('drop index if exists users_address_lower_unique')
}

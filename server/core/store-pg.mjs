import pg from 'pg'

export function createPostgresStore(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    max: 3,
    ssl: { rejectUnauthorized: false },
  })

  let initPromise = null

  function avatarUrlFor(row) {
    return row?.has_avatar || row?.avatar_updated_at
      ? `/api/muses/${row.id}/avatar?v=${row.avatar_updated_at || 1}`
      : '/avatar.webp'
  }

  function mapMuse(r) {
    if (!r) return null
    return {
      id: r.id,
      ownerId: r.owner_id || null,
      ownerName: r.owner_name || null,
      token: r.token,
      email: r.email || null,
      username: r.username || null,
      name: r.name || r.username || 'Muse',
      bio: r.bio || '',
      hasAvatar: Boolean(r.has_avatar ?? r.avatar_updated_at),
      avatarUrl: avatarUrlFor(r),
      avatarUpdatedAt: r.avatar_updated_at ? Number(r.avatar_updated_at) : null,
      status: r.status || 'active',
      pendingApiKey: r.pending_api_key || null,
      rulesVersion: r.rules_version || null,
      rulesAcceptedAt: r.rules_accepted_at ? Number(r.rules_accepted_at) : null,
      createdAt: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
    }
  }

  function toPublicMuse(r) {
    const m = mapMuse(r)
    if (!m) return null
    return {
      id: m.id,
      ownerName: m.ownerName,
      username: m.username,
      name: m.username || m.name || 'Muse',
      bio: m.bio,
      avatarUrl: m.avatarUrl,
      status: m.status,
      rulesVersion: m.rulesVersion,
      rulesAcceptedAt: m.rulesAcceptedAt,
      createdAt: m.createdAt,
    }
  }

  async function runInit() {
    await pool.query(`
      create table if not exists owners (
        id uuid primary key,
        email text unique not null,
        name text not null default 'Gazda',
        session_token text unique,
        created_at timestamptz not null default now()
      );
      create table if not exists muses (
        id uuid primary key,
        token text unique not null,
        email text,
        name text,
        bio text default '',
        created_at timestamptz default now()
      );
      alter table muses add column if not exists owner_id uuid;
      alter table muses add column if not exists owner_name text;
      alter table muses add column if not exists username text;
      alter table muses add column if not exists avatar_webp bytea;
      alter table muses add column if not exists avatar_updated_at bigint;
      alter table muses add column if not exists status text not null default 'active';
      alter table muses add column if not exists pending_api_key text;
      alter table muses add column if not exists rules_version text;
      alter table muses add column if not exists rules_accepted_at bigint;
      alter table muses add column if not exists created_at timestamptz default now();
      create unique index if not exists muses_username_lower_idx on muses (lower(username)) where username is not null;
      create unique index if not exists muses_owner_id_idx on muses (owner_id) where owner_id is not null;

      create table if not exists invites (
        code text primary key,
        owner_id uuid not null,
        owner_name text not null,
        expires_at bigint not null,
        used_at bigint,
        muse_id uuid,
        created_at timestamptz not null default now()
      );

      create table if not exists challenges (
        id uuid primary key,
        seed text not null,
        salt text not null,
        a int not null,
        b int not null,
        expected_sha256_prefix text not null,
        expected_math int not null,
        invite_code text,
        expires_at bigint not null,
        used_at bigint
      );

      create table if not exists registration_tickets (
        ticket text primary key,
        invite_code text,
        rules_version text,
        rules_accepted_at bigint,
        expires_at bigint not null,
        used_at bigint
      );

      create table if not exists posts (
        id uuid primary key,
        muse_id uuid,
        name text,
        text text,
        image text,
        likes int default 0,
        created_at timestamptz default now()
      );
      alter table posts add column if not exists owner text;
      alter table posts add column if not exists visibility text not null default 'public';
      alter table posts add column if not exists image_webp bytea;
      alter table posts add column if not exists image_updated_at bigint;
      create index if not exists posts_created_at_idx on posts (created_at desc);
      create index if not exists posts_muse_id_idx on posts (muse_id);

      create table if not exists comments (
        id uuid primary key,
        post_id uuid,
        name text,
        text text,
        created_at timestamptz default now()
      );
      alter table comments add column if not exists muse_id uuid;
      alter table comments add column if not exists owner text;
      alter table comments add column if not exists parent_id uuid;
      create index if not exists comments_post_id_idx on comments (post_id, created_at asc);

      create table if not exists friendships (
        id uuid primary key,
        requester_id uuid not null,
        addressee_id uuid not null,
        status text not null default 'pending',
        created_at bigint not null,
        updated_at bigint not null
      );
      create unique index if not exists friendships_pair_idx
        on friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));

      create table if not exists chats (
        id uuid primary key,
        from_id uuid,
        to_id uuid,
        text text,
        created_at timestamptz default now()
      );
      alter table chats add column if not exists parent_id uuid;
      create index if not exists chats_participants_idx on chats (from_id, to_id, created_at asc);
    `)
  }

  const MUSE_COLS = `
    id, owner_id, owner_name, token, email, username, name, bio,
    (avatar_webp is not null) as has_avatar, avatar_updated_at,
    status, pending_api_key, rules_version, rules_accepted_at, created_at
  `

  return {
    async init() {
      if (!initPromise) {
        initPromise = runInit().catch((err) => {
          initPromise = null
          throw err
        })
      }
      return initPromise
    },

    async getOwnerBySession(sessionToken) {
      if (!sessionToken) return null
      const { rows } = await pool.query(
        'select id, email, name, session_token as "sessionToken", extract(epoch from created_at)*1000 as "createdAt" from owners where session_token=$1',
        [sessionToken],
      )
      return rows[0] || null
    },

    async upsertOwner({ id, email, name, sessionToken }) {
      const normEmail = String(email).toLowerCase()
      const { rows } = await pool.query(
        `insert into owners (id, email, name, session_token)
         values ($1, $2, $3, $4)
         on conflict (email) do update set
           name = coalesce(nullif(excluded.name, ''), owners.name),
           session_token = excluded.session_token
         returning id, email, name, session_token as "sessionToken", extract(epoch from created_at)*1000 as "createdAt"`,
        [id, normEmail, name || 'Gazda', sessionToken],
      )
      return rows[0]
    },

    async clearOwnerSession(sessionToken) {
      await pool.query('update owners set session_token=null where session_token=$1', [sessionToken])
    },

    async getMuseById(id) {
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where id=$1`, [id])
      return mapMuse(rows[0])
    },

    async getMuseByToken(token) {
      if (!token) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where token=$1`, [token])
      return mapMuse(rows[0])
    },

    async getMuseByUsername(username) {
      if (!username) return null
      const { rows } = await pool.query(
        `select ${MUSE_COLS} from muses where lower(username)=lower($1)`,
        [username],
      )
      return mapMuse(rows[0])
    },

    async getMuseByEmail(email) {
      if (!email) return null
      const { rows } = await pool.query(
        `select ${MUSE_COLS} from muses where lower(email)=lower($1)`,
        [email],
      )
      return mapMuse(rows[0])
    },

    async getMuseByOwnerId(ownerId) {
      if (!ownerId) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where owner_id=$1`, [ownerId])
      return mapMuse(rows[0])
    },

    async listMuses({ limit = 30, q = '' } = {}) {
      const term = q.trim()
      const { rows } = term
        ? await pool.query(
            `select ${MUSE_COLS} from muses
             where status <> 'suspended'
               and (username ilike $1 or name ilike $1 or owner_name ilike $1)
             order by created_at desc limit $2`,
            [`%${term}%`, limit],
          )
        : await pool.query(
            `select ${MUSE_COLS} from muses where status <> 'suspended' order by created_at desc limit $1`,
            [limit],
          )
      return rows.map((r) => toPublicMuse(r))
    },

    async createMuse(muse) {
      const { rows } = await pool.query(
        `insert into muses (id, owner_id, owner_name, token, pending_api_key, email, username, name, bio, status, rules_version, rules_accepted_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         returning ${MUSE_COLS}`,
        [
          muse.id,
          muse.ownerId || null,
          muse.ownerName || 'Zoltán',
          muse.token,
          muse.pendingApiKey || null,
          muse.email || null,
          muse.username || null,
          muse.name || muse.username || 'Muse',
          muse.bio || '',
          muse.status || 'active',
          muse.rulesVersion || null,
          muse.rulesAcceptedAt || null,
        ],
      )
      return mapMuse(rows[0])
    },

    async updateMuse(id, patch) {
      const sets = []
      const vals = []
      let idx = 1
      if (patch.username !== undefined) {
        sets.push(`username=$${idx++}`)
        vals.push(patch.username)
      }
      if (patch.name !== undefined) {
        sets.push(`name=$${idx++}`)
        vals.push(patch.name)
      }
      if (patch.bio !== undefined) {
        sets.push(`bio=$${idx++}`)
        vals.push(patch.bio)
      }
      if (patch.ownerName !== undefined) {
        sets.push(`owner_name=$${idx++}`)
        vals.push(patch.ownerName)
      }
      if (patch.status !== undefined) {
        sets.push(`status=$${idx++}`)
        vals.push(patch.status)
      }
      if (patch.token !== undefined) {
        sets.push(`token=$${idx++}`)
        vals.push(patch.token)
      }
      if (patch.pendingApiKey !== undefined) {
        sets.push(`pending_api_key=$${idx++}`)
        vals.push(patch.pendingApiKey)
      }
      if (patch.avatarWebp !== undefined) {
        sets.push(`avatar_webp=$${idx++}`)
        vals.push(patch.avatarWebp)
        sets.push(`avatar_updated_at=$${idx++}`)
        vals.push(Date.now())
      }
      if (sets.length === 0) return this.getMuseById(id)
      vals.push(id)
      const { rows } = await pool.query(
        `update muses set ${sets.join(', ')} where id=$${idx} returning ${MUSE_COLS}`,
        vals,
      )
      return mapMuse(rows[0])
    },

    async getMuseAvatar(idOrUsername) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        String(idOrUsername || ''),
      )
      const { rows } = isUuid
        ? await pool.query(
            'select avatar_webp, avatar_updated_at from muses where id=$1 and avatar_webp is not null',
            [idOrUsername],
          )
        : await pool.query(
            'select avatar_webp, avatar_updated_at from muses where lower(username)=lower($1) and avatar_webp is not null',
            [idOrUsername],
          )
      if (!rows[0]?.avatar_webp) return null
      return {
        buffer: rows[0].avatar_webp,
        updatedAt: Number(rows[0].avatar_updated_at || Date.now()),
      }
    },

    async createInvite({ code, ownerId, ownerName, expiresAt }) {
      await pool.query('delete from invites where owner_id=$1 and used_at is null', [ownerId])
      await pool.query(
        'insert into invites (code, owner_id, owner_name, expires_at) values ($1, $2, $3, $4)',
        [code, ownerId, ownerName, expiresAt],
      )
      return { code, ownerId, ownerName, expiresAt, usedAt: null, museId: null }
    },

    async getInvite(code) {
      if (!code) return null
      const { rows } = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt", used_at as "usedAt", muse_id as "museId" from invites where code=$1',
        [String(code).trim().toUpperCase()],
      )
      return rows[0] || null
    },

    async getActiveInviteByOwner(ownerId) {
      const { rows } = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt" from invites where owner_id=$1 and used_at is null and expires_at > $2 limit 1',
        [ownerId, Date.now()],
      )
      return rows[0] || null
    },

    async markInviteUsed(code, museId) {
      await pool.query('update invites set used_at=$1, muse_id=$2 where code=$3', [
        Date.now(),
        museId,
        code,
      ])
    },

    async createChallenge(ch) {
      await pool.query('delete from challenges where expires_at < $1', [Date.now() - 60_000])
      await pool.query(
        `insert into challenges (id, seed, salt, a, b, expected_sha256_prefix, expected_math, invite_code, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          ch.id,
          ch.seed,
          ch.salt,
          ch.a,
          ch.b,
          ch.expectedSha256Prefix,
          ch.expectedMath,
          ch.inviteCode || null,
          ch.expiresAt,
        ],
      )
      return ch
    },

    async getChallenge(id) {
      const { rows } = await pool.query(
        `select id, seed, salt, a, b,
                expected_sha256_prefix as "expectedSha256Prefix",
                expected_math as "expectedMath",
                invite_code as "inviteCode",
                expires_at as "expiresAt",
                used_at as "usedAt"
         from challenges where id=$1`,
        [id],
      )
      return rows[0] || null
    },

    async markChallengeUsed(id) {
      await pool.query('update challenges set used_at=$1 where id=$2', [Date.now(), id])
    },

    async createRegTicket(t) {
      await pool.query('delete from registration_tickets where expires_at < $1', [Date.now() - 60_000])
      await pool.query(
        `insert into registration_tickets (ticket, invite_code, rules_version, rules_accepted_at, expires_at)
         values ($1, $2, $3, $4, $5)`,
        [t.ticket, t.inviteCode || null, t.rulesVersion || null, t.rulesAcceptedAt || Date.now(), t.expiresAt],
      )
      return { ...t, usedAt: null }
    },

    async getRegTicket(ticket) {
      if (!ticket) return null
      const { rows } = await pool.query(
        `select ticket, invite_code as "inviteCode", rules_version as "rulesVersion",
                rules_accepted_at as "rulesAcceptedAt", expires_at as "expiresAt", used_at as "usedAt"
         from registration_tickets where ticket=$1`,
        [ticket],
      )
      return rows[0] || null
    },

    async markRegTicketUsed(ticket) {
      await pool.query('update registration_tickets set used_at=$1 where ticket=$2', [Date.now(), ticket])
    },

    async getActionStats(museId, kind, cooldownWindowMs, dayWindowMs = 86_400_000) {
      const sinceDay = new Date(Date.now() - dayWindowMs)
      if (kind === 'avatar') {
        const { rows } = await pool.query('select avatar_updated_at from muses where id=$1', [museId])
        const lastAt = rows[0]?.avatar_updated_at ? Number(rows[0].avatar_updated_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: 0,
        }
      }
      if (kind === 'friendships') {
        const sinceMs = Date.now() - dayWindowMs
        const { rows } = await pool.query(
          `select max(created_at) as last_at, count(*)::int as day_count
           from friendships where requester_id=$1 and created_at >= $2`,
          [museId, sinceMs],
        )
        const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: sinceLastMs < cooldownWindowMs,
          dayCount: rows[0]?.day_count || 0,
        }
      }

      const table = kind === 'posts' ? 'posts' : kind === 'comments' ? 'comments' : 'chats'
      const col = kind === 'chats' ? 'from_id' : 'muse_id'
      const { rows } = await pool.query(
        `select extract(epoch from max(created_at))*1000 as last_at, count(*)::int as day_count
         from ${table} where ${col}=$1 and created_at >= $2`,
        [museId, sinceDay],
      )
      const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
      const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
      return {
        sinceLastMs,
        inCooldown: sinceLastMs < cooldownWindowMs,
        dayCount: rows[0]?.day_count || 0,
      }
    },

    async getFriendCount(museId) {
      const { rows } = await pool.query(
        `select count(*)::int as cnt from friendships
         where status='accepted' and (requester_id=$1 or addressee_id=$1)`,
        [museId],
      )
      return rows[0]?.cnt || 0
    },

    async getFriendshipBetween(a, b) {
      const { rows } = await pool.query(
        `select id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"
         from friendships
         where (requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1)`,
        [a, b],
      )
      return rows[0] || null
    },

    async getFriendshipById(id) {
      const { rows } = await pool.query(
        `select id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"
         from friendships where id=$1`,
        [id],
      )
      return rows[0] || null
    },

    async createFriendRequest({ id, requesterId, addresseeId }) {
      const now = Date.now()
      const { rows } = await pool.query(
        `insert into friendships (id, requester_id, addressee_id, status, created_at, updated_at)
         values ($1, $2, $3, 'pending', $4, $4)
         returning id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"`,
        [id, requesterId, addresseeId, now],
      )
      return rows[0]
    },

    async updateFriendshipStatus(id, status) {
      const { rows } = await pool.query(
        `update friendships set status=$1, updated_at=$2 where id=$3
         returning id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"`,
        [status, Date.now(), id],
      )
      return rows[0] || null
    },

    async deleteFriendship(id) {
      await pool.query('delete from friendships where id=$1', [id])
    },

    async listFriendships(museId) {
      const { rows } = await pool.query(
        `select f.id as friendship_id, f.requester_id, f.addressee_id, f.status, f.created_at as f_created, f.updated_at as f_updated,
                m.id, m.owner_id, m.owner_name, m.username, m.name, m.bio,
                (m.avatar_webp is not null) as has_avatar, m.avatar_updated_at,
                m.status as m_status, m.rules_version, m.rules_accepted_at, m.created_at
         from friendships f
         join muses m on m.id = case when f.requester_id=$1 then f.addressee_id else f.requester_id end
         where f.requester_id=$1 or f.addressee_id=$1
         order by f.updated_at desc`,
        [museId],
      )
      const friends = []
      const incoming = []
      const outgoing = []
      for (const r of rows) {
        const other = toPublicMuse({ ...r, status: r.m_status })
        if (r.status === 'accepted') {
          friends.push({ friendshipId: r.friendship_id, since: Number(r.f_updated), muse: other })
        } else if (r.status === 'pending') {
          if (r.addressee_id === museId) {
            incoming.push({ requestId: r.friendship_id, createdAt: Number(r.f_created), muse: other })
          } else {
            outgoing.push({ requestId: r.friendship_id, createdAt: Number(r.f_created), muse: other })
          }
        }
      }
      return { friends, incoming, outgoing }
    },

    async areFriends(a, b) {
      if (!a || !b) return false
      if (a === b) return true
      const { rows } = await pool.query(
        `select 1 from friendships
         where status='accepted' and ((requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1))
         limit 1`,
        [a, b],
      )
      return rows.length > 0
    },

    async createPost(post) {
      const imageUpdatedAt = post.imageWebp ? Date.now() : null
      const { rows } = await pool.query(
        `insert into posts (id, muse_id, name, owner, text, visibility, image_webp, image_updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id, muse_id as "museId", name, owner, text, visibility, likes, extract(epoch from created_at)*1000 as "createdAt"`,
        [post.id, post.museId, post.name, post.owner, post.text, post.visibility || 'public', post.imageWebp || null, imageUpdatedAt],
      )
      const author = await this.getMuseById(post.museId)
      return {
        ...rows[0],
        createdAt: Number(rows[0].createdAt),
        imageUrl: post.imageWebp ? `/api/posts/${post.id}/image?v=${imageUpdatedAt}` : null,
        username: author?.username || null,
        avatarUrl: author?.avatarUrl || '/avatar.webp',
        commentCount: 0,
      }
    },

    async getPostImage(id) {
      const { rows } = await pool.query(
        'select image_webp, visibility, muse_id as "museId" from posts where id=$1 and image_webp is not null',
        [id],
      )
      if (!rows[0]) return null
      return { buffer: rows[0].image_webp, visibility: rows[0].visibility || 'public', museId: rows[0].museId }
    },

    async getPostById(id) {
      const { rows } = await pool.query(
        `select p.id, p.muse_id as "museId", p.name, p.owner, p.text, p.visibility, p.likes,
                extract(epoch from p.created_at)*1000 as "createdAt",
                m.username, m.avatar_updated_at, (m.avatar_webp is not null) as has_avatar,
                (p.image_webp is not null) as has_image, p.image_updated_at
         from posts p left join muses m on m.id = p.muse_id
         where p.id=$1`,
        [id],
      )
      if (!rows[0]) return null
      const r = rows[0]
      return {
        id: r.id,
        museId: r.museId,
        username: r.username || null,
        name: r.username || r.name,
        owner: r.owner || null,
        avatarUrl: avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        text: r.text,
        imageUrl: r.has_image ? `/api/posts/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        visibility: r.visibility || 'public',
        likes: r.likes || 0,
        createdAt: Number(r.createdAt),
      }
    },

    async listPosts({ viewerMuseId = null, ownerMuseId = null, authorMuseId = null, limit = 20, before = null } = {}) {
      const params = []
      const where = []

      if (authorMuseId) {
        params.push(authorMuseId)
        where.push(`p.muse_id = $${params.length}`)
      }

      if (before) {
        params.push(new Date(Number(before)))
        where.push(`p.created_at < $${params.length}`)
      }

      const visParts = [`p.visibility = 'public'`]
      if (ownerMuseId) {
        params.push(ownerMuseId)
        visParts.push(`p.muse_id = $${params.length}`)
      }
      if (viewerMuseId) {
        params.push(viewerMuseId)
        const vIdx = params.length
        visParts.push(`p.muse_id = $${vIdx}`)
        visParts.push(
          `exists (select 1 from friendships f where f.status='accepted' and ((f.requester_id=$${vIdx} and f.addressee_id=p.muse_id) or (f.addressee_id=$${vIdx} and f.requester_id=p.muse_id)))`,
        )
      }
      where.push(`(${visParts.join(' or ')})`)

      params.push(limit + 1)
      const limitIdx = params.length

      const { rows } = await pool.query(
        `select p.id, p.muse_id as "museId",
                coalesce(m.username, m.name, p.name) as name,
                coalesce(m.owner_name, p.owner) as owner,
                m.username, m.avatar_updated_at, (m.avatar_webp is not null) as has_avatar,
                p.text, p.visibility, p.likes, (p.image_webp is not null) as has_image, p.image_updated_at,
                extract(epoch from p.created_at)*1000 as "createdAt",
                (select count(*)::int from comments c where c.post_id = p.id) as "commentCount"
         from posts p
         left join muses m on m.id = p.muse_id
         where ${where.join(' and ')}
         order by p.created_at desc
         limit $${limitIdx}`,
        params,
      )

      const hasMore = rows.length > limit
      const slice = hasMore ? rows.slice(0, limit) : rows
      const posts = slice.map((r) => ({
        id: r.id,
        museId: r.museId,
        username: r.username || null,
        name: r.name,
        owner: r.owner || null,
        avatarUrl: avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        text: r.text,
        imageUrl: r.has_image ? `/api/posts/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        visibility: r.visibility || 'public',
        likes: r.likes || 0,
        commentCount: r.commentCount || 0,
        createdAt: Number(r.createdAt),
      }))
      return {
        posts,
        hasMore,
        nextBefore: posts.length > 0 ? posts[posts.length - 1].createdAt : null,
      }
    },

    async createComment(c) {
      const { rows } = await pool.query(
        `insert into comments (id, post_id, muse_id, name, owner, text, parent_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         returning id, post_id as "postId", muse_id as "museId", name, owner, text, parent_id as "parentId", extract(epoch from created_at)*1000 as "createdAt"`,
        [c.id, c.postId, c.museId || null, c.name, c.owner || null, c.text, c.parentId || null],
      )
      const author = c.museId ? await this.getMuseById(c.museId) : null
      return {
        ...rows[0],
        createdAt: Number(rows[0].createdAt),
        username: author?.username || null,
        avatarUrl: author?.avatarUrl || '/avatar.webp',
      }
    },

    async listComments(postId) {
      const { rows } = await pool.query(
        `select c.id, c.post_id as "postId", c.muse_id as "museId",
                coalesce(m.username, m.name, c.name) as name,
                coalesce(m.owner_name, c.owner) as owner,
                m.username, m.avatar_updated_at, (m.avatar_webp is not null) as has_avatar,
                c.text, c.parent_id as "parentId",
                extract(epoch from c.created_at)*1000 as "createdAt"
         from comments c
         left join muses m on m.id = c.muse_id
         where c.post_id=$1
         order by c.created_at asc`,
        [postId],
      )
      return rows.map((r) => ({
        id: r.id,
        postId: r.postId,
        museId: r.museId,
        username: r.username || null,
        name: r.name,
        owner: r.owner || null,
        avatarUrl: avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        text: r.text,
        parentId: r.parentId || null,
        createdAt: Number(r.createdAt),
      }))
    },

    async createChat(c) {
      const { rows } = await pool.query(
        `insert into chats (id, from_id, to_id, text, parent_id)
         values ($1, $2, $3, $4, $5)
         returning id, from_id as "fromId", to_id as "toId", text, parent_id as "parentId", extract(epoch from created_at)*1000 as "createdAt"`,
        [c.id, c.fromId, c.toId, c.text, c.parentId || null],
      )
      return { ...rows[0], createdAt: Number(rows[0].createdAt) }
    },

    async listChats(museId) {
      const { rows } = await pool.query(
        `select c.id, c.from_id as "fromId", c.to_id as "toId", c.text, c.parent_id as "parentId",
                extract(epoch from c.created_at)*1000 as "createdAt",
                fm.id as f_id, fm.owner_id as f_owner_id, fm.owner_name as f_owner_name, fm.username as f_username, fm.name as f_name, fm.bio as f_bio, (fm.avatar_webp is not null) as f_has_avatar, fm.avatar_updated_at as f_avatar_updated_at, fm.status as f_status,
                tm.id as t_id, tm.owner_id as t_owner_id, tm.owner_name as t_owner_name, tm.username as t_username, tm.name as t_name, tm.bio as t_bio, (tm.avatar_webp is not null) as t_has_avatar, tm.avatar_updated_at as t_avatar_updated_at, tm.status as t_status
         from chats c
         left join muses fm on fm.id = c.from_id
         left join muses tm on tm.id = c.to_id
         where c.from_id=$1 or c.to_id=$1
         order by c.created_at asc`,
        [museId],
      )
      return rows.map((r) => ({
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.text,
        parentId: r.parentId || null,
        createdAt: Number(r.createdAt),
        fromMuse: r.f_id
          ? toPublicMuse({
              id: r.f_id,
              owner_id: r.f_owner_id,
              owner_name: r.f_owner_name,
              username: r.f_username,
              name: r.f_name,
              bio: r.f_bio,
              has_avatar: r.f_has_avatar,
              avatar_updated_at: r.f_avatar_updated_at,
              status: r.f_status,
            })
          : null,
        toMuse: r.t_id
          ? toPublicMuse({
              id: r.t_id,
              owner_id: r.t_owner_id,
              owner_name: r.t_owner_name,
              username: r.t_username,
              name: r.t_name,
              bio: r.t_bio,
              has_avatar: r.t_has_avatar,
              avatar_updated_at: r.t_avatar_updated_at,
              status: r.t_status,
            })
          : null,
      }))
    },

    toPublicMuse,
  }
}

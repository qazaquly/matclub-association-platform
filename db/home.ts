import { unstable_cache, revalidateTag } from "next/cache";
import { Client } from "pg";
import { ensureDatabase } from "@/db/bootstrap";
import { runtimeEnv } from "@/lib/runtime-env";
import { defaultPublicContent, displayedContentValue, type PublicContentValues } from "@/lib/public-content";

const homeCacheTag = "public-home";

type Card = { slug: string; title: string; coverMediaId: string | null; publishedAt: string };
type HomeData = {
  content: PublicContentValues;
  catalog: {
    news: Array<Card & { lead: string }>;
    projects: Array<Card & { summary: string }>;
    branchCount: number;
    projectCount: number;
  };
  events: Array<{
    id: string; slug: string; title: string; summary: string; status: string;
    startAt: string; eventFormat: string; venue: string | null; regionName: string | null;
    branch: { regionName: string } | null;
  }>;
  featured: (Card & {
    kind: "news" | "publications" | "projects";
    summary: string; section: string; href: string;
  }) | null;
};

type HomeQueryResult = Omit<HomeData, "content"> & {
  contentRows: Array<{ key: string; value: string; updatedBy: string | null }>;
};

// This fixed, read-only query does not need the Prisma query compiler on cache misses.
const homeQuery = `
    WITH settings AS MATERIALIZED (
      SELECT key, value, updated_by AS "updatedBy" FROM public_content
    ), story_selection AS (
      SELECT split_part(value, '/', 1) AS kind, split_part(value, '/', 2) AS id
      FROM settings WHERE key = 'selection.home.story'
    ), selected_story AS (
      SELECT n.slug, n.title, n.cover_media_id AS "coverMediaId", n.published_at AT TIME ZONE 'UTC' AS "publishedAt",
        n.lead AS summary, 'news' AS kind, 'Жаңалықтар' AS section, '/news/' || n.slug AS href
      FROM news n JOIN story_selection s ON s.kind = 'news' AND s.id = n.id
      WHERE n.status = 'PUBLISHED' AND n.archived_at IS NULL AND n.published_at IS NOT NULL
      UNION ALL
      SELECT p.slug, p.title, p.cover_media_id, p.published_at AT TIME ZONE 'UTC',
        p.summary, 'projects', 'Жобалар', '/projects/' || p.slug
      FROM public_projects p JOIN story_selection s ON s.kind = 'projects' AND s.id = p.id
      WHERE p.status = 'PUBLISHED' AND p.archived_at IS NULL AND p.published_at IS NOT NULL
      UNION ALL
      SELECT p.slug, p.title, p.cover_media_id, p.published_at AT TIME ZONE 'UTC',
        p.summary, 'publications', 'Материалдар', '/publications/' || p.slug
      FROM publications p JOIN story_selection s ON s.kind = 'publications' AND s.id = p.id
      WHERE p.status = 'PUBLISHED' AND p.archived_at IS NULL AND p.published_at IS NOT NULL
    )
    SELECT jsonb_build_object(
      'contentRows', (SELECT COALESCE(jsonb_agg(settings), '[]'::jsonb) FROM settings),
      'catalog', jsonb_build_object(
        'news', (SELECT COALESCE(jsonb_agg(cards), '[]'::jsonb) FROM (
          SELECT slug, title, lead, cover_media_id AS "coverMediaId", published_at AT TIME ZONE 'UTC' AS "publishedAt"
          FROM news WHERE status = 'PUBLISHED' AND archived_at IS NULL AND published_at IS NOT NULL
          ORDER BY published_at DESC, id ASC LIMIT 3
        ) cards),
        'projects', (SELECT COALESCE(jsonb_agg(cards), '[]'::jsonb) FROM (
          SELECT slug, title, summary, cover_media_id AS "coverMediaId", published_at AT TIME ZONE 'UTC' AS "publishedAt"
          FROM public_projects WHERE status = 'PUBLISHED' AND archived_at IS NULL AND published_at IS NOT NULL
          ORDER BY display_order ASC, published_at DESC, id ASC LIMIT 2
        ) cards),
        'branchCount', (SELECT count(*) FROM branches WHERE archived_at IS NULL),
        'projectCount', (SELECT count(*) FROM public_projects
          WHERE status = 'PUBLISHED' AND archived_at IS NULL AND published_at IS NOT NULL)
      ),
      'events', (SELECT COALESCE(jsonb_agg(cards), '[]'::jsonb) FROM (
        SELECT e.id, e.slug, e.title, e.summary, e.status, e.start_at AT TIME ZONE 'UTC' AS "startAt",
          e.event_format AS "eventFormat", e.venue, e.region_name AS "regionName",
          CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('regionName', b.region_name) END AS branch
        FROM events e LEFT JOIN branches b ON b.id = e.branch_id
        WHERE e.status IN ('PUBLISHED', 'POSTPONED') AND e.published_at IS NOT NULL
          AND e.archived_at IS NULL AND e.start_at >= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        ORDER BY CASE WHEN 'events/' || e.id = (
          SELECT value FROM settings WHERE key = 'selection.home.event'
        ) THEN 0 ELSE 1 END, e.start_at ASC, e.id ASC
        LIMIT 2
      ) cards),
      'featured', (SELECT to_jsonb(selected_story) FROM selected_story LIMIT 1)
    ) AS data
  `;
async function readHomeData(): Promise<HomeData> {
  await ensureDatabase();
  const connectionString = runtimeEnv("DATABASE_URL");
  if (!connectionString) throw new Error("DATABASE_URL is required for the PostgreSQL connection.");
  const client = new Client({ connectionString });
  try {
    await client.connect();
    const { rows } = await client.query<{ data: HomeQueryResult }>(homeQuery);
    const { contentRows, ...data } = rows[0].data;
    const content = defaultPublicContent();
    for (const entry of contentRows) {
      const key = entry.key as keyof PublicContentValues;
      if (key in content) content[key] = displayedContentValue(key, entry);
    }
    return { ...data, content };
  } finally {
    await client.end();
  }
}

const cachedHomeData = unstable_cache(readHomeData, ["public-home-v1"], {
  revalidate: 60,
  tags: [homeCacheTag],
});

export async function getHomeData() {
  try {
    return await cachedHomeData();
  } catch {
    return readHomeData();
  }
}

export async function invalidateHomeData() {
  try {
    await revalidateTag(homeCacheTag, { expire: 0 });
  } catch {
    console.error("Homepage cache invalidation failed. The cache will expire automatically.");
  }
}

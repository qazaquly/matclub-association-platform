export interface HomeCacheNamespace {
  get<T>(key: string, type: "json"): Promise<T | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

type PublicHomeResponse = { html: string; headers: Array<[string, string]>; expiresAt: number };
const lifetimeSeconds = 60;
const origins = [
  "https://mathclub.kz", "https://www.mathclub.kz",
  "https://matclub.kz", "https://www.matclub.kz",
  "https://matclub.bilimnews.workers.dev",
];
const keyFor = (origin: string, version: string) => `public-home-html-v1:${version}:${origin}`;

export function isPublicHomeRequest(request: Request) {
  const url = new URL(request.url);
  return request.method === "GET" && url.pathname === "/" && !url.search
    && !request.headers.has("cookie") && !request.headers.has("authorization")
    && !request.headers.has("rsc") && !request.headers.has("next-router-state-tree")
    && !request.headers.has("x-nextjs-data")
    && !request.headers.get("accept")?.includes("text/x-component");
}

export async function readPublicHomeResponse(request: Request, namespace: HomeCacheNamespace | undefined, version = "local") {
  if (!namespace || !isPublicHomeRequest(request)) return null;
  try {
    const cached = await namespace.get<PublicHomeResponse>(keyFor(new URL(request.url).origin, version), "json");
    if (!cached || cached.expiresAt <= Date.now()) return null;
    const headers = new Headers(cached.headers);
    headers.set("X-Mathclub-Home-Cache", "HIT");
    return new Response(cached.html, { status: 200, headers });
  } catch {
    return null;
  }
}

export async function storePublicHomeResponse(request: Request, response: Response, namespace: HomeCacheNamespace | undefined, version = "local") {
  if (!namespace || !isPublicHomeRequest(request) || response.status !== 200
    || !response.headers.get("content-type")?.includes("text/html")
    || response.headers.has("set-cookie")) return;
  try {
    const html = await response.clone().text();
    const headers = [...response.headers.entries()];
    await namespace.put(keyFor(new URL(request.url).origin, version), JSON.stringify({
      html, headers, expiresAt: Date.now() + lifetimeSeconds * 1000,
    } satisfies PublicHomeResponse), { expirationTtl: lifetimeSeconds });
  } catch {
    // An unavailable cache must not prevent the freshly rendered page from opening.
  }
}

export async function invalidatePublicHomeResponses(namespace: HomeCacheNamespace | undefined, origin: string, version = "local") {
  if (!namespace) return;
  try {
    await Promise.all([...new Set([...origins, origin])].map(value => namespace.delete(keyFor(value, version))));
  } catch {
    console.error("Public homepage response cache invalidation failed. Entries expire after 60 seconds.");
  }
}

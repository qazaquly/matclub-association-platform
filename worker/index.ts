/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { isHomeDocument, renderHomeDocument } from "./home-document";
import { withRequestDatabase } from "@/db";
import { renewPreviousSession } from "@/lib/auth";
import { runArchiveRetention } from "@/lib/archive-retention";
import { configureRuntimeEnv } from "@/lib/runtime-env";
import { invalidateHomeData } from "@/db/home";
import { readPublicHomeResponse, storePublicHomeResponse, invalidatePublicHomeResponses, type HomeCacheNamespace } from "./public-home-cache";

interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetFetcher;
  DATABASE_URL?: string;
  AUTH_SECRET?: string;
  ENVIRONMENT?: string;
  EMAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  APP_BASE_URL?: string;
  VINEXT_KV_CACHE?: HomeCacheNamespace;
  WORKER_VERSION?: { id: string };
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (["matclub.kz", "www.matclub.kz", "www.mathclub.kz"].includes(url.hostname)) {
      url.protocol = "https:";
      url.hostname = "mathclub.kz";
      url.port = "";
      return Response.redirect(url.href, 308);
    }
    if ((request.method === "GET" || request.method === "HEAD")
      && /\.[a-zA-Z0-9]{1,16}$/.test(url.pathname)) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
    }
    return withRequestDatabase(async () => {
      configureRuntimeEnv(env as unknown as Record<string, unknown>);
      const cachedHome = await readPublicHomeResponse(request, env.VINEXT_KV_CACHE, env.WORKER_VERSION?.id);
      if (cachedHome) return cachedHome;

      if (url.pathname === "/_vinext/image") {
        const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
        return handleImageOptimization(request, {
          fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
          transformImage: async (body, { width, format, quality }) => {
            const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
            return result.response();
          },
        }, allowedWidths);
      }

      const response = isHomeDocument(request)
        ? await renderHomeDocument(request)
        : await handler.fetch(request, env, ctx);
      const publishesHomeData = /^\/api\/(?:public-content|content\/(?:news|publications|projects)(?:\/[^/]+)?|events(?:\/[^/]+(?:\/(?:result|news))?)?|branches\/[^/]+)$/.test(url.pathname);
      const published = response.ok || (response.status === 303 && new URL(response.headers.get("Location") ?? "/", request.url).searchParams.has("success"));
      if (request.method !== "GET" && request.method !== "HEAD" && publishesHomeData && published) {
        await invalidateHomeData();
        await invalidatePublicHomeResponses(env.VINEXT_KV_CACHE, url.origin, env.WORKER_VERSION?.id);
      }
      const headers = new Headers(response.headers);
      if (request.method === "GET" && response.ok && headers.get("Content-Type")?.includes("text/html") && !headers.has("Set-Cookie")) {
        // A failed upgrade can retry on the next page visit.
        const renewedCookie = await renewPreviousSession(request).catch(() => null);
        if (renewedCookie) {
          headers.set("Set-Cookie", renewedCookie);
          headers.set("Cache-Control", "private, no-store");
        }
      }
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
      headers.set("X-Frame-Options", "DENY");
      headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      const securedResponse = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      await storePublicHomeResponse(request, securedResponse, env.VINEXT_KV_CACHE, env.WORKER_VERSION?.id);
      return securedResponse;
    });
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await withRequestDatabase(async () => {
      configureRuntimeEnv(env as unknown as Record<string, unknown>);
      const result = await runArchiveRetention(new Date(controller.scheduledTime));
      await invalidateHomeData();
      await invalidatePublicHomeResponses(env.VINEXT_KV_CACHE, env.APP_BASE_URL ?? "https://mathclub.kz", env.WORKER_VERSION?.id);
      console.log(JSON.stringify({
        message: "archive retention completed",
        cron: controller.cron,
        scheduledTime: new Date(controller.scheduledTime).toISOString(),
        ...result,
      }));
    });
  },
};

export default worker;

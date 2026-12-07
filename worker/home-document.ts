import styles from "../app/home.module.css";
import homeCss from "../app/home.module.css?inline";
import globalCss from "../app/globals.css?inline";
import { getHomeData } from "@/db/home";
import { authenticateRequest } from "@/lib/auth";
import { squareMaterial } from "@/lib/club-material";
import { eventLocation, eventStatusLabel } from "@/lib/events";
import { formatDate } from "@/lib/format";
import { kurshimReport } from "@/lib/regional-news";

// Full-document homepage requests need no RSC transport or browser hydration:
// every interaction on this page is an ordinary link. Keep the RSC route for
// component requests; share the same live data, permissions and stylesheet.
export function isHomeDocument(request: Request) {
  const url = new URL(request.url);
  return (request.method === "GET" || request.method === "HEAD") && url.pathname === "/"
    && !request.headers.has("rsc") && !request.headers.has("next-router-state-tree")
    && !request.headers.has("x-nextjs-data")
    && !request.headers.get("accept")?.includes("text/x-component");
}

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]!));
const cls = (...names: string[]) => escape(names.map(name => styles[name]).join(" "));
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const arrow = svg('<path d="M5 12h14m-6-6 6 6-6 6"/>');
const up = svg('<path d="M7 7h10v10M7 17 17 7"/>');
const login = svg('<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>');
const instagram = svg('<rect width="20" height="20" x="2" y="2" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37M17.5 6.5h.01"/>');
const sectionLink = (href: string, title: string) => `<a class="${cls("link")}" href="${escape(href)}">${escape(title)}${up}</a>`;
const media = (id: string | null) => id ? "/api/public-media/" + id : undefined;
type ResourceCard = { href: string; title: string; summary: string; label: string; image?: string };
type NewsCard = { href: string; title: string; summary: string; date: string; image?: string; regional?: boolean };
const image = (src: string | undefined, width: number, height: number, alt = "", priority = false) => src
  ? `<img src="${escape(src)}" width="${width}" height="${height}" alt="${escape(alt)}" ${priority ? 'fetchpriority="high"' : 'loading="lazy"'}/>` : "";

export async function renderHomeDocument(request: Request) {
  const [{ content, catalog, events, featured }, user] = await Promise.all([getHomeData(), authenticateRequest(request)]);
  const cabinet = Boolean(user && user.membershipStatus !== "registered_user");
  const slogan = content["home.hero.slogan"].match(/^(.+?[.!?])\s+(.+)$/u);
  const firstLine = slogan?.[1] ?? content["home.hero.slogan"];
  const secondLine = slogan?.[2];
  const projects: ResourceCard[] = catalog.projects.map(item => ({ href: "/projects/" + item.slug, title: item.title, summary: item.summary, label: "Бірлестік жобасы", image: media(item.coverMediaId) }));
  const news: NewsCard[] = catalog.news.map(item => ({ href: "/news/" + item.slug, title: item.title, summary: item.lead, date: item.publishedAt, image: media(item.coverMediaId) }));
  const pinned: ResourceCard | undefined = featured ? { href: featured.href, title: featured.title, summary: featured.summary, label: featured.section, image: media(featured.coverMediaId) } : undefined;
  const projectCards = featured?.kind === "projects" && pinned ? [pinned, ...projects.filter(item => item.href !== pinned.href)].slice(0, 2) : projects;
  const newsCards = featured?.kind === "news" && pinned ? [{ ...pinned, date: featured.publishedAt }, ...news.filter(item => item.href !== pinned.href)].slice(0, 3) : news;
  const reading = featured?.kind === "publications" ? pinned : undefined;
  const resources: ResourceCard[] = [reading ?? { ...squareMaterial, image: "/home/sabaq.jpg", label: "Сабаққа арналған материал" }, { href: "/branches", title: "Өз өңіріңіздегі филиал", label: "Өңірлік жұмыс", summary: "Өңіріңізді таңдап, жергілікті кездесулердің күнтізбесін ашыңыз.", image: "/home/onir.jpg" }];
  const [lead = { ...kurshimReport, regional: true }, ...briefs] = newsCards;
  const calendar = "/events?view=calendar&period=upcoming";
  const photoCredit = "https://mail.umcdo.edu.kz/kz/zhanalyktar/ortalyq_zhanalyqtary?page=20&title=%C2%ABoy-sandyik%C2%BB_oku_jane_matematikalyik_sauattyilyiktan_ziyatkerlyik_baykauyinyin_oblyistyik_kezenyi_ottyi_571";
  const footerLinks = [["Бірлестік туралы", "/about"], ["Басшылық пен құрылым", "/structure"], ["Материалдар", "/publications"], ["Мүшелік шарттары", "/membership/terms"], ["Байланыс", "/contact"]];
  const cards = projectCards.length ? projectCards : resources;
  const recommended = projectCards.length ? reading : undefined;
  const sideColumn = briefs.length > 0 || Boolean(recommended);
  const title = "Республикалық математиктер бірлестігі";
  const description = "Республикалық математиктер бірлестігінің цифрлық платформасы.";
  const html = `<!DOCTYPE html><html lang="kk"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title}</title><meta name="description" content="${description}"/><link rel="canonical" href="https://mathclub.kz/"/>
<meta property="og:title" content="${title}"/><meta property="og:description" content="${description}"/><meta property="og:type" content="website"/><meta property="og:url" content="https://mathclub.kz/"/><meta property="og:locale" content="kk_KZ"/><meta property="og:image" content="https://mathclub.kz/og.png"/><meta property="og:image:width" content="1200"/><meta property="og:image:height" content="630"/><meta property="og:image:alt" content="${title}"/>
<meta name="twitter:card" content="summary_large_image"/><meta name="twitter:title" content="${title}"/><meta name="twitter:description" content="${description}"/><meta name="twitter:image" content="https://mathclub.kz/og.png"/>
<link rel="preload" href="/home/oi-sandyq.jpg" as="image" fetchpriority="high"/>
<style>${globalCss}${homeCss}</style></head><body>
<div class="${cls("home")}"><a class="${cls("skip")}" href="#main">Негізгі мазмұнға өту</a>
<header class="${cls("top")}"><div class="${cls("wrap", "header")}"><a class="${cls("brand")}" href="/" aria-label="Mathclub.kz басты беті">${image("/home/logo.png", 44, 42)}<span><strong>Mathclub.kz</strong><small>Республикалық математиктер бірлестігі</small></span></a>
<nav class="${cls("nav")}" aria-label="Негізгі бөлімдер"><a href="#events">Іс-шаралар</a><a href="${projectCards.length ? "#projects" : "/projects"}">Жобалар</a><a href="#news">Жаңалықтар</a><a href="/branches">Өңірлер</a></nav>
<a class="${cls("cabinet")}" href="${user ? "/dashboard" : "/login"}">Жеке кабинет ${login}</a></div></header>
<main id="main"><section class="${cls("hero")}" aria-labelledby="slogan"><div class="${cls("wrap", "heroMain")}"><div class="${cls("heroCopy")}"><h1 id="slogan">${escape(firstLine)}${secondLine ? `<span>${escape(secondLine)}</span>` : ""}</h1><p>${escape(content["home.hero.intro"])}</p>
<div class="${cls("actions")}"><a class="${cls("warmButton")}" href="${escape(cabinet ? "/dashboard" : content["home.hero.primaryDestination"])}">${escape(cabinet ? "Жеке кабинетке өту" : content["home.hero.primaryLabel"])}${arrow}</a><a class="${cls("outlineButton")}" href="${escape(content["home.hero.secondaryDestination"])}">${escape(content["home.hero.secondaryLabel"])}</a></div></div>
<figure class="${cls("heroPhoto")}">${image("/home/oi-sandyq.jpg", 960, 1280, "Маңғыстаудағы «Ой-сандық» байқауында мұғалімдер бірге тапсырма орындап отыр.", true)}<figcaption>Маңғыстау, «Ой-сандық» байқауы · <a href="${escape(photoCredit)}">Фото дереккөзі</a></figcaption></figure></div></section>
<div class="${cls("facts")}"><div class="${cls("wrap", "factRow")}"><a class="${cls("fact")}" href="/branches"><strong>${catalog.branchCount}</strong> өңірлік филиал</a><a class="${cls("fact")}" href="/projects"><strong>${catalog.projectCount}</strong> жарияланған жоба</a>${sectionLink("/membership/terms", "Мүшелік шарттары")}</div></div>
<div class="${cls("wrap", "content")}"><div class="${cls("activities")}"><section id="events" aria-labelledby="events-title"><div class="${cls("sectionHeading")}"><h2 id="events-title">Алдағы іс-шаралар</h2>${sectionLink(calendar, "Күнтізбе")}</div><div class="${cls("eventList")}">${events.map(item => {
    const [label, hour] = formatDate(item.startAt, true).split(", "); const [day, month] = label.split(" ");
    return `<a class="${cls("event")}" href="${escape("/events/" + item.slug)}"><time class="${cls("eventDate")}" datetime="${escape(item.startAt)}" aria-label="${escape(label)}"><b>${escape(day.padStart(2, "0"))}</b><small>${escape(month)}</small></time><div class="${cls("eventCopy")}"><h3>${escape(item.title)}</h3><p>${escape(item.summary)}</p></div><div class="${cls("eventWhere")}">${escape(eventLocation(item))}<small>${escape(hour)}, Астана уақыты${item.status === "POSTPONED" ? " · " + escape(eventStatusLabel(item.status)) : ""}</small></div>${arrow}</a>`;
  }).join("")}${!events.length ? `<p class="${cls("eventEmpty")}">Алдағы іс-шаралар әзірге жарияланған жоқ.</p>` : ""}</div></section>
<aside aria-labelledby="blog-title"><a class="${cls("blog")}" href="https://www.instagram.com/yrysbek.mauit/" target="_blank" rel="noopener noreferrer" aria-label="Ырысбек Мәуіттің блогын Instagram-да оқу (жаңа қойынды)"><div class="${cls("blogId")}">${image("/home/yrysbek-mauit.png", 78, 78)}<div><h2 id="blog-title">Ырысбек Мәуіттің блогы</h2><span>@yrysbek.mauit</span></div></div><p>Есеп шығару, сабақ беру және олимпиадаға дайындық туралы.</p><span class="${cls("blogAction")}">${instagram}Instagram-да оқу${up}</span></a></aside></div>
<section class="${cls("section")}" id="projects" aria-labelledby="projects-title"><div class="${cls("sectionHeading")}"><h2 id="projects-title">${escape(projectCards.length ? content["home.projects.heading"] : "Қазір не көруге болады?")}</h2>${sectionLink(content["home.projects.ctaDestination"], content["home.projects.ctaLabel"])}</div><div class="${cls("projects")}">${cards.map(item => `<a class="${cls("project")}" href="${escape(item.href)}">${image(item.image, 220, 124)}<div class="${cls("projectCopy")}"><small>${escape(item.label)}</small><h3>${escape(item.title)}</h3><p>${escape(item.summary)}</p></div>${arrow}</a>`).join("")}</div></section>
<section class="${cls("section")}" id="news" aria-labelledby="news-title"><div class="${cls("sectionHeading")}"><h2 id="news-title">Соңғы жаңалықтар</h2>${sectionLink("/news", "Барлық жаңалық")}</div><div class="${cls(sideColumn ? "editorial" : "singleStory")}"><article><a class="${cls("photoStory")}" href="${escape(lead.href)}"${lead.regional ? ' target="_blank" rel="noopener noreferrer"' : ""}>${image(lead.image, 960, 540, lead.regional ? kurshimReport.alt : "")}<div class="${cls("storyCopy")}"><span class="${cls("meta")}"><time datetime="${escape(lead.date)}">${escape(formatDate(lead.date))}</time>${lead.regional ? " · Күршім" : ""}</span><h3>${escape(lead.title)}</h3><p>${escape(lead.summary)}</p><span class="${cls("readMore")}">Толық оқу${up}</span>${lead.regional ? `<small class="${cls("credit")}">Фото және ақпарат — ${escape(kurshimReport.source)}.</small>` : ""}</div></a></article>
${sideColumn ? `<div class="${cls("briefs")}">${briefs.length ? `<h3>Басқа жаңалықтар</h3><div class="${cls("briefList")}">${briefs.map(item => `<a href="${escape(item.href)}"><div><time datetime="${escape(item.date)}">${escape(formatDate(item.date))}</time><strong>${escape(item.title)}</strong></div>${arrow}</a>`).join("")}</div>` : ""}${recommended ? `<div><h3>Оқуға ұсынамыз</h3><div class="${cls("briefList")}"><a href="${escape(recommended.href)}"><strong>${escape(recommended.title)}</strong>${arrow}</a></div></div>` : ""}</div>` : ""}</div></section>
<section class="${cls("join")}" aria-labelledby="join-title"><div><h2 id="join-title">${escape(content["home.membership.heading"])}</h2><p>${escape(content["home.membership.intro"])}</p></div><a class="${cls("navyButton")}" href="${escape(cabinet ? "/dashboard" : content["home.membership.ctaDestination"])}">${escape(cabinet ? "Жеке кабинетке өту" : content["home.membership.ctaLabel"])}${arrow}</a></section></div></main>
<footer class="${cls("footer")}"><div class="${cls("wrap", "foot")}"><p>Республикалық математиктер бірлестігі</p><nav aria-label="Бірлестік туралы">${footerLinks.map(([label, href]) => `<a href="${href}">${label}</a>`).join("")}</nav></div></footer></div></body></html>`;
  return new Response(request.method === "HEAD" ? null : html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Mathclub-Renderer": "document" } });
}

// Builds the docs pages of the site from the repository's README and docs/*.md, after vite build.
// Each guide becomes a static page at /docs/<name>/ and the README becomes /docs/. Links between guides point to
// those pages, links to other files in the repository point to GitHub, and headings get the same ids GitHub gives
// them, so anchors written for GitHub keep working. The build fails on a link to a page or heading that is missing.
//
// usage: node scripts/build-docs.mjs   (run from site/, after vite build)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(SITE, "..");
const OUT = path.join(SITE, "dist", "docs");
const REPO = "https://github.com/agenticslabs-xyz/omen";
const HOME = "https://omen.agenticslabs.xyz";

// The order of the guides in the menu.
const PAGES = [
  { file: "README.md", slug: "", label: "Overview" },
  { file: "docs/getting-started.md", slug: "getting-started" },
  { file: "docs/writing-a-personality.md", slug: "writing-a-personality" },
  { file: "docs/training.md", slug: "training" },
  { file: "docs/deploying.md", slug: "deploying" },
  { file: "docs/front-end.md", slug: "front-end" },
  { file: "docs/art-and-nfts.md", slug: "art-and-nfts" },
  { file: "docs/how-it-works.md", slug: "how-it-works" },
  { file: "docs/omen-1.md", slug: "omen-1" },
];
const pageUrl = (slug) => (slug ? `/docs/${slug}/` : "/docs/");
const byFile = new Map(PAGES.map((p) => [p.file, p]));

// GitHub's heading ids: lower case, punctuation dropped, spaces to dashes, repeats numbered.
const slugify = (s) => s.trim().toLowerCase().replace(/[^\w\- ]/g, "").replace(/ /g, "-");
const unescape = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Where a link in a page should go on the site.
function rewrite(href, from) {
  if (/^(https?:|mailto:|#)/.test(href)) return href;
  const [p, hash] = href.split("#");
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), p));
  const page = byFile.get(target);
  if (page) return pageUrl(page.slug) + (hash ? `#${hash}` : "");
  const abs = path.join(ROOT, target);
  if (!fs.existsSync(abs)) throw new Error(`${from} links to ${href}, which is not in the repository`);
  return `${REPO}/${fs.statSync(abs).isDirectory() ? "tree" : "blob"}/main/${target}` + (hash ? `#${hash}` : "");
}

function render(page) {
  let src = fs.readFileSync(path.join(ROOT, page.file), "utf8").replace(/\r\n/g, "\n");
  // The README's banner is for GitHub. The site has the real thing on its front page.
  src = src.replace(/^<p align="center"><img[^\n]*<\/p>\n+/, "");
  // On the site the overview is the engine's page, so its title says so.
  if (page.file === "README.md") src = src.replace(/^# Omen\n/m, "# Omen engine\n");
  const ids = new Map();
  const headings = [];
  let title = "";
  const marked = new Marked({
    gfm: true,
    walkTokens(t) {
      if (t.type === "link" || t.type === "image") t.href = rewrite(t.href, page.file);
    },
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const text = unescape(html.replace(/<[^>]+>/g, ""));
        const base = slugify(text);
        const n = ids.get(base) ?? 0;
        ids.set(base, n + 1);
        const id = n ? `${base}-${n}` : base;
        if (depth === 1 && !title) title = text;
        if (depth === 2) headings.push({ id, text });
        return `<h${depth} id="${id}">${html}</h${depth}>\n`;
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        const out = /^https?:/.test(href) && !href.startsWith(HOME);
        return `<a href="${escape(href)}"${out ? ' target="_blank" rel="noreferrer"' : ""}>${text}</a>`;
      },
    },
  });
  let html = marked.parse(src);
  // Wide tables scroll inside their own box on a phone instead of widening the page.
  html = html.replace(/<table>/g, '<div class="table"><table>').replace(/<\/table>/g, "</table></div>");
  return { html, title: title || page.label, headings, ids: new Set([...ids.keys()].flatMap((k) => Array.from({ length: ids.get(k) }, (_, i) => (i ? `${k}-${i}` : k)))) };
}

const built = PAGES.map((p) => ({ ...p, ...render(p) }));
for (const p of built) p.label ||= p.title;

// Every link to a docs page or one of its headings must land.
const known = new Map(built.map((p) => [pageUrl(p.slug), p.ids]));
for (const p of built)
  for (const m of p.html.matchAll(/href="(\/docs\/[^"#]*)(?:#([^"]*))?"/g)) {
    const ids = known.get(m[1]);
    if (!ids) throw new Error(`${p.file} links to ${m[1]}, which is not a docs page`);
    if (m[2] && !ids.has(m[2])) throw new Error(`${p.file} links to ${m[1]}#${m[2]}, which has no such heading`);
  }
for (const p of built)
  for (const m of p.html.matchAll(/href="#([^"]*)"/g)) if (!p.ids.has(m[1])) throw new Error(`${p.file} links to #${m[1]}, which has no such heading`);

const menu = (current) =>
  built.map((p) => `<a href="${pageUrl(p.slug)}"${p === current ? ' class="on" aria-current="page"' : ""}>${escape(p.label)}</a>`).join("\n          ");

function page(p, i) {
  const prev = built[i - 1], next = built[i + 1];
  const onThisPage = p.headings.length > 2
    ? `<nav class="toc" aria-label="On this page">
        <p class="toc-title">On this page</p>
        ${p.headings.map((h) => `<a href="#${h.id}">${escape(h.text)}</a>`).join("\n        ")}
      </nav>`
    : "";
  const title = p.slug ? `${p.title}, Omen engine docs` : "Omen engine docs";
  const desc = p.slug ? `${p.title}. Documentation for the Omen engine, which builds language models that run inside a Solana program.` : "Documentation for the Omen engine, an open source engine for building language models that run inside a Solana program.";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${escape(title)}</title>
    <meta name="description" content="${escape(desc)}" />
    <meta name="theme-color" content="#0a0a0a" />
    <link rel="canonical" href="${HOME}${pageUrl(p.slug)}" />
    <meta property="og:type" content="article" />
    <meta property="og:title" content="${escape(title)}" />
    <meta property="og:description" content="${escape(desc)}" />
    <meta property="og:image" content="${HOME}/og.png" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300;400;500&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="/docs/docs.css" />
  </head>
  <body>
    <header class="top">
      <div class="brand">
        <a href="https://agenticslabs.xyz" target="_blank" rel="noreferrer" class="brand-logo" aria-label="Agentics Labs"><img src="/assets/al_logo.png" alt="" /></a>
        <span class="brand-rule" aria-hidden="true"></span>
        <a href="/docs/" class="brand-name">Omen engine</a>
        <span class="brand-tag">Docs</span>
      </div>
      <nav class="top-nav" aria-label="Site">
        <a href="/">Try Omen-1</a>
        <a href="${REPO}" target="_blank" rel="noreferrer">GitHub</a>
      </nav>
    </header>
    <div class="shell">
      <aside class="side">
        <nav class="menu" aria-label="Guides">
          ${menu(p)}
        </nav>
      </aside>
      <main class="main">
        <details class="menu-m">
          <summary>${escape(p.label)}</summary>
          <nav class="menu" aria-label="Guides">
          ${menu(p)}
          </nav>
        </details>
        <article class="doc">
${p.html}
        </article>
        <nav class="pager" aria-label="More guides">
          ${prev ? `<a class="prev" href="${pageUrl(prev.slug)}"><span>Previous</span>${escape(prev.label)}</a>` : "<span></span>"}
          ${next ? `<a class="next" href="${pageUrl(next.slug)}"><span>Next</span>${escape(next.label)}</a>` : "<span></span>"}
        </nav>
        <p class="edit"><a href="${REPO}/blob/main/${p.file}" target="_blank" rel="noreferrer">View this page on GitHub</a></p>
      </main>
      ${onThisPage}
    </div>
    <footer class="foot">
      <p>Omen has no token. Any token using its name is unrelated.</p>
      <a href="https://agenticslabs.xyz" target="_blank" rel="noreferrer">Created by Agentics Labs</a>
    </footer>
  </body>
</html>
`;
}

fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(SITE, "docs.css"), path.join(OUT, "docs.css"));
built.forEach((p, i) => {
  const dir = path.join(OUT, p.slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), page(p, i));
});
console.log(`docs: ${built.length} pages in dist/docs`);

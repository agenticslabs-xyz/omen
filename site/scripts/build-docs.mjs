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

// The guides in reading order, in the groups the menu shows.
const PAGES = [
  { file: "README.md", slug: "", label: "Overview", group: "Start" },
  { file: "docs/getting-started.md", slug: "getting-started", group: "Start" },
  { file: "docs/writing-a-personality.md", slug: "writing-a-personality", group: "Build a model" },
  { file: "docs/training.md", slug: "training", group: "Build a model" },
  { file: "docs/deploying.md", slug: "deploying", group: "Build a model" },
  { file: "docs/front-end.md", slug: "front-end", group: "Build a model" },
  { file: "docs/art-and-nfts.md", slug: "art-and-nfts", group: "Reference" },
  { file: "docs/how-it-works.md", slug: "how-it-works", group: "Reference" },
  { file: "docs/omen-1.md", slug: "omen-1", group: "Reference" },
];
// Labels for code blocks, by the language the Markdown names.
const LANGS = { sh: "Shell", js: "JavaScript", json: "JSON", text: "Text", rust: "Rust", toml: "TOML" };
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

// Marks each table column by the length of its longest value. Short columns, such as names, sizes and times, keep
// their values on one line, and long ones get room to read, so a narrow screen scrolls the table instead of squeezing it.
function fitColumns(table) {
  const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<(t[hd])([^>]*)>([\s\S]*?)<\/t[hd]>/g)]);
  const longest = [];
  for (const cells of rows) cells.forEach((c, i) => (longest[i] = Math.max(longest[i] || 0, unescape(c[3].replace(/<[^>]+>/g, "")).length)));
  const fit = longest.map((n) => (n <= 24 ? "nw" : n > 60 ? "wide" : "mid"));
  // On a narrow page docs.js turns a table that does not fit into stacked rows, and always does so for one whose cells
  // hold code too long for a phone, such as an address, a hash or a JSON reply. In a table of three or more columns
  // stacked cells show their header name with the value. In a table of two the value sits under its name and needs none,
  // and in the address and reply tables the value speaks for itself. A hash keeps its label.
  const labels = rows[0].map((c) => unescape(c[3].replace(/<[^>]+>/g, "")).trim());
  const codes = [...table.matchAll(/<td[^>]*>\s*<code[^>]*>([^<]*)<\/code>\s*<\/td>/g)].map((m) => unescape(m[1]).length);
  const stack = codes.some((n) => n > 24);
  // A table of SHA-256 hashes stacks at every width, so each hash gets a line of its own.
  const always = codes.some((n) => n > 60);
  const body = table.replace(/<tr>([\s\S]*?)<\/tr>/g, (_, inner) => {
    let i = 0;
    const out = inner.replace(/<(t[hd])([^>]*)>/g, (m, tag, attrs) => {
      const col = i++;
      const label = tag === "td" && col > 0 && labels[col] && (always || (!stack && labels.length > 2)) ? ` data-label="${escape(labels[col])}"` : "";
      return fit[col] ? `<${tag}${attrs} class="${fit[col]}"${label}>` : m;
    });
    return `<tr>${out}</tr>`;
  });
  return `<div class="table"${always ? ' data-stack="always"' : stack ? " data-stack" : ""}>${body}</div>`;
}

function render(page) {
  let src = fs.readFileSync(path.join(ROOT, page.file), "utf8").replace(/\r\n/g, "\n");
  // The README's banner is for GitHub. The site has the real thing on its front page.
  src = src.replace(/^<p align="center"><img[^\n]*<\/p>\n+/, "");
  // Lines meant only for GitHub, such as the link to these pages.
  src = src.replace(/<!-- github-only -->[\s\S]*?<!-- \/github-only -->\n*/g, "");
  // On the site the overview is the engine's page, so its title says so.
  if (page.file === "README.md") src = src.replace(/^# Omen\n/m, "# Omen engine\n");
  // The README sends people to this site to talk to Omen-1. Here they are already on it, so the line points home.
  if (page.file === "README.md") {
    const github = "Omen-1 is the first CLM built on the engine, and you can talk to him at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz) on devnet. Ask him something, ask him to draw or sing, and check his answer in your browser.";
    if (!src.includes(github)) throw new Error("README.md: the Omen-1 line changed, so update its web version in build-docs.mjs");
    src = src.replace(github, "Omen-1 is the first CLM built on the engine. [Talk to him](https://omen.agenticslabs.xyz/) on devnet, ask him to draw or sing, and check his answer in your browser.");
  }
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
        if (depth === 2 || depth === 3) headings.push({ id, text, depth });
        if (depth === 1) return `<h1 id="${id}">${html}</h1>\n`;
        return `<h${depth} id="${id}">${html}<a class="anchor" href="#${id}" aria-label="Link to this section"></a></h${depth}>\n`;
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        const out = /^https?:/.test(href) && !href.startsWith(HOME);
        return `<a href="${escape(href)}"${out ? ' target="_blank" rel="noreferrer"' : ""}>${text}</a>`;
      },
      // Code sits in a panel with its language and, unless it shows output, a copy button.
      code({ text, lang }) {
        const label = LANGS[lang] || "Code";
        return `<div class="code"><div class="code-bar"><span>${label}</span>${lang === "text" ? "" : '<button type="button" class="copy" hidden>Copy</button>'}</div><pre><code>${escape(text)}</code></pre></div>\n`;
      },
    },
  });
  let html = marked.parse(src);
  // Wide tables scroll inside their own box on a phone instead of widening the page.
  // Short inline code stays on one line. Long paths and commands may wrap in text, and hashes and addresses are set
  // a little smaller. Inside tables, code never wraps.
  html = html.replace(/(?<!<pre>)<code>([^<]*)<\/code>/g, (m, c) => {
    const t = unescape(c);
    if (/^[0-9A-Za-z]{32,}$/.test(t)) return '<code class="hash">' + c + "</code>";
    return t.length > 30 ? '<code class="long">' + c + "</code>" : m;
  });
  html = html.replace(/<table>[\s\S]*?<\/table>/g, fitColumns);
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

const GROUPS = [...new Set(built.map((p) => p.group))];
const menu = (current) =>
  GROUPS.map((g) => `<div class="menu-group">
            <p class="label">${escape(g)}</p>
            <ul>
              ${built.filter((p) => p.group === g).map((p) => `<li><a href="${pageUrl(p.slug)}"${p === current ? ' class="on" aria-current="page"' : ""}>${escape(p.label)}</a></li>`).join("\n              ")}
            </ul>
          </div>`).join("\n          ");

const side = (p) => `<label class="search">
            <span class="sr">Search the docs</span>
            <input type="search" placeholder="Search the docs" autocomplete="off" spellcheck="false" data-search />
            <kbd aria-hidden="true">/</kbd>
          </label>
          <div class="results" data-results hidden></div>
          <nav class="menu" aria-label="Guides" data-menu>
          ${menu(p)}
          </nav>`;

const logo = `<img src="/assets/al_logo.png" alt="" />`;

function page(p, i) {
  const prev = built[i - 1], next = built[i + 1];
  const onThisPage = p.headings.length > 1
    ? `<nav class="toc" aria-label="On this page">
          <p class="label">On this page</p>
          <ul>
            ${p.headings.map((h) => `<li><a href="#${h.id}"${h.depth === 3 ? ' class="sub"' : ""}>${escape(h.text)}</a></li>`).join("\n            ")}
          </ul>
        </nav>`
    : "";
  // Tab titles read "Page | Omen Docs", as on Agentics Labs' other sites. Omen-1's page says what it is, so the tab is
  // not just two names.
  const page = p.slug === "omen-1" ? "Omen-1 model" : p.title;
  const title = p.slug ? `${page} | Omen Docs` : "Omen Docs | Language models on Solana";
  const desc = p.slug ? `${p.title}. Documentation for the Omen engine, which builds language models that run inside a Solana program.` : "Documentation for the Omen engine, an open source engine for building language models that run inside a Solana program.";
  const html = p.html.replace(/^<h1/, `<p class="kicker">${escape(p.group)}</p>\n<h1`);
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
    <meta property="og:site_name" content="Omen" />
    <meta property="og:title" content="${escape(title)}" />
    <meta property="og:description" content="${escape(desc)}" />
    <meta property="og:image" content="${HOME}/og.png" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300;400;500&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="/docs/docs.css" />
    <script src="/docs/docs.js" defer></script>
  </head>
  <body>
    <div class="sky" aria-hidden="true"></div>
    <header class="top">
      <div class="top-in">
        <div class="brand">
          <a href="https://agenticslabs.xyz" target="_blank" rel="noreferrer" class="brand-logo" aria-label="Agentics Labs">${logo}</a>
          <span class="brand-rule" aria-hidden="true"></span>
          <a href="/docs/" class="brand-name">Omen engine</a>
        </div>
        <nav class="top-nav" aria-label="Site">
          <a href="/">Omen-1</a>
          <a href="/docs/" aria-current="page">Docs</a>
          <a href="${REPO}" target="_blank" rel="noreferrer">GitHub</a>
        </nav>
        <a href="/" class="cta">Talk to Omen-1</a>
      </div>
    </header>
    <div class="shell">
      <aside class="side">
        <div class="side-in">
          ${side(p)}
        </div>
      </aside>
      <main class="main">
        <details class="menu-m">
          <summary><span>${escape(p.group)} <span class="slash">/</span> ${escape(p.label)}</span><span class="plus" aria-hidden="true"></span></summary>
          <div class="menu-m-panel">
          ${side(p)}
          </div>
        </details>
        <article class="doc">
${html}
        </article>
        <nav class="pager" aria-label="More guides">
          ${prev ? `<a class="prev" href="${pageUrl(prev.slug)}"><span class="label">Previous</span><span class="pager-title">${escape(prev.label)}</span></a>` : "<span></span>"}
          ${next ? `<a class="next" href="${pageUrl(next.slug)}"><span class="label">Next</span><span class="pager-title">${escape(next.label)}</span></a>` : "<span></span>"}
        </nav>
        <p class="edit"><a href="${REPO}/blob/main/${p.file}" target="_blank" rel="noreferrer">Edit this page on GitHub</a></p>
      </main>
      <aside class="aside">
        ${onThisPage}
      </aside>
    </div>
    <button type="button" class="to-top" aria-label="Back to top">
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle class="to-top-track" cx="24" cy="24" r="23.25" pathLength="100" />
        <circle class="to-top-ring" cx="24" cy="24" r="23.25" pathLength="100" />
        <path class="to-top-arrow" d="M24 31V17M18 23l6-6 6 6" />
      </svg>
    </button>
    <footer class="foot">
      <div class="foot-in">
        <a href="${REPO}" target="_blank" rel="noreferrer" class="foot-link">GitHub</a>
        <a href="https://agenticslabs.xyz" target="_blank" rel="noreferrer" class="foot-brand">${logo}Created by Agentics Labs</a>
      </div>
    </footer>
  </body>
</html>
`;
}

// What the search box looks through: every guide's title and group, its opening text, and each section's heading
// and text.
const plain = (html) => unescape(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const index = built.map((p) => {
  const at = p.headings.map((h) => p.html.indexOf(`id="${h.id}"`));
  const start = (i) => p.html.lastIndexOf("<h", at[i]);
  return {
    title: p.label, group: p.group, url: pageUrl(p.slug),
    body: plain(p.html.slice(0, at.length ? start(0) : undefined)),
    sections: p.headings.map((h, i) => ({ text: h.text, id: h.id, body: plain(p.html.slice(at[i], i + 1 < at.length ? start(i + 1) : undefined)).replace(/^id="[^"]*">/, "") })),
  };
});

fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(SITE, "docs.css"), path.join(OUT, "docs.css"));
fs.copyFileSync(path.join(SITE, "docs.js"), path.join(OUT, "docs.js"));
fs.writeFileSync(path.join(OUT, "search.json"), JSON.stringify(index));
built.forEach((p, i) => {
  const dir = path.join(OUT, p.slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), page(p, i));
});
console.log(`docs: ${built.length} pages in dist/docs`);

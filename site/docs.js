// The docs pages' small behaviours: copy buttons on code, search over every guide, "/" to search, tables that fit a
// phone, a back to top button, and the section you are reading marked in "On this page". The pages read fine without it.
(() => {
  // Copy buttons show only where the clipboard can be written.
  if (navigator.clipboard) {
    for (const btn of document.querySelectorAll(".code .copy")) {
      btn.hidden = false;
      btn.addEventListener("click", async () => {
        const text = btn.closest(".code").querySelector("pre").innerText.replace(/\n$/, "");
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = "Copied";
          btn.classList.add("done");
        } catch {
          btn.textContent = "Press Ctrl+C";
        }
        setTimeout(() => {
          btn.textContent = "Copy";
          btn.classList.remove("done");
        }, 1600);
      });
    }
  }

  // Search loads the index the first time it is used, then matches every word typed against titles and headings.
  let index = null;
  const load = () => (index ||= fetch("/docs/search.json").then((r) => r.json()).catch(() => []));
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // A match in a title or heading ranks above a match in the text under it.
  function find(pages, q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (s) => words.every((w) => s.toLowerCase().includes(w));
    const out = [];
    for (const p of pages) {
      const head = hit(`${p.title} ${p.group}`);
      if (head || hit(`${p.title} ${p.body}`)) out.push({ title: p.title, where: p.group, url: p.url, rank: head ? 2 : 1 });
      for (const s of p.sections) {
        const sh = hit(`${s.text} ${p.title}`);
        if (sh || hit(`${s.text} ${s.body}`)) out.push({ title: s.text, where: p.title, url: `${p.url}#${s.id}`, rank: sh ? 2 : 1 });
      }
    }
    return out.sort((a, b) => b.rank - a.rank).slice(0, 12);
  }

  for (const input of document.querySelectorAll("[data-search]")) {
    const box = input.closest(".side-in, .menu-m-panel");
    const results = box.querySelector("[data-results]");
    const menu = box.querySelector("[data-menu]");
    input.addEventListener("focus", load);
    input.addEventListener("input", async () => {
      const q = input.value.trim();
      if (!q) {
        results.hidden = true;
        menu.hidden = false;
        return;
      }
      const found = find(await load(), q);
      results.innerHTML = found.length
        ? found.map((r) => `<a href="${esc(r.url)}"><span class="r-title">${esc(r.title)}</span><span class="r-where">${esc(r.where)}</span></a>`).join("")
        : `<p class="r-none">Nothing matches "${esc(q)}".</p>`;
      results.hidden = false;
      menu.hidden = true;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const first = results.querySelector("a");
        if (first) window.location.href = first.href;
      } else if (e.key === "Escape") {
        input.value = "";
        input.dispatchEvent(new Event("input"));
        input.blur();
      }
    });
  }

  // "/" focuses search, as on most docs sites. On a phone the menu opens first.
  window.addEventListener("keydown", (e) => {
    if (e.key !== "/" || /input|textarea/i.test(document.activeElement?.tagName || "")) return;
    e.preventDefault();
    const desktop = document.querySelector(".side [data-search]");
    if (desktop && desktop.offsetParent) return desktop.focus();
    const m = document.querySelector(".menu-m");
    if (m) {
      m.open = true;
      m.querySelector("[data-search]")?.focus();
    }
  });

  // A link picked in the phone menu closes it.
  const m = document.querySelector(".menu-m");
  m?.addEventListener("click", (e) => {
    if (e.target.closest("a")) m.open = false;
  });

  // On a phone-sized page a table that does not fit becomes stacked rows, one card per row, instead of scrolling
  // sideways. Tables of addresses and replies are stacked there whether they fit or not, tables of hashes always are,
  // and a table of replies is whenever the page is too narrow to keep each reply on one line.
  const doc = document.querySelector(".doc");
  const tables = [...document.querySelectorAll(".doc .table")];
  const phone = matchMedia("(max-width: 600px)");
  const fitTables = () => {
    const narrow = phone.matches;
    // Below this width the stylesheet lets long code in a table wrap, so a table of replies reads better stacked.
    const tight = doc.clientWidth <= 660;
    for (const t of tables) {
      t.classList.remove("stack");
      const always = t.dataset.stack === "always" || (tight && t.querySelector("td code.long"));
      if (always || (narrow && (t.hasAttribute("data-stack") || t.scrollWidth > t.clientWidth + 1))) t.classList.add("stack");
    }
  };
  if (doc && tables.length) {
    fitTables();
    // Only a change of width can change what fits. A phone resizes the page whenever its address bar slides away,
    // and re-measuring then would make a long page jump.
    let width = innerWidth;
    let frame = 0;
    addEventListener("resize", () => {
      if (innerWidth === width) return;
      width = innerWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitTables);
    });
    document.fonts?.ready.then(fitTables);
  }

  // Back to top. It shows once the page is a screen down, its ring follows how far down you are, and near the end it
  // rises above the footer so the footer links stay clear.
  const up = document.querySelector(".to-top");
  if (up) {
    const ring = up.querySelector(".to-top-ring");
    const foot = document.querySelector(".foot");
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - innerHeight;
      up.classList.toggle("on", scrollY > innerHeight * 0.8);
      ring.style.strokeDashoffset = String(100 - 100 * (max > 0 ? Math.min(1, scrollY / max) : 0));
      up.style.setProperty("--lift", `${foot ? Math.max(0, innerHeight - foot.getBoundingClientRect().top) : 0}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    addEventListener("scroll", schedule, { passive: true });
    addEventListener("resize", schedule);
    up.addEventListener("click", () => scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  }

  // "On this page" follows the section nearest the top of the screen.
  const links = new Map([...document.querySelectorAll(".toc a")].map((a) => [a.getAttribute("href").slice(1), a]));
  const heads = [...document.querySelectorAll(".doc h2[id], .doc h3[id]")].filter((h) => links.has(h.id));
  if (heads.length && "IntersectionObserver" in window) {
    let current = null;
    const mark = (id) => {
      if (id === current) return;
      links.get(current)?.classList.remove("on");
      links.get(id)?.classList.add("on");
      current = id;
    };
    const io = new IntersectionObserver(
      () => {
        const line = 120;
        let best = heads[0];
        for (const h of heads) if (h.getBoundingClientRect().top <= line) best = h;
        mark(best.id);
      },
      { rootMargin: "-80px 0px -60% 0px", threshold: [0, 1] },
    );
    heads.forEach((h) => io.observe(h));
    addEventListener("scroll", () => {
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) mark(heads[heads.length - 1].id);
    }, { passive: true });
  }
})();

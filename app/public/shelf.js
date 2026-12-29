/** OPAC-14: the bookshelf on a record page. Fetched only when a reader gets near it, so the page itself has no extra links or queries. */
(() => {
  const slot = document.querySelector("[data-shelf]");
  if (!slot) return;
  const url = slot.getAttribute("data-shelf");
  const get = async (query = "") => {
    const response = await fetch(url + query, { headers: { "x-shelf": "1" } });
    if (!response.ok || response.status === 204) return null;
    const template = document.createElement("template");
    template.innerHTML = await response.text();
    return template.content;
  };

  const start = async () => {
    const content = await get().catch(() => null);
    const list = content?.querySelector(".shelf-books");
    if (!list) return;
    slot.append(content);
    const announce = () => list.dispatchEvent(new CustomEvent("covers:added", { bubbles: true }));
    const buttons = slot.querySelectorAll("[data-shelf-move]");
    const room = (way) => (way === "before" ? list.scrollLeft : list.scrollWidth - list.clientWidth - list.scrollLeft);
    const refresh = () => {
      buttons.forEach((button) => {
        const way = button.dataset.shelfMove;
        button.setAttribute("aria-disabled", String(room(way) < 2 && !list.dataset[way]));
      });
    };
    let lastScroll = 0;
    const still = async () => {
      while (Date.now() - lastScroll < 150) await new Promise((done) => setTimeout(done, 50));
    };
    const loading = {};
    const load = (way) => {
      if (loading[way]) return loading[way];
      const from = list.dataset[way];
      if (!from) return Promise.resolve();
      loading[way] = (async () => {
        const more = (await get(`?${way}=${from}`))?.querySelector(".shelf-books");
        if (!more) return;
        const shown = new Set([...list.children].map((item) => item.dataset.record));
        const books = [...more.children].filter((item) => !shown.has(item.dataset.record));
        if (way === "before") {
          // Adding on the left moves everything along, which would cut a scroll short.
          await still();
          const width = list.scrollWidth;
          const at = list.scrollLeft;
          list.prepend(...books);
          list.scrollLeft = at + list.scrollWidth - width;
        } else list.append(...books);
        if (more.dataset[way]) list.dataset[way] = more.dataset[way];
        else delete list.dataset[way];
        announce();
        refresh();
      })().catch(() => {}).finally(() => { loading[way] = null; });
      return loading[way];
    };

    let timer;
    list.addEventListener("scroll", () => {
      lastScroll = Date.now();
      clearTimeout(timer);
      timer = setTimeout(() => {
        refresh();
        for (const way of ["before", "after"]) if (room(way) < list.clientWidth / 2) load(way);
      }, 160);
    }, { passive: true });
    buttons.forEach((button) => button.addEventListener("click", async () => {
      const way = button.dataset.shelfMove;
      const step = Math.max(list.clientWidth * 0.8, 120);
      if (room(way) < step) await load(way);
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      list.scrollBy({ left: way === "before" ? -step : step, behavior: calm ? "auto" : "smooth" });
    }));

    const here = list.querySelector(".current");
    if (here) list.scrollLeft = here.offsetLeft - (list.clientWidth - here.offsetWidth) / 2;
    announce();
    refresh();
  };

  if (!("IntersectionObserver" in window)) {
    start();
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    start();
  }, { rootMargin: "300px" });
  observer.observe(slot);
})();

/** UX-112: fade covers in when ready; drop broken ones. Avoids inline onload (Hono quote escape + cache race). */
(() => {
  const reveal = (img) => {
    if (!(img instanceof HTMLImageElement) || !img.hasAttribute("data-cover")) return;
    if (img.naturalWidth > 0) img.style.opacity = "1";
    else img.remove();
  };
  const scan = (root = document) => {
    root.querySelectorAll?.("img[data-cover]").forEach((img) => {
      if (img.complete) reveal(img);
      else img.addEventListener("load", () => reveal(img), { once: true });
      img.addEventListener("error", () => img.remove(), { once: true });
    });
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => scan(), { once: true });
  } else {
    scan();
  }
  for (const added of ["htmx:afterSwap", "covers:added"]) {
    document.body?.addEventListener(added, (event) => {
      const target = event.target;
      if (target instanceof Element) scan(target);
    });
  }
})();

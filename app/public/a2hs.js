(() => {
  const block = document.querySelector("[data-a2hs]");
  if (!block) return;
  const standalone = window.matchMedia("(display-mode: standalone)").matches
    || ("standalone" in navigator && navigator.standalone === true);
  if (standalone) block.remove();
})();

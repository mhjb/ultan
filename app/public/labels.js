// LBL-12: the Print button on the Labels page. Without JavaScript, the browser's own Print does the same.
document.querySelectorAll("[data-print-labels]").forEach((button) => {
  button.addEventListener("click", () => window.print());
});

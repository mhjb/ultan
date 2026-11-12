(() => {
  const shell = document.getElementById("staff-shell");
  const toggle = document.querySelector("[data-menu-toggle]");
  if (!shell || !toggle) return;
  toggle.addEventListener("click", () => {
    const open = shell.classList.toggle("menu-open");
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  });
})();

(() => {
  const shell = document.getElementById("staff-shell");
  const toggle = document.querySelector("[data-menu-toggle]");
  if (shell && toggle) {
    toggle.addEventListener("click", () => {
      const open = shell.classList.toggle("menu-open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  document.body.addEventListener("htmx:responseError", showDeskTransportError);
  document.body.addEventListener("htmx:sendError", showDeskTransportError);

  document.body.addEventListener("htmx:afterSwap", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const desk = target.id === "desk" ? target : target.closest("#desk");
    if (!desk) return;
    const barcode = desk.querySelector('input[name="barcode"]');
    if (barcode instanceof HTMLInputElement) {
      barcode.focus();
      barcode.select();
    }
  });

  document.body.addEventListener("keydown", (event) => {
    const list = document.getElementById("patron-results");
    if (!list) return;
    const options = [...list.querySelectorAll('[role="option"]')];
    if (options.length === 0) return;
    const current = list.querySelector('[aria-selected="true"]');
    let index = current ? options.indexOf(current) : -1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      index = Math.min(options.length - 1, index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      index = Math.max(0, index - 1);
    } else if (event.key === "Enter" && current instanceof HTMLElement) {
      const button = current.querySelector("button");
      if (button) {
        event.preventDefault();
        button.click();
      }
      return;
    } else {
      return;
    }
    options.forEach((option, i) => option.setAttribute("aria-selected", i === index ? "true" : "false"));
    options[index]?.scrollIntoView({ block: "nearest" });
  });

  const refine = document.querySelector("[data-refine-toggle]");
  const facets = document.getElementById("facets");
  if (refine && facets) {
    refine.addEventListener("click", () => {
      const open = facets.classList.toggle("open");
      refine.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  function showDeskTransportError() {
    const desk = document.getElementById("desk") || document.getElementById("checkin-desk");
    if (!desk) return;
    let line = desk.querySelector("[data-desk-transport-error]");
    if (!line) {
      line = document.createElement("p");
      line.className = "error";
      line.setAttribute("role", "alert");
      line.setAttribute("data-desk-transport-error", "1");
      desk.prepend(line);
    }
    line.textContent = "Couldn't reach the server. Nothing was saved. Try again.";
  }
})();

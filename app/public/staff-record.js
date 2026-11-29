(() => {
  const editor = document.querySelector("[data-marc-editor]");
  const unsaved = document.querySelector("[data-unsaved]");
  if (editor instanceof HTMLTextAreaElement && unsaved instanceof HTMLElement) {
    const initial = editor.value;
    const sync = () => {
      const dirty = editor.value !== initial;
      unsaved.hidden = !dirty;
    };
    editor.addEventListener("input", sync);
    window.addEventListener("beforeunload", (event) => {
      if (editor.value !== initial) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
  }

  document.querySelectorAll("[data-cover-auto]").forEach((input) => {
    input.addEventListener("change", () => {
      if (!(input instanceof HTMLInputElement) || !input.files?.length) return;
      input.form?.requestSubmit();
    });
  });

  // CAT-11: a suggested call number fills the box only if it is still empty; "Use it" fills it on request.
  const callNumberInput = () => document.querySelector("[data-call-number]");
  document.body.addEventListener("htmx:afterSwap", () => {
    const hint = document.querySelector("[data-suggested-call-number]");
    const input = callNumberInput();
    if (!(hint instanceof HTMLElement) || !(input instanceof HTMLInputElement)) return;
    if (input.value.trim() === "" && !hint.hasAttribute("data-applied")) {
      input.value = hint.getAttribute("data-suggested-call-number") || "";
      hint.setAttribute("data-applied", "1");
    }
  });
  document.body.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-use-call-number]") : null;
    const input = callNumberInput();
    if (!button || !(input instanceof HTMLInputElement)) return;
    input.value = button.getAttribute("data-use-call-number") || "";
    input.focus();
  });
})();

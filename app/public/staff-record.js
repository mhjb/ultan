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
})();

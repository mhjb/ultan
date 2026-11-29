// Submit a form when one of its [data-autosubmit] controls changes.
// The Content-Security-Policy blocks inline onchange handlers, so this replaces them (UX: sort menu, borrower switches).
document.addEventListener("change", (event) => {
  const control = event.target;
  if (!(control instanceof HTMLElement) || !control.hasAttribute("data-autosubmit")) return;
  const form = control.closest("form");
  if (form) form.requestSubmit();
});

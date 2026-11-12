document.querySelectorAll("[data-copy-cite]").forEach((button) => {
  button.addEventListener("click", async () => {
    const text = button.parentElement?.querySelector("[data-cite]")?.textContent?.trim() ?? "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
      setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    } catch {
      button.textContent = "Copy failed";
    }
  });
});

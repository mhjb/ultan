(() => {
  // IMG-2: resize photos in the browser to ~1600 px on the long edge, JPEG ~0.8 (handles iOS HEIC & empty MIME).
  async function resizeImageFile(file) {
    if (!file) return file;
    if (file.type && !file.type.startsWith("image/") && file.type !== "application/octet-stream") {
      return file;
    }
    const maxEdge = 1600;
    const quality = 0.8;

    let source = null;
    let width = 0;
    let height = 0;
    if ("createImageBitmap" in window) {
      try {
        const bitmap = await createImageBitmap(file);
        source = bitmap;
        width = bitmap.width;
        height = bitmap.height;
      } catch {
        source = null;
      }
    }
    if (!source) {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = url;
        });
        source = img;
        width = img.naturalWidth;
        height = img.naturalHeight;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if (!width || !height) return file;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    if (scale === 1 && file.type === "image/jpeg" && file.size <= 700_000) {
      if (typeof source.close === "function") source.close();
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (typeof source.close === "function") source.close();
      return file;
    }
    ctx.drawImage(source, 0, 0, targetW, targetH);
    if (typeof source.close === "function") source.close();

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) return file;
    const base = (file.name || "photo").replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
  }

  let activeStream = null;

  function initAddRecord() {
    const searchForm = document.querySelector("[data-copy-search-form]");
    const resultsBox = document.getElementById("copy-results");
    const qInput = document.getElementById("copy-q");
    const photoFold = document.getElementById("photo-book-fold");
    const blankFold = document.getElementById("blank-record-fold");

    // COPY-6: "Start from a blank record" opens the disclosure cleanly.
    document.querySelectorAll("[data-open-blank]").forEach((link) => {
      link.addEventListener("click", () => {
        if (blankFold instanceof HTMLDetailsElement) {
          blankFold.open = true;
        }
      });
    });

    // COPY-5 / COPY-6: barcode scanner Enter key triggers search straight away.
    if (qInput instanceof HTMLInputElement && searchForm instanceof HTMLFormElement) {
      qInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          const cleaned = qInput.value.replace(/[^0-9Xx]/g, "");
          if (cleaned.length === 10 || cleaned.length === 13) {
            event.preventDefault();
            searchForm.requestSubmit();
          }
        }
      });
    }

    // COPY-7: progressive SSE search so slow servers do not block the page.
    if (searchForm instanceof HTMLFormElement && resultsBox && "EventSource" in window) {
      searchForm.addEventListener("submit", (event) => {
        const data = new FormData(searchForm);
        const q = String(data.get("q") || "").trim();
        const author = String(data.get("author") || "").trim();
        const year = String(data.get("year") || "").trim();
        if (!q && !author && !year) return;

        event.preventDefault();
        if (activeStream) {
          activeStream.close();
          activeStream = null;
        }

        const params = new URLSearchParams();
        if (q) params.set("q", q);
        if (author) params.set("author", author);
        if (year) params.set("year", year);

        const pageUrl = new URL(location.href);
        pageUrl.search = params.toString();
        history.replaceState(null, "", pageUrl.toString());

        resultsBox.innerHTML = '<p class="muted">Searching catalogues…</p>';

        const stream = new EventSource(`/staff/records/search/stream?${params.toString()}`);
        activeStream = stream;

        stream.addEventListener("update", (msg) => {
          try {
            const payload = JSON.parse(msg.data);
            if (typeof payload.html === "string") {
              resultsBox.innerHTML = payload.html;
            }
          } catch {
            // Ignore malformed event payload.
          }
        });

        stream.addEventListener("done", (msg) => {
          stream.close();
          activeStream = null;
          try {
            const payload = JSON.parse(msg.data);
            if (payload.totalCandidates === 0 && photoFold instanceof HTMLDetailsElement) {
              photoFold.open = true;
            }
          } catch {
            // Ignore malformed event payload.
          }
        });

        stream.addEventListener("error", () => {
          stream.close();
          activeStream = null;
        });
      });
    }

    // iOS Safari workaround: resize to JPEG and post via FormData fetch instead of mutating input.files.
    const photoForm = document.querySelector("[data-photo-extract-form]");
    const photoStatus = document.getElementById("photo-extract-status");
    if (photoForm instanceof HTMLFormElement) {
      photoForm.addEventListener("submit", async (event) => {
        const inputs = [...photoForm.querySelectorAll('input[type="file"]')].filter(
          (el) => el instanceof HTMLInputElement && el.files && el.files.length > 0,
        );
        if (inputs.length === 0) return;

        event.preventDefault();
        const submitBtn = photoForm.querySelector('button[type="submit"]');
        if (submitBtn instanceof HTMLButtonElement) submitBtn.disabled = true;
        if (photoStatus) photoStatus.textContent = "Resizing and extracting fields…";

        try {
          const fd = new FormData();
          const csrfInput = photoForm.querySelector('input[name="csrf"]');
          if (csrfInput instanceof HTMLInputElement) {
            fd.set("csrf", csrfInput.value);
          }
          for (const input of inputs) {
            const resized = await resizeImageFile(input.files[0]);
            fd.set(input.name, resized, resized.name || "photo.jpg");
          }
          const res = await fetch(photoForm.action, {
            method: "POST",
            body: fd,
            credentials: "same-origin",
          });
          const html = await res.text();
          const parsed = new DOMParser().parseFromString(html, "text/html");
          const nextMain = parsed.getElementById("main");
          const currentMain = document.getElementById("main");
          if (nextMain && currentMain && currentMain.parentNode) {
            currentMain.replaceWith(nextMain);
            nextMain.scrollIntoView({ behavior: "smooth", block: "start" });
            initAddRecord();
            return;
          }
          photoForm.submit();
        } catch {
          photoForm.submit();
        } finally {
          if (submitBtn instanceof HTMLButtonElement) submitBtn.disabled = false;
        }
      });
    }

    // IMG-5: clear AI highlight when staff confirm or edit a field.
    function clearAiHighlight(container) {
      if (!(container instanceof HTMLElement)) return;
      container.classList.remove("ai-filled", "ai-low");
      container.removeAttribute("data-ai-field");
      const btn = container.querySelector(".ai-confirm-btn");
      if (btn instanceof HTMLElement) btn.hidden = true;
    }

    document.querySelectorAll("[data-ai-field]").forEach((wrapper) => {
      wrapper.querySelectorAll("input, textarea, select").forEach((control) => {
        control.addEventListener("input", () => clearAiHighlight(wrapper));
        control.addEventListener("change", () => clearAiHighlight(wrapper));
      });
      const confirmBtn = wrapper.querySelector("[data-ai-confirm]");
      confirmBtn?.addEventListener("click", () => clearAiHighlight(wrapper));
    });

    document.querySelector("[data-confirm-all]")?.addEventListener("click", () => {
      document.querySelectorAll("[data-ai-field]").forEach((wrapper) => clearAiHighlight(wrapper));
    });
  }

  initAddRecord();
})();

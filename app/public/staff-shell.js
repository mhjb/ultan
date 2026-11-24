(() => {
  const shell = document.getElementById("staff-shell");
  const toggles = [...document.querySelectorAll("[data-menu-toggle]")];
  if (shell && toggles.length) {
    const sync = (open) => {
      toggles.forEach((toggle) => toggle.setAttribute("aria-expanded", open ? "true" : "false"));
    };
    toggles.forEach((toggle) => {
      toggle.addEventListener("click", () => {
        const open = shell.classList.toggle("menu-open");
        sync(open);
      });
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && shell.classList.contains("menu-open")) {
        shell.classList.remove("menu-open");
        sync(false);
      }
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
  const closeRefine = () => {
    if (!facets || !refine) return;
    facets.classList.remove("open");
    refine.setAttribute("aria-expanded", "false");
    refine.focus();
  };
  if (refine && facets) {
    refine.addEventListener("click", () => {
      const open = facets.classList.toggle("open");
      refine.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) facets.querySelector("button, a")?.focus();
    });
    document.querySelectorAll("[data-refine-close]").forEach((button) => {
      button.addEventListener("click", closeRefine);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && facets.classList.contains("open")) closeRefine();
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

  // UX-129: desk Scan sheet fills the nearest barcode field.
  const sheet = document.getElementById("desk-scan-sheet");
  let deskTarget = null;
  let deskAutoSubmit = true;
  let deskStream = null;
  let deskScanning = false;
  let deskTimer = 0;
  const deskCanvas = document.createElement("canvas");
  const deskStatus = (message) => {
    const el = document.getElementById("desk-scan-status");
    if (el) el.textContent = message;
  };
  const stopDeskCamera = () => {
    deskScanning = false;
    if (deskTimer) {
      window.clearTimeout(deskTimer);
      deskTimer = 0;
    }
    if (deskStream) {
      deskStream.getTracks().forEach((track) => track.stop());
      deskStream = null;
    }
    const video = document.getElementById("desk-camera");
    if (video instanceof HTMLVideoElement) video.srcObject = null;
    const start = document.getElementById("desk-scan-start");
    if (start) start.hidden = false;
    const torch = document.getElementById("desk-torch");
    if (torch) torch.hidden = true;
  };
  const closeDeskScan = () => {
    stopDeskCamera();
    if (sheet instanceof HTMLDialogElement && sheet.open) sheet.close();
  };
  document.body.addEventListener("click", (event) => {
    const openBtn = event.target instanceof Element ? event.target.closest("[data-desk-scan]") : null;
    if (openBtn && sheet instanceof HTMLDialogElement) {
      const targetSel = openBtn.getAttribute("data-scan-target");
      const row = openBtn.closest(".desk-barcode-row") || openBtn.closest(".desk-workspace");
      deskTarget =
        (targetSel ? document.querySelector(targetSel) : null) ||
        row?.querySelector('input[name="barcode"]') ||
        document.querySelector('input[name="barcode"]');
      deskAutoSubmit = openBtn.getAttribute("data-scan-submit") !== "0";
      sheet.showModal();
      void startDeskCamera();
      return;
    }
    if (event.target instanceof Element && event.target.closest("[data-desk-scan-close]")) {
      closeDeskScan();
    }
  });
  sheet?.addEventListener("close", stopDeskCamera);
  document.getElementById("desk-scan-start")?.addEventListener("click", () => {
    void startDeskCamera();
  });
  async function startDeskCamera() {
    const video = document.getElementById("desk-camera");
    const startBtn = document.getElementById("desk-scan-start");
    const torch = document.getElementById("desk-torch");
    if (!(video instanceof HTMLVideoElement) || deskScanning) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      deskStatus(
        !window.isSecureContext
          ? "Camera scanning requires HTTPS. Open the site over HTTPS or type the code instead."
          : "This browser cannot open the camera."
      );
      return;
    }
    deskScanning = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.muted = true;
    video.autoplay = true;

    // Start detector import and camera capture together so iOS Safari keeps the tap gesture.
    const detectorPromise = import("/scan-detector.js").then((mod) => mod.loadBarcodeDetector());
    deskStatus("Opening camera…");
    try {
      deskStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch {
      deskStatus("Camera permission is off.");
      deskScanning = false;
      return;
    }
    video.srcObject = deskStream;
    try {
      await video.play();
    } catch {
      deskStatus("Could not start the camera preview.");
      stopDeskCamera();
      return;
    }
    if (startBtn) startBtn.hidden = true;
    const track = deskStream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (torch instanceof HTMLElement) {
      if (caps.torch) {
        torch.hidden = false;
        torch.onclick = () => track.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
      } else {
        torch.hidden = true;
      }
    }
    let Detector;
    try {
      deskStatus("Loading scanner…");
      Detector = await detectorPromise;
    } catch (err) {
      console.error("desk scan detector", err);
      const detail = err && err.message ? String(err.message) : "";
      deskStatus(
        /wasm|WebAssembly|CSP|compile|instantiate/i.test(detail)
          ? "Scanner engine failed to load. Type the code instead."
          : "Camera scanning is unavailable. Type the code instead."
      );
      stopDeskCamera();
      return;
    }
    deskStatus("Point at the barcode");
    let detector;
    try {
      detector = new Detector({ formats: ["qr_code", "code_128", "code_39", "ean_13"] });
    } catch {
      deskStatus("Camera scanning is unavailable.");
      stopDeskCamera();
      return;
    }
    let last = "";
    let lastAt = 0;
    const tick = async () => {
      if (!video.srcObject || !deskScanning) return;
      let codes = [];
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const scale = Math.min(1, 720 / video.videoWidth);
        const w = Math.max(1, Math.round(video.videoWidth * scale));
        const h = Math.max(1, Math.round(video.videoHeight * scale));
        if (deskCanvas.width !== w) deskCanvas.width = w;
        if (deskCanvas.height !== h) deskCanvas.height = h;
        const ctx = deskCanvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          try {
            codes = await detector.detect(deskCanvas);
          } catch {
            codes = [];
          }
        }
      }
      const value = codes[0] && codes[0].rawValue;
      const at = Date.now();
      if (value && (value !== last || at - lastAt > 2000)) {
        last = value;
        lastAt = at;
        if (deskTarget instanceof HTMLInputElement) {
          deskTarget.value = value;
          deskTarget.focus();
          if (deskAutoSubmit) deskTarget.form?.requestSubmit();
        }
        if (navigator.vibrate) navigator.vibrate(50);
        closeDeskScan();
        return;
      }
      deskTimer = window.setTimeout(() => {
        void tick();
      }, 150);
    };
    void tick();
  }
})();

(() => {
  "use strict";
  let accessToken = "";
  let selectedFile = null;
  let toastTimer;

  const $ = (id) => document.getElementById(id);
  const toast = (message) => {
    const el = $("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
  };
  const api = async (path, options = {}) => {
    const headers = new Headers(options.headers || {});
    if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
    const response = await fetch(path, { ...options, headers });
    const type = response.headers.get("content-type") || "";
    const payload = type.includes("application/json") ? await response.json() : await response.text();
    if (!response.ok) throw new Error(payload?.error?.message || `Request failed (${response.status})`);
    return payload;
  };
  const setBusy = (button, busy, label) => {
    button.disabled = busy;
    button.dataset.original = button.dataset.original || button.textContent;
    button.textContent = busy ? label : button.dataset.original;
  };

  async function refreshStatus() {
    try {
      const state = await api("/api/v1/research/status");
      $("apiStatus").classList.toggle("offline", false);
      $("apiStatus").innerHTML = "<i></i> API ONLINE";
      $("providerValue").textContent = "Moss";
      $("providerDetail").textContent = state.mossConfigured ? "Credentials configured" : "Server credentials missing";
      $("indexValue").textContent = state.indexName;
      $("accessValue").textContent = accessToken ? "Token supplied" : "Token required";
    } catch (error) {
      $("apiStatus").classList.add("offline");
      $("apiStatus").textContent = "API UNAVAILABLE";
      $("providerDetail").textContent = "Start the LABTRACE API server";
      $("accessValue").textContent = "Not connected";
      toast(error.message);
    }
  }

  function chooseFile(file) {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) || file.type && file.type !== "application/pdf") {
      toast("Choose a PDF file.");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast("PDF files are limited to 15 MB.");
      return;
    }
    selectedFile = file;
    $("fileName").textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB`;
    $("uploadButton").disabled = !accessToken;
  }

  function renderEvidence(items) {
    const host = $("evidenceItems");
    host.replaceChildren();
    $("evidenceCount").textContent = String(items.length);
    for (const item of items) {
      const card = document.createElement("article");
      card.className = "evidence-item";
      const title = document.createElement("strong");
      title.textContent = `[${item.label}] ${item.title}`;
      const meta = document.createElement("small");
      meta.textContent = `SOURCE ${item.sourceId} · ${item.page ? `PAGE ${item.page} · ` : ""}SCORE ${Number(item.score).toFixed(3)}`;
      card.append(title, meta);
      if (item.sourceKey) {
        const line = document.createElement("p");
        line.textContent = "Original PDF available in this server's configured local storage.";
        const download = document.createElement("button");
        download.type = "button";
        download.textContent = "Open original PDF";
        download.addEventListener("click", async () => {
          try {
            const response = await fetch(item.downloadPath, {
              headers: { Authorization: `Bearer ${accessToken}` }
            });
            if (!response.ok) throw new Error("Original source could not be retrieved.");
            const blobUrl = URL.createObjectURL(await response.blob());
            const link = document.createElement("a");
            link.href = blobUrl;
            link.target = "_blank";
            link.rel = "noopener";
            link.click();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
          } catch (error) { toast(error.message); }
        });
        card.append(line, download);
      }
      host.append(card);
    }
  }

  $("settingsButton").addEventListener("click", () => {
    $("tokenInput").value = "";
    $("tokenFeedback").textContent = accessToken ? "A token is currently held in this tab's memory." : "";
    $("settingsDialog").showModal();
  });
  $("clearToken").addEventListener("click", () => {
    accessToken = "";
    $("tokenInput").value = "";
    $("tokenFeedback").textContent = "Token cleared from this tab's memory.";
    $("uploadButton").disabled = true;
    $("accessValue").textContent = "Token required";
  });
  $("saveToken").addEventListener("click", async () => {
    const token = $("tokenInput").value.trim();
    if (token.length < 32) {
      $("tokenFeedback").textContent = "Token must contain at least 32 characters.";
      return;
    }
    accessToken = token;
    $("settingsDialog").close();
    $("uploadButton").disabled = !selectedFile;
    $("accessValue").textContent = "Token supplied";
    await refreshStatus();
    toast("Token is active in this tab only.");
  });
  $("browseButton").addEventListener("click", () => $("pdfInput").click());
  $("dropZone").addEventListener("click", (event) => {
    if (!event.target.closest("button")) $("pdfInput").click();
  });
  $("pdfInput").addEventListener("change", (event) => chooseFile(event.target.files?.[0]));
  ["dragenter", "dragover"].forEach((name) => $("dropZone").addEventListener(name, (event) => {
    event.preventDefault();
    $("dropZone").classList.add("drag");
  }));
  ["dragleave", "drop"].forEach((name) => $("dropZone").addEventListener(name, (event) => {
    event.preventDefault();
    $("dropZone").classList.remove("drag");
  }));
  $("dropZone").addEventListener("drop", (event) => chooseFile(event.dataTransfer?.files?.[0]));

  $("uploadButton").addEventListener("click", async () => {
    if (!accessToken) { toast("Add the server token in settings first."); return; }
    if (!selectedFile) { toast("Choose a PDF first."); return; }
    const button = $("uploadButton");
    setBusy(button, true, "Processing PDF…");
    $("uploadResult").classList.remove("hidden");
    $("uploadResult").textContent = "Extracting page text and indexing evidence. Large papers may take longer.";
    try {
      const body = new FormData();
      body.append("file", selectedFile);
      const mode = $("uploadMode").value;
      const result = await api(mode === "create" ? "/api/v1/research/index/pdf" : "/api/v1/research/documents/pdf", {
        method: "POST", body
      });
      $("uploadResult").textContent =
        `Indexed ${result.source.chunksIndexed} page-aware chunks from ${result.source.indexedPageCount}/${result.source.pageCount} pages. Source ID: ${result.source.id}. SHA-256: ${result.source.sha256}.`;
      toast("Research PDF indexed successfully.");
    } catch (error) {
      $("uploadResult").textContent = `Processing failed: ${error.message}`;
      toast(error.message);
    } finally {
      setBusy(button, false, "");
      button.disabled = !selectedFile || !accessToken;
    }
  });

  $("askButton").addEventListener("click", async () => {
    if (!accessToken) { toast("Add the server token in settings first."); return; }
    const question = $("questionInput").value.trim();
    if (question.length < 5) { toast("Enter a research question first."); return; }
    const button = $("askButton");
    setBusy(button, true, "Retrieving evidence…");
    $("answerPanel").classList.add("hidden");
    try {
      const result = await api("/api/v1/research/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, topK: 6 })
      });
      $("answerText").textContent = result.answer || "No answer was returned.";
      $("latencyLabel").textContent = `RETRIEVAL ${Number(result.retrievalMs || 0).toFixed(1)} MS · ${result.model || "NO MODEL"}`;
      const warning = $("citationWarning");
      const messages = [];
      if (result.citationValidation?.warning) messages.push(result.citationValidation.warning);
      if (result.citationValidation?.unknownLabels?.length) messages.push(`Unknown citation labels: ${result.citationValidation.unknownLabels.join(", ")}`);
      warning.textContent = messages.join(" ");
      warning.classList.toggle("hidden", messages.length === 0);
      renderEvidence(result.retrievedEvidence || result.citations || []);
      $("answerPanel").classList.remove("hidden");
      $("answerPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(button, false, "");
    }
  });

  function setView(view) {
    const research = view === "research";
    $("researchView").classList.toggle("hidden", !research);
    $("sourcesView").classList.toggle("hidden", research);
    $("topContext").textContent = research ? "Research desk" : "Source library";
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === view));
  }
  document.querySelectorAll(".nav-item").forEach((item) => item.addEventListener("click", () => setView(item.dataset.view)));
  $("backToResearch").addEventListener("click", () => setView("research"));
  refreshStatus();
})();

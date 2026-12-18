(() => {
  "use strict";
  let authenticated = false;
  let currentUser = null;
  let authStatus = { bootstrapRequired: true };
  let selectedFile = null;
  let lastRetrievedEvidence = [];
  let toastTimer;

  const $ = (id) => document.getElementById(id);
  const toast = (message) => {
    const el = $("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
  };
  function readCookie(name) {
    for (const part of document.cookie.split(";")) {
      const separator = part.indexOf("=");
      if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
      try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return ""; }
    }
    return "";
  }

  const api = async (path, options = {}) => {
    const headers = new Headers(options.headers || {});
    const method = (options.method || "GET").toUpperCase();
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      const csrf = readCookie("labtrace_csrf");
      if (csrf && !headers.has("X-Labtrace-CSRF")) headers.set("X-Labtrace-CSRF", csrf);
    }
    const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
    const type = response.headers.get("content-type") || "";
    const payload = type.includes("application/json") ? await response.json() : await response.text();
    if (!response.ok) throw new Error(payload?.error?.message || "Request failed (" + response.status + ")");
    return payload;
  };

  function setAuthenticated(user) {
    authenticated = Boolean(user);
    currentUser = user || null;
    $("uploadButton").disabled = !authenticated || !selectedFile;
    $("accessValue").textContent = authenticated
      ? currentUser.displayName + " · " + currentUser.role.toUpperCase()
      : authStatus.bootstrapRequired ? "Owner setup required" : "Sign-in required";
    $("saveAnswerFinding").disabled = !authenticated;
  }
  const setBusy = (button, busy, label) => {
    button.disabled = busy;
    button.dataset.original = button.dataset.original || button.textContent;
    button.textContent = busy ? label : button.dataset.original;
  };

  async function refreshStatus() {
    try {
      const results = await Promise.all([
        api("/api/v1/research/status"),
        api("/api/v1/auth/status")
      ]);
      const state = results[0];
      authStatus = results[1];
      let user = null;
      try {
        const session = await api("/api/v1/auth/me");
        if (session.authenticated) user = session.user;
      } catch { user = null; }
      setAuthenticated(user);
      $("apiStatus").classList.toggle("offline", false);
      $("apiStatus").innerHTML = "<i></i> API ONLINE";
      $("providerValue").textContent = "Moss";
      $("providerDetail").textContent = state.mossConfigured ? "Credentials configured" : "Server credentials missing";
      $("indexValue").textContent = state.indexName;
      $("databaseValue").textContent = state.databaseConnected ? "Connected" : "Unavailable";
      $("databaseDetail").textContent = state.databaseConnected ? "PostgreSQL is reachable" : state.databaseConfigured ? "Configured but not reachable" : "DATABASE_URL is missing";
      const storageMode = state.originalFileStorage;
      $("storageValue").textContent = storageMode === "s3_compatible"
        ? "Configured"
        : storageMode === "local_development_only"
          ? "Local development"
          : "Not configured";
      $("storageDetail").textContent = storageMode === "s3_compatible"
        ? "S3 credentials present · access not yet verified"
        : storageMode === "local_development_only"
          ? "Local-only · not durable"
          : "Production uploads disabled until configured";
    } catch (error) {
      $("apiStatus").classList.add("offline");
      $("apiStatus").textContent = "API UNAVAILABLE";
      $("providerDetail").textContent = "Start the LABTRACE API server";
      setAuthenticated(null);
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
    $("uploadButton").disabled = !authenticated;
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
      const sourceType = item.sourceType === "uploaded_pdf" ? "PAPER" : item.sourceType === "experiment_record" ? "EXPERIMENT" : item.sourceType === "research_finding" ? "FINDING" : item.sourceType === "research_entity" ? `GRAPH ENTITY${item.entityType ? ` · ${item.entityType.toUpperCase()}` : ""}` : item.sourceType === "research_relationship" ? `GRAPH LINK${item.relationType ? ` · ${item.relationType}` : ""}` : "RESEARCH RECORD";
      meta.textContent = `${sourceType} · SOURCE ${item.sourceId} · ${item.version ? `V${item.version} · ` : ""}${item.page ? `PAGE ${item.page} · ` : ""}SCORE ${Number(item.score).toFixed(3)}`;
      card.append(title, meta);
      if (item.snippet) {
        const excerpt = document.createElement("p");
        excerpt.textContent = item.snippet + (item.snippet.length >= 280 ? "…" : "");
        card.append(excerpt);
      }
      if (item.sourceKey) {
        const line = document.createElement("p");
        line.textContent = "Original PDF available in this server's configured local storage.";
        const download = document.createElement("button");
        download.type = "button";
        download.textContent = "Open original PDF";
        download.addEventListener("click", async () => {
          try {
            const response = await fetch(item.downloadPath, {
              credentials: "same-origin"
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

  async function loadWorkspaceAdmin() {
    const panel = $("memberAdminPanel");
    const canManage = currentUser && ["owner", "admin"].includes(currentUser.role);
    panel.classList.toggle("hidden", !canManage);
    if (!canManage) return;

    try {
      const [memberData, invitationData] = await Promise.all([
        api("/api/v1/auth/members"),
        api("/api/v1/auth/invitations")
      ]);
      const membersHost = $("workspaceMembersList");
      membersHost.replaceChildren();
      for (const member of memberData.members) {
        const row = document.createElement("div");
        row.className = "workspace-member-row";
        const details = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = member.displayName;
        const email = document.createElement("small");
        email.textContent = member.email;
        details.append(name, email);
        const role = document.createElement("span");
        role.className = "member-role-pill";
        role.textContent = member.role.toUpperCase();
        row.append(details, role);

        if (currentUser.role === "owner" && member.role !== "owner") {
          const select = document.createElement("select");
          for (const value of ["admin", "researcher", "viewer"]) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value;
            option.selected = member.role === value;
            select.append(option);
          }
          const save = document.createElement("button");
          save.className = "text-button";
          save.type = "button";
          save.textContent = "Save role";
          save.addEventListener("click", async () => {
            try {
              await api("/api/v1/auth/members/" + encodeURIComponent(member.id) + "/role", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ role: select.value })
              });
              toast("Member role updated.");
              $("inviteRoleSelect").querySelector('option[value="admin"]').hidden = currentUser.role !== "owner";
        await loadWorkspaceAdmin();
            } catch (error) { toast(error.message); }
          });
          row.append(select, save);
        }
        membersHost.append(row);
      }
      if (!memberData.members.length) membersHost.textContent = "No members yet.";

      const invitationsHost = $("workspaceInvitationsList");
      invitationsHost.replaceChildren();
      for (const invite of invitationData.invitations) {
        const row = document.createElement("div");
        row.className = "workspace-member-row";
        const details = document.createElement("div");
        const email = document.createElement("strong");
        email.textContent = invite.email;
        const expires = document.createElement("small");
        expires.textContent = invite.role.toUpperCase() + " · expires " + new Date(invite.expiresAt).toLocaleString();
        details.append(email, expires);
        const revoke = document.createElement("button");
        revoke.className = "text-button";
        revoke.type = "button";
        revoke.textContent = "Revoke";
        revoke.addEventListener("click", async () => {
          try {
            await api("/api/v1/auth/invitations/" + encodeURIComponent(invite.id) + "/revoke", {
              method: "POST"
            });
            toast("Invitation revoked.");
            await loadWorkspaceAdmin();
          } catch (error) { toast(error.message); }
        });
        row.append(details, revoke);
        invitationsHost.append(row);
      }
      if (!invitationData.invitations.length) invitationsHost.textContent = "No pending invitations.";
    } catch (error) {
      toast(error.message);
    }
  }

  async function openAuthDialog() {
    $("authFeedback").textContent = "";
    $("bootstrapTokenInput").value = "";
    $("displayNameInput").value = "";
    $("emailInput").value = "";
    $("passwordInput").value = "";
    $("inviteRoleNotice").classList.add("hidden");
    $("memberAdminPanel").classList.add("hidden");
    $("inviteLinkPanel").classList.add("hidden");
    try {
      authStatus = await api("/api/v1/auth/status");
      const isInvite = Boolean(pendingInviteToken && pendingInvite);
      if (authenticated && currentUser) {
        $("authTitle").textContent = "Workspace account";
        $("authIntro").textContent = "Signed in as " + currentUser.email + ". Your role is " + currentUser.role + ".";
        $("bootstrapFields").classList.add("hidden");
        $("displayNameFields").classList.add("hidden");
        $("inviteRoleNotice").classList.add("hidden");
        $("emailInput").classList.add("hidden");
        $("emailLabel").classList.add("hidden");
        $("passwordInput").classList.add("hidden");
        $("passwordLabel").classList.add("hidden");
        $("logoutButton").classList.remove("hidden");
        $("authSubmit").classList.add("hidden");
        await loadWorkspaceAdmin();
      } else {
        $("bootstrapFields").classList.toggle("hidden", !authStatus.bootstrapRequired || isInvite);
        $("displayNameFields").classList.toggle("hidden", !(authStatus.bootstrapRequired || isInvite));
        $("emailInput").classList.remove("hidden");
        $("emailLabel").classList.remove("hidden");
        $("passwordInput").classList.remove("hidden");
        $("passwordLabel").classList.remove("hidden");
        $("logoutButton").classList.add("hidden");
        $("authSubmit").classList.remove("hidden");
        $("memberAdminPanel").classList.add("hidden");
        if (isInvite) {
          $("authTitle").textContent = "Join the research workspace";
          $("authIntro").textContent = "Create your account to join this LABTRACE workspace.";
          $("emailInput").value = pendingInvite.email;
          $("emailInput").readOnly = true;
          $("inviteRoleNotice").textContent = "Invitation for " + pendingInvite.email + " · role: " + pendingInvite.role + " · expires " + new Date(pendingInvite.expiresAt).toLocaleString() + ". This link is single-use; confirm with the person who shared it if unexpected.";
          $("inviteRoleNotice").classList.remove("hidden");
          $("authSubmit").textContent = "Accept invitation";
        } else {
          $("emailInput").readOnly = false;
          $("authTitle").textContent = authStatus.bootstrapRequired ? "Create the first owner" : "Sign in to LABTRACE";
          $("authIntro").textContent = authStatus.bootstrapRequired
            ? "Create the first owner account. The one-time bootstrap token will not be used for normal sign-in."
            : "Sign in with your workspace account. Your session is stored in an HttpOnly cookie.";
          $("authSubmit").textContent = authStatus.bootstrapRequired ? "Create owner account" : "Sign in";
        }
      }
    } catch (error) {
      $("authFeedback").textContent = error.message;
    }
    $("settingsDialog").showModal();
  }

  $("settingsButton").addEventListener("click", () => {
    void openAuthDialog();
  });

  $("logoutButton").addEventListener("click", async () => {
    try {
      await api("/api/v1/auth/logout", { method: "POST" });
      setAuthenticated(null);
      $("settingsDialog").close();
      await refreshStatus();
      toast("Signed out. Your session has been revoked.");
    } catch (error) {
      $("authFeedback").textContent = error.message;
    }
  });

  $("authSubmit").addEventListener("click", async () => {
    const email = $("emailInput").value.trim();
    const password = $("passwordInput").value;
    const isInvite = Boolean(pendingInviteToken && pendingInvite);
    const isBootstrap = Boolean(authStatus.bootstrapRequired) && !isInvite;
    if (!isInvite && (!email || !password)) {
      $("authFeedback").textContent = "Enter your email and password.";
      return;
    }
    const button = $("authSubmit");
    setBusy(button, true, isInvite ? "Joining workspace…" : isBootstrap ? "Creating owner…" : "Signing in…");
    try {
      let result;
      if (isInvite) {
        const displayName = $("displayNameInput").value.trim();
        if (displayName.length < 2) throw new Error("Enter a display name.");
        if (password.length < 12) throw new Error("Password must be at least 12 characters.");
        result = await api("/api/v1/auth/invitations/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: pendingInviteToken, displayName, password })
        });
      } else if (isBootstrap) {
        const bootstrapToken = $("bootstrapTokenInput").value.trim();
        const displayName = $("displayNameInput").value.trim();
        if (bootstrapToken.length < 32) throw new Error("Enter the one-time bootstrap token from the server environment.");
        if (displayName.length < 2) throw new Error("Enter a display name.");
        result = await api("/api/v1/auth/bootstrap", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + bootstrapToken,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ email, displayName, password })
        });
      } else {
        result = await api("/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password })
        });
      }
      setAuthenticated(result.user);
      $("passwordInput").value = "";
      $("bootstrapTokenInput").value = "";
      if (isInvite) {
        pendingInviteToken = "";
        pendingInvite = null;
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
      $("settingsDialog").close();
      await refreshStatus();
      toast(isInvite ? "Workspace invitation accepted." : isBootstrap ? "Owner account created. Your session is active." : "Signed in successfully.");
    } catch (error) {
      $("authFeedback").textContent = error.message;
    } finally {
      setBusy(button, false, "");
      if (!authenticated) button.textContent = isInvite ? "Accept invitation" : isBootstrap ? "Create owner account" : "Sign in";
    }
  });

  $("createInviteButton").addEventListener("click", async () => {
    const email = $("inviteEmailInput").value.trim();
    const role = $("inviteRoleSelect").value;
    if (!email) { toast("Enter the collaborator's email address."); return; }
    const button = $("createInviteButton");
    setBusy(button, true, "Creating invite…");
    try {
      const result = await api("/api/v1/auth/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role })
      });
      const url = window.location.origin + window.location.pathname + "#invite=" + encodeURIComponent(result.invitation.token);
      $("inviteLinkInput").value = url;
      $("inviteLinkPanel").classList.remove("hidden");
      $("inviteEmailInput").value = "";
      toast("One-time invite created. Share the link privately.");
      await loadWorkspaceAdmin();
    } catch (error) { toast(error.message); }
    finally { setBusy(button, false, ""); }
  });

  $("copyInviteLink").addEventListener("click", async () => {
    const value = $("inviteLinkInput").value;
    try {
      await navigator.clipboard.writeText(value);
      toast("Invitation link copied. Share it privately.");
    } catch {
      $("inviteLinkInput").select();
      toast("Select and copy the invitation link manually.");
    }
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
    if (!authenticated) { toast("Sign in to your research workspace first."); return; }
    if (!selectedFile) { toast("Choose a PDF first."); return; }
    const button = $("uploadButton");
    setBusy(button, true, "Processing PDF…");
    $("uploadResult").classList.remove("hidden");
    $("uploadResult").textContent = "Extracting page text and indexing evidence. Large papers may take longer.";
    try {
      const body = new FormData();
      body.append("file", selectedFile);
      const mode = $("uploadMode").value;
      const existingDocumentId = $("existingDocumentId").value.trim();
      if (existingDocumentId && !/^[0-9a-f-]{36}$/i.test(existingDocumentId)) {
        throw new Error("Document ID must be a valid UUID. Choose the paper from Source Library.");
      }
      if (existingDocumentId && mode === "create") {
        throw new Error("Choose “Add to the existing index” when creating another version of a paper.");
      }
      if (existingDocumentId) body.append("documentId", existingDocumentId);
      const result = await api(mode === "create" ? "/api/v1/research/index/pdf" : "/api/v1/research/documents/pdf", {
        method: "POST", body
      });
      const mossMessage = result.mossSync === "synced"
        ? "Moss index synced."
        : result.mossSync === "failed"
          ? "Canonical PDF is stored; Moss indexing failed and needs a retry."
          : "Canonical PDF is stored; database retrieval is available, but Moss is not configured.";
      $("uploadResult").textContent =
        `Stored ${result.source.chunksIndexed} chunks from ${result.source.indexedPageCount}/${result.source.pageCount} pages. ${mossMessage} Document ID: ${result.source.id} · Version: v${result.source.version}. Source key: ${result.source.sourceKey}. SHA-256: ${result.source.sha256}.`;
      toast(result.mossSync === "synced" ? "Research PDF indexed successfully." : "Research PDF stored; Moss sync is not complete.");
    } catch (error) {
      $("uploadResult").textContent = `Processing failed: ${error.message}`;
      toast(error.message);
    } finally {
      setBusy(button, false, "");
      button.disabled = !selectedFile || !authenticated;
    }
  });

  $("askButton").addEventListener("click", async () => {
    if (!authenticated) { toast("Sign in to your research workspace first."); return; }
    const question = $("questionInput").value.trim();
    if (question.length < 5) { toast("Enter a research question first."); return; }
    const button = $("askButton");
    setBusy(button, true, "Retrieving evidence…");
    $("answerPanel").classList.add("hidden");
    $("answerText").textContent = "";
    lastRetrievedEvidence = [];

    const applyResult = (result) => {
      $("answerText").textContent = result.answer || "No answer was returned.";
      const firstToken = result.firstTokenMs == null ? "" : ` · FIRST TOKEN ${Number(result.firstTokenMs).toFixed(0)} MS`;
      const generation = result.generationMs == null ? "" : ` · GENERATION ${Number(result.generationMs).toFixed(0)} MS`;
      const sources = (result.retrievalSources || []).map((source) => source === "moss_hybrid" ? "MOSS" : source === "postgres_full_text" ? "POSTGRES FTS" : source.toUpperCase()).join(" + ");
      $("latencyLabel").textContent = `RETRIEVAL ${Number(result.retrievalMs || 0).toFixed(1)} MS${sources ? ` · ${sources}` : ""}${firstToken}${generation} · ${result.model || "NO MODEL"}`;
      const warning = $("citationWarning");
      const messages = [];
      if (result.citationValidation?.warning) messages.push(result.citationValidation.warning);
      if (result.citationValidation?.unknownLabels?.length) messages.push(`Unknown citation labels: ${result.citationValidation.unknownLabels.join(", ")}`);
      if (result.unverifiedResultsDiscarded > 0) messages.push(`${result.unverifiedResultsDiscarded} unverified retrieval result(s) were excluded.`);
      warning.textContent = messages.join(" ");
      warning.classList.toggle("hidden", messages.length === 0);
      lastRetrievedEvidence = result.retrievedEvidence || [];
      $("saveAnswerFinding").disabled = result.status === "retrieval_only" || !authenticated || !lastRetrievedEvidence.some((item) => item.sourceKey && /^[0-9a-f-]{36}$/i.test(item.sourceId));
      renderEvidence(lastRetrievedEvidence.length ? lastRetrievedEvidence : result.citations || []);
      $("answerPanel").classList.remove("hidden");
    };

    try {
      const response = await fetch("/api/v1/research/query/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(readCookie("labtrace_csrf") ? { "X-Labtrace-CSRF": readCookie("labtrace_csrf") } : {})
        },
        credentials: "same-origin",
        body: JSON.stringify({ question, topK: 6 })
      });
      const contentType = response.headers.get("content-type") || "";
      if (!response.ok) {
        let message = `Request failed (${response.status})`;
        try { message = (await response.json()).error?.message || message; } catch {}
        throw new Error(message);
      }

      if (!contentType.includes("text/event-stream")) {
        applyResult(await response.json());
        $("answerPanel").scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }

      $("answerPanel").classList.remove("hidden");
      $("latencyLabel").textContent = "RETRIEVAL COMPLETE · GENERATING";
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Streaming response body is unavailable.");
      const decoder = new TextDecoder();
      let buffer = "";
      let completed = false;

      const processBlock = (block) => {
        let eventName = "message";
        const dataLines = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (!dataLines.length) return;
        const payload = JSON.parse(dataLines.join("\n"));
        if (eventName === "meta") {
          lastRetrievedEvidence = payload.retrievedEvidence || [];
          const sources = (payload.retrievalSources || []).map((source) => source === "moss_hybrid" ? "MOSS" : source === "postgres_full_text" ? "POSTGRES FTS" : source.toUpperCase()).join(" + ");
          $("latencyLabel").textContent = `RETRIEVAL ${Number(payload.retrievalMs || 0).toFixed(1)} MS${sources ? ` · ${sources}` : ""} · GENERATING`;
          renderEvidence(lastRetrievedEvidence);
          $("saveAnswerFinding").disabled = true;
          $("answerPanel").scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (eventName === "delta") {
          $("answerText").textContent += payload.text || "";
        } else if (eventName === "complete") {
          completed = true;
          applyResult(payload);
        } else if (eventName === "error") {
          throw new Error(payload.message || "Streaming request failed.");
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          processBlock(block);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) processBlock(buffer);
      if (!completed) throw new Error("The answer stream ended before the final citation check.");
      $("answerPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      toast(error.message);
      if ($("answerText").textContent) {
        const warning = $("citationWarning");
        warning.textContent = "The stream ended before final citation validation. Do not rely on the partial answer.";
        warning.classList.remove("hidden");
      }
    } finally {
      setBusy(button, false, "");
    }
  });

  async function loadSources() {
    const host = $("sourcesList");
    host.replaceChildren();
    try {
      const data = await api("/api/v1/research/documents");
      if (!data.documents.length) {
        const empty = document.createElement("div");
        empty.className = "empty-library";
        empty.textContent = "No source documents have been indexed yet.";
        host.append(empty);
        return;
      }
      for (const source of data.documents) {
        const card = document.createElement("article");
        card.className = "record-card";
        const title = document.createElement("strong");
        title.textContent = source.title;
        const meta = document.createElement("small");
        meta.textContent = `${source.fileName} · v${source.version} · ${source.chunkCount} chunks · ${(source.byteSize / 1024 / 1024).toFixed(2)} MB`;
        const syncState = document.createElement("small");
        syncState.textContent = `MOSS SYNC ${String(source.mossSyncStatus || "pending").toUpperCase()} · ATTEMPTS ${Number(source.mossSyncAttempts || 0)}`;
        const checksum = document.createElement("code");
        checksum.textContent = `SHA-256 ${source.sha256}`;
        const open = document.createElement("button");
        open.className = "text-button";
        open.textContent = "Open original PDF";
        open.addEventListener("click", async () => {
          try {
            const response = await fetch(`/api/v1/research/source/${source.sourceKey}`, {
              credentials: "same-origin"
            });
            if (!response.ok) throw new Error("Source PDF could not be loaded.");
            const url = URL.createObjectURL(await response.blob());
            const a = document.createElement("a");
            a.href = url; a.target = "_blank"; a.rel = "noopener"; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
          } catch (error) { toast(error.message); }
        });
        const documentId = document.createElement("small");
        documentId.textContent = `DOCUMENT ID ${source.id} · VERSION ID ${source.versionId}`;
        const nextVersion = document.createElement("button");
        nextVersion.className = "text-button";
        nextVersion.textContent = "Use as next version";
        nextVersion.addEventListener("click", () => {
          $("existingDocumentId").value = source.id;
          $("uploadMode").value = "add";
          setView("research");
          $("existingDocumentId").focus();
          toast(`Next upload will be saved as a new version of ${source.title}.`);
        });
        card.append(title, meta, syncState);
        if (source.mossSyncStatus !== "synced") {
          const syncButton = document.createElement("button");
          syncButton.className = "text-button";
          syncButton.textContent = source.mossSyncStatus === "failed" ? "Retry Moss sync" : "Sync to Moss";
          syncButton.addEventListener("click", async () => {
            syncButton.disabled = true;
            syncButton.textContent = "Syncing…";
            try {
              await api(`/api/v1/research/documents/${source.versionId}/moss-sync`, { method: "POST" });
              toast("Source version synchronized to Moss.");
              await loadSources();
            } catch (error) {
              toast(error.message);
              syncButton.disabled = false;
              syncButton.textContent = "Retry Moss sync";
            }
          });
          card.append(syncButton);
        }
        card.append(documentId, checksum, open, nextVersion);
        host.append(card);
      }
    } catch (error) {
      const empty = document.createElement("div");
      empty.className = "empty-library";
      empty.textContent = error.message;
      host.append(empty);
      toast(error.message);
    }
  }

  async function loadExperiments() {
    const host = $("experimentsList");
    host.replaceChildren();
    try {
      const data = await api("/api/v1/research/experiments");
      if (!data.experiments.length) {
        const empty = document.createElement("div");
        empty.className = "empty-library";
        empty.textContent = "No experiment records yet. Add the first research run above.";
        host.append(empty);
        return;
      }
      for (const item of data.experiments) {
        const card = document.createElement("article");
        card.className = "record-card";
        const title = document.createElement("strong");
        title.textContent = item.title;
        const outcome = document.createElement("span");
        outcome.className = `outcome-pill outcome-${item.outcomeStatus}`;
        outcome.textContent = item.outcomeStatus.replace("_", " ").toUpperCase();
        const detail = document.createElement("p");
        detail.textContent = item.hypothesis || item.methodSummary || "No hypothesis or method summary recorded.";
        const meta = document.createElement("small");
        meta.textContent = `${item.isSynthetic ? "SYNTHETIC DEMO" : "RESEARCH RECORD"} · ${new Date(item.createdAt).toLocaleString()}`;
        card.append(title, outcome, detail, meta);
        host.append(card);
      }
    } catch (error) {
      const empty = document.createElement("div");
      empty.className = "empty-library";
      empty.textContent = error.message;
      host.append(empty);
      toast(error.message);
    }
  }

  async function loadGraph() {
    const host = $("graphSummary");
    host.replaceChildren();
    try {
      const data = await api("/api/v1/research/graph");
      const header = document.createElement("div");
      header.className = "graph-counts";
      header.textContent = `${data.nodes.length} ENTITIES · ${data.edges.length} RELATIONSHIPS`;
      host.append(header);
      if (!data.nodes.length) {
        const empty = document.createElement("div");
        empty.className = "empty-library";
        empty.textContent = "No research entities yet. Create the first entity above.";
        host.append(empty);
        return;
      }
      const nodes = new Map(data.nodes.map((node) => [node.id, node]));
      const fillEntitySelect = (selectId) => {
        const select = $(selectId);
        select.replaceChildren();
        for (const node of data.nodes) {
          const option = document.createElement("option");
          option.value = node.id;
          option.textContent = `${node.name} · ${node.type}`;
          select.append(option);
        }
      };
      fillEntitySelect("relationSource");
      fillEntitySelect("relationTarget");
      for (const node of data.nodes) {
        const card = document.createElement("article");
        card.className = "record-card";
        const title = document.createElement("strong");
        title.textContent = node.name;
        const meta = document.createElement("small");
        meta.textContent = `${node.type.toUpperCase()} · ${node.id}`;
        const links = data.edges.filter((edge) => edge.sourceEntityId === node.id || edge.targetEntityId === node.id);
        const relationships = document.createElement("p");
        relationships.textContent = links.map((edge) => {
          const otherId = edge.sourceEntityId === node.id ? edge.targetEntityId : edge.sourceEntityId;
          return `${edge.relationType} → ${nodes.get(otherId)?.name || otherId}`;
        }).join(" · ") || "No relationships linked yet.";
        card.append(title, meta, relationships);
        host.append(card);
      }
    } catch (error) {
      const empty = document.createElement("div");
      empty.className = "empty-library";
      empty.textContent = error.message;
      host.append(empty);
      toast(error.message);
    }
  }


  async function loadFindings() {
    const host = $("findingsList");
    host.replaceChildren();
    try {
      const data = await api("/api/v1/research/findings");
      if (!data.findings.length) {
        const empty = document.createElement("div");
        empty.className = "empty-library";
        empty.textContent = "No findings saved yet. Ask a research question and save an answer with its retrieved evidence.";
        host.append(empty);
        return;
      }
      for (const finding of data.findings) {
        const card = document.createElement("article");
        card.className = "record-card";
        const title = document.createElement("strong");
        title.textContent = finding.statement;
        const status = document.createElement("span");
        status.className = `outcome-pill outcome-${finding.status}`;
        status.textContent = finding.status.toUpperCase();
        const source = document.createElement("small");
        source.textContent = `${finding.sourceKind.toUpperCase()} · ${new Date(finding.createdAt).toLocaleString()}`;
        card.append(title, status, source);
        for (const evidence of finding.evidence || []) {
          const line = document.createElement("p");
          line.textContent = `${evidence.role.toUpperCase()} — ${evidence.documentTitle || "Source"} · ${evidence.fileName || ""} ${evidence.version ? `· v${evidence.version}` : ""} ${evidence.page ? `· page ${evidence.page}` : ""} · chunk ${evidence.chunkId}`;
          card.append(line);
        }
        host.append(card);
      }
    } catch (error) {
      const empty = document.createElement("div");
      empty.className = "empty-library";
      empty.textContent = error.message;
      host.append(empty);
      toast(error.message);
    }
  }

  $("saveAnswerFinding").addEventListener("click", async () => {
    const statement = $("answerText").textContent.trim();
    const evidence = lastRetrievedEvidence
      .filter((item) => item.sourceKey && /^[0-9a-f-]{36}$/i.test(item.sourceId))
      .map((item) => ({ chunkId: item.sourceId, evidenceRole: "context" }));
    if (statement.length < 10 || evidence.length === 0) {
      toast("This answer does not have database-linked PDF evidence to save.");
      return;
    }
    const button = $("saveAnswerFinding");
    setBusy(button, true, "Saving finding…");
    try {
      await api("/api/v1/research/findings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          statement,
          status: $("answerFindingStatus").value,
          sourceKind: "system_synthesis",
          evidence
        })
      });
      toast("Finding saved with source context.");
      setView("findings");
    } catch (error) { toast(error.message); }
    finally { setBusy(button, false, ""); }
  });

  $("saveRelationship").addEventListener("click", async () => {
    const sourceEntityId = $("relationSource").value;
    const targetEntityId = $("relationTarget").value;
    const relationType = $("relationType").value.trim();
    if (!sourceEntityId || !targetEntityId || sourceEntityId === targetEntityId || relationType.length < 2) {
      toast("Choose two different entities and a relationship type.");
      return;
    }
    const evidenceChunkId = $("relationEvidence").value.trim();
    if (evidenceChunkId && !/^[0-9a-f-]{36}$/i.test(evidenceChunkId)) {
      toast("Evidence chunk ID must be a UUID.");
      return;
    }
    const button = $("saveRelationship");
    setBusy(button, true, "Saving relationship…");
    try {
      await api("/api/v1/research/relationships", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceEntityId,
          targetEntityId,
          relationType,
          evidenceChunkId: evidenceChunkId || undefined
        })
      });
      $("relationType").value = "";
      $("relationEvidence").value = "";
      toast("Research relationship saved.");
      await loadGraph();
    } catch (error) { toast(error.message); }
    finally { setBusy(button, false, ""); }
  });

  function setView(view) {
    const views = ["research", "sources", "experiments", "graph", "findings"];
    for (const name of views) $(name + "View").classList.toggle("hidden", name !== view);
    const labels = {
      research: "Research desk",
      sources: "Source library",
      experiments: "Experiment memory",
      graph: "Research graph",
      findings: "Evidence findings"
    };
    $("topContext").textContent = labels[view] || labels.research;
    document.querySelectorAll(".nav-item").forEach((item) =>
      item.classList.toggle("active", item.dataset.view === view)
    );
    if (view === "sources") void loadSources();
    if (view === "experiments") void loadExperiments();
    if (view === "graph") void loadGraph();
    if (view === "findings") void loadFindings();
  }
  document.querySelectorAll(".nav-item").forEach((item) =>
    item.addEventListener("click", () => setView(item.dataset.view))
  );
  $("refreshSources").addEventListener("click", () => void loadSources());
  $("refreshExperiments").addEventListener("click", () => void loadExperiments());
  $("refreshGraph").addEventListener("click", () => void loadGraph());
  $("refreshFindings").addEventListener("click", () => void loadFindings());

  $("saveExperiment").addEventListener("click", async () => {
    const title = $("experimentTitle").value.trim();
    if (title.length < 3) { toast("Enter an experiment title."); return; }
    const button = $("saveExperiment");
    setBusy(button, true, "Saving record…");
    try {
      await api("/api/v1/research/experiments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          hypothesis: $("experimentHypothesis").value.trim() || undefined,
          methodSummary: $("experimentMethod").value.trim() || undefined,
          outcomeStatus: $("experimentOutcome").value,
          isSynthetic: $("experimentSynthetic").checked
        })
      });
      $("experimentTitle").value = "";
      $("experimentHypothesis").value = "";
      $("experimentMethod").value = "";
      $("experimentSynthetic").checked = false;
      toast("Experiment record saved.");
      await loadExperiments();
    } catch (error) { toast(error.message); }
    finally { setBusy(button, false, ""); }
  });

  $("saveEntity").addEventListener("click", async () => {
    const name = $("entityName").value.trim();
    if (name.length < 2) { toast("Enter an entity name."); return; }
    const button = $("saveEntity");
    setBusy(button, true, "Saving entity…");
    try {
      await api("/api/v1/research/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType: $("entityType").value, name })
      });
      $("entityName").value = "";
      toast("Research entity added.");
      await loadGraph();
    } catch (error) { toast(error.message); }
    finally { setBusy(button, false, ""); }
  });

  $("backToResearch").addEventListener("click", () => setView("research"));
  refreshStatus();
})();

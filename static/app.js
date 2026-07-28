(() => {
  "use strict";

  const folderRail = document.getElementById("folderRail");
  const ledgerTable = document.getElementById("ledgerTable");
  const ledgerTitle = document.getElementById("ledgerTitle");
  const ledgerCount = document.getElementById("ledgerCount");
  const trayChips = document.getElementById("trayChips");
  const filenameInput = document.getElementById("filenameInput");
  const formatSelect = document.getElementById("formatSelect");
  const mergeBtn = document.getElementById("mergeBtn");
  const archiveBtn = document.getElementById("archiveBtn");
  const toast = document.getElementById("toast");

  let tree = [];
  let activeTabId = "__all__";
  let navStack = []; // pila de nodos-carpeta para navegar dentro de una pestaña
  const selection = new Map(); // id -> {id, name, type}

  function showToast(message, isError = false) {
    toast.textContent = message;
    toast.classList.toggle("is-error", isError);
    toast.classList.add("is-visible");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.remove("is-visible"), 4200);
  }

  function formatSize(bytes) {
    if (!bytes) return "";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return d.toLocaleDateString("es", { year: "numeric", month: "short", day: "numeric" });
  }

  function flattenAllPdfs(nodes, pathParts = []) {
    let out = [];
    for (const node of nodes) {
      if (node.type === "pdf") {
        out.push({ ...node, pathLabel: pathParts.join(" / ") });
      } else {
        out = out.concat(flattenAllPdfs(node.children || [], [...pathParts, node.name]));
      }
    }
    return out;
  }

  function buildRail() {
    folderRail.innerHTML = "";

    const allTab = document.createElement("div");
    allTab.className = "folder-tab" + (activeTabId === "__all__" ? " is-active" : "");
    allTab.dataset.folderId = "__all__";
    allTab.innerHTML = `<span class="folder-name">Todos los PDFs</span>`;
    allTab.addEventListener("click", () => {
      activeTabId = "__all__";
      navStack = [];
      renderAll();
    });
    folderRail.appendChild(allTab);

    const topFolders = tree.filter((n) => n.type === "folder");
    for (const folder of topFolders) {
      const tab = document.createElement("div");
      tab.className = "folder-tab" + (activeTabId === folder.id ? " is-active" : "");
      tab.dataset.folderId = folder.id;
      tab.innerHTML = `<span class="folder-name">${escapeHtml(folder.name)}</span>`;
      tab.addEventListener("click", () => {
        activeTabId = folder.id;
        navStack = [folder];
        renderAll();
      });
      folderRail.appendChild(tab);
    }
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function currentFolderNode() {
    return navStack.length ? navStack[navStack.length - 1] : null;
  }

  function renderLedger() {
    ledgerTable.innerHTML = "";

    if (activeTabId === "__all__") {
      ledgerTitle.textContent = "Todos los PDFs";
      const items = flattenAllPdfs(tree);
      ledgerCount.textContent = `${items.length} documento${items.length === 1 ? "" : "s"}`;
      if (!items.length) {
        ledgerTable.innerHTML = `<p class="empty-state">No se encontraron PDFs en tu Drive.</p>`;
        return;
      }
      for (const item of items) {
        ledgerTable.appendChild(renderPdfRow(item, item.pathLabel));
      }
      return;
    }

    const node = currentFolderNode();
    const title = navStack.map((n) => n.name).join(" / ");
    ledgerTitle.textContent = title;

    const crumb = document.createElement("div");
    if (navStack.length > 1) {
      const up = document.createElement("button");
      up.className = "btn btn-secondary";
      up.style.marginBottom = "0.75rem";
      up.textContent = "◀ Subir un nivel";
      up.addEventListener("click", () => {
        navStack.pop();
        renderAll();
      });
      crumb.appendChild(up);
    }

    const children = (node && node.children) || [];
    const folders = children.filter((c) => c.type === "folder");
    const pdfs = children.filter((c) => c.type === "pdf");
    ledgerCount.textContent = `${folders.length} carpeta${folders.length === 1 ? "" : "s"}, ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"}`;

    if (navStack.length > 1) {
      ledgerTable.appendChild(crumb);
    }

    if (!folders.length && !pdfs.length) {
      ledgerTable.appendChild(Object.assign(document.createElement("p"), {
        className: "empty-state",
        textContent: "Esta carpeta está vacía.",
      }));
      return;
    }

    for (const folder of folders) {
      ledgerTable.appendChild(renderFolderRow(folder));
    }
    for (const pdf of pdfs) {
      ledgerTable.appendChild(renderPdfRow(pdf));
    }
  }

  function renderFolderRow(folder) {
    const row = document.createElement("div");
    row.className = "ledger-row is-folder";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selection.has(folder.id);
    checkbox.title = "Seleccionar toda la carpeta";
    checkbox.addEventListener("click", (e) => e.stopPropagation());
    checkbox.addEventListener("change", () => {
      toggleSelection(folder.id, folder.name, "folder");
    });

    const name = document.createElement("span");
    name.className = "row-name";
    name.textContent = "📁 " + folder.name;

    const meta = document.createElement("span");
    meta.className = "row-meta";
    const count = (folder.children || []).length;
    meta.textContent = `${count} elemento${count === 1 ? "" : "s"}`;

    const spacer = document.createElement("span");

    row.append(checkbox, name, meta, spacer);
    row.addEventListener("click", () => {
      navStack.push(folder);
      renderAll();
    });
    return row;
  }

  function renderPdfRow(pdf, pathLabel) {
    const row = document.createElement("div");
    row.className = "ledger-row";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selection.has(pdf.id);
    checkbox.addEventListener("click", (e) => e.stopPropagation());
    checkbox.addEventListener("change", () => {
      toggleSelection(pdf.id, pdf.name, "pdf");
    });

    const name = document.createElement("span");
    name.className = "row-name";
    name.textContent = "📄 " + pdf.name;
    if (pathLabel) {
      const small = document.createElement("div");
      small.className = "row-meta";
      small.textContent = pathLabel;
      name.appendChild(small);
    }

    const modified = document.createElement("span");
    modified.className = "row-meta";
    modified.textContent = formatDate(pdf.modifiedTime);

    const size = document.createElement("span");
    size.className = "row-meta";
    size.textContent = formatSize(pdf.size);

    row.append(checkbox, name, modified, size);
    row.addEventListener("click", () => {
      checkbox.checked = !checkbox.checked;
      toggleSelection(pdf.id, pdf.name, "pdf");
    });
    return row;
  }

  function toggleSelection(id, name, type) {
    if (selection.has(id)) {
      selection.delete(id);
    } else {
      selection.set(id, { id, name, type });
    }
    renderTray();
    // Sincroniza cualquier checkbox visible para este id
    document.querySelectorAll(`input[type=checkbox]`).forEach((cb) => {
      // (los checkboxes se re-renderizan en renderLedger si el usuario navega;
      // esto solo evita un parpadeo visual inmediato)
    });
    renderLedger();
  }

  function renderTray() {
    trayChips.innerHTML = "";
    if (!selection.size) {
      const hint = document.createElement("span");
      hint.className = "tray-hint";
      hint.textContent = "Selecciona PDFs o carpetas de la lista para empezar.";
      trayChips.appendChild(hint);
      return;
    }
    for (const item of selection.values()) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.innerHTML = `${item.type === "folder" ? "📁" : "📄"} ${escapeHtml(item.name)} `;
      const removeBtn = document.createElement("button");
      removeBtn.textContent = "×";
      removeBtn.title = "Quitar de la selección";
      removeBtn.addEventListener("click", () => {
        selection.delete(item.id);
        renderTray();
        renderLedger();
      });
      chip.appendChild(removeBtn);
      trayChips.appendChild(chip);
    }
  }

  function renderAll() {
    buildRail();
    renderLedger();
    renderTray();
  }

  function parseFilenameFromHeader(response, fallback) {
    const disposition = response.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^"]+)"?/);
    return match ? match[1] : fallback;
  }

  async function downloadBlobResponse(response, fallbackName) {
    const blob = await response.blob();
    const filename = parseFilenameFromHeader(response, fallbackName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleAction(endpoint, extraBody, fallbackName, button) {
    if (!selection.size) {
      showToast("Selecciona al menos un PDF o carpeta primero.", true);
      return;
    }
    const originalLabel = button.innerHTML;
    button.disabled = true;
    const wasStamp = button.classList.contains("btn-stamp");
    button.innerHTML = wasStamp
      ? `<span class="stamp-ring"></span><span class="stamp-label">Preparando…</span>`
      : "Preparando…";

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: Array.from(selection.keys()),
          filename: filenameInput.value.trim(),
          ...extraBody,
        }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        if (data.error === "rar_unavailable") {
          showToast(data.message + " Cambiando a ZIP…", true);
          formatSelect.value = "zip";
        } else {
          showToast(data.error || data.message || "Ocurrió un error.", true);
        }
        return;
      }

      await downloadBlobResponse(response, fallbackName);
      showToast("Descarga lista.");
    } catch (err) {
      showToast("No se pudo conectar con el servidor.", true);
    } finally {
      button.disabled = false;
      button.innerHTML = originalLabel;
    }
  }

  mergeBtn.addEventListener("click", () => {
    handleAction("/api/merge", {}, "documento_unido.pdf", mergeBtn);
  });

  archiveBtn.addEventListener("click", () => {
    handleAction(
      "/api/archive",
      { format: formatSelect.value },
      "certificados.zip",
      archiveBtn
    );
  });

  async function loadTree() {
    try {
      const response = await fetch("/api/tree");
      if (response.status === 401) {
        window.location.href = "/";
        return;
      }
      tree = await response.json();
      renderAll();
    } catch (err) {
      ledgerTable.innerHTML = `<p class="empty-state">No se pudo cargar tu Drive. Recarga la página.</p>`;
    }
  }

  loadTree();
})();

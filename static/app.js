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
  const selectAllBtn = document.getElementById("selectAllBtn");
  const listViewBtn = document.getElementById("listViewBtn");
  const gridViewBtn = document.getElementById("gridViewBtn");
  const previewOverlay = document.getElementById("previewOverlay");
  const previewFrame = document.getElementById("previewFrame");
  const previewTitle = document.getElementById("previewTitle");
  const previewClose = document.getElementById("previewClose");

  let tree = [];
  let activeTabId = "__all__";
  let navStack = []; // pila de nodos-carpeta para navegar dentro de una pestaña
  let viewMode = "list"; // "list" | "grid"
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

  // Devuelve los elementos visibles en la vista actual (para "seleccionar
  // todo" y para saber si ya está todo seleccionado).
  function getCurrentViewItems() {
    if (activeTabId === "__all__") {
      return flattenAllPdfs(tree).map((i) => ({ id: i.id, name: i.name, type: "pdf" }));
    }
    const node = currentFolderNode();
    const children = (node && node.children) || [];
    return children.map((c) => ({ id: c.id, name: c.name, type: c.type }));
  }

  function renderLedger() {
    ledgerTable.innerHTML = "";
    ledgerTable.classList.toggle("ledger-grid", viewMode === "grid");

    if (activeTabId === "__all__") {
      ledgerTitle.textContent = "Todos los PDFs";
      const items = flattenAllPdfs(tree);
      ledgerCount.textContent = `${items.length} documento${items.length === 1 ? "" : "s"}`;
      if (!items.length) {
        ledgerTable.innerHTML = `<p class="empty-state">No se encontraron PDFs en tu Drive.</p>`;
        return;
      }
      for (const item of items) {
        ledgerTable.appendChild(
          viewMode === "grid" ? renderPdfCard(item, item.pathLabel) : renderPdfRow(item, item.pathLabel)
        );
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
      ledgerTable.appendChild(viewMode === "grid" ? renderFolderCard(folder) : renderFolderRow(folder));
    }
    for (const pdf of pdfs) {
      ledgerTable.appendChild(viewMode === "grid" ? renderPdfCard(pdf) : renderPdfRow(pdf));
    }
  }

  /* ---------- vista de lista ---------- */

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

  /* ---------- vista de cuadrícula ---------- */

  function renderFolderCard(folder) {
    const card = document.createElement("div");
    card.className = "card is-folder" + (selection.has(folder.id) ? " is-selected" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "card-checkbox";
    checkbox.checked = selection.has(folder.id);
    checkbox.title = "Seleccionar toda la carpeta";
    checkbox.addEventListener("click", (e) => e.stopPropagation());
    checkbox.addEventListener("change", () => {
      toggleSelection(folder.id, folder.name, "folder");
    });

    const thumb = document.createElement("div");
    thumb.className = "card-thumb";
    thumb.textContent = "📁";

    const body = document.createElement("div");
    body.className = "card-body";
    const count = (folder.children || []).length;
    body.innerHTML = `
      <div class="card-name">${escapeHtml(folder.name)}</div>
      <div class="card-meta">${count} elemento${count === 1 ? "" : "s"}</div>
    `;

    card.append(checkbox, thumb, body);
    card.addEventListener("click", () => {
      navStack.push(folder);
      renderAll();
    });
    return card;
  }

  function renderPdfCard(pdf, pathLabel) {
    const card = document.createElement("div");
    card.className = "card" + (selection.has(pdf.id) ? " is-selected" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "card-checkbox";
    checkbox.checked = selection.has(pdf.id);
    checkbox.addEventListener("click", (e) => e.stopPropagation());
    checkbox.addEventListener("change", () => {
      toggleSelection(pdf.id, pdf.name, "pdf");
    });

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "card-preview-btn";
    previewBtn.title = "Vista previa";
    previewBtn.setAttribute("aria-label", "Vista previa de " + pdf.name);
    previewBtn.textContent = "👁";
    previewBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPreview(pdf.id, pdf.name);
    });

    const thumb = document.createElement("div");
    thumb.className = "card-thumb";
    thumb.textContent = "📄";
    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = "";
    img.src = `/api/thumbnail/${encodeURIComponent(pdf.id)}`;
    img.addEventListener("load", () => {
      thumb.textContent = "";
      thumb.appendChild(img);
    });
    img.addEventListener("error", () => {
      // si no se pudo generar miniatura, se deja el ícono de PDF
    });

    const body = document.createElement("div");
    body.className = "card-body";
    body.innerHTML = `
      <div class="card-name">${escapeHtml(pdf.name)}</div>
      <div class="card-meta">${formatDate(pdf.modifiedTime)}${pdf.size ? " · " + formatSize(pdf.size) : ""}</div>
      ${pathLabel ? `<div class="card-meta">${escapeHtml(pathLabel)}</div>` : ""}
    `;

    card.append(checkbox, previewBtn, thumb, body);
    card.addEventListener("click", () => {
      checkbox.checked = !checkbox.checked;
      toggleSelection(pdf.id, pdf.name, "pdf");
    });
    return card;
  }

  /* ---------- vista previa (modal) ---------- */

  function openPreview(id, name) {
    previewTitle.textContent = name || "Vista previa";
    previewFrame.src = `/api/preview/${encodeURIComponent(id)}`;
    previewOverlay.classList.add("is-open");
  }

  function closePreview() {
    previewOverlay.classList.remove("is-open");
    previewFrame.src = "";
  }

  previewClose.addEventListener("click", closePreview);
  previewOverlay.addEventListener("click", (e) => {
    if (e.target === previewOverlay) closePreview();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && previewOverlay.classList.contains("is-open")) closePreview();
  });

  /* ---------- selección ---------- */

  function toggleSelection(id, name, type) {
    if (selection.has(id)) {
      selection.delete(id);
    } else {
      selection.set(id, { id, name, type });
    }
    renderTray();
    renderLedger();
  }

  function updateSelectAllLabel() {
    const items = getCurrentViewItems();
    const allSelected = items.length > 0 && items.every((i) => selection.has(i.id));
    selectAllBtn.textContent = allSelected ? "Deseleccionar todo" : "Seleccionar todo";
    selectAllBtn.classList.toggle("is-active", allSelected);
    selectAllBtn.disabled = items.length === 0;
  }

  selectAllBtn.addEventListener("click", () => {
    const items = getCurrentViewItems();
    if (!items.length) return;
    const allSelected = items.every((i) => selection.has(i.id));
    if (allSelected) {
      for (const item of items) selection.delete(item.id);
    } else {
      for (const item of items) selection.set(item.id, item);
    }
    renderAll();
  });

  /* ---------- toggle de vista ---------- */

  listViewBtn.addEventListener("click", () => {
    if (viewMode === "list") return;
    viewMode = "list";
    listViewBtn.classList.add("is-active");
    gridViewBtn.classList.remove("is-active");
    renderLedger();
  });

  gridViewBtn.addEventListener("click", () => {
    if (viewMode === "grid") return;
    viewMode = "grid";
    gridViewBtn.classList.add("is-active");
    listViewBtn.classList.remove("is-active");
    renderLedger();
  });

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
    updateSelectAllLabel();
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

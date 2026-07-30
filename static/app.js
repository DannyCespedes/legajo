(() => {
  "use strict";

  const folderRail = document.getElementById("folderRail");
  const ledgerTable = document.getElementById("ledgerTable");
  const ledgerTitle = document.getElementById("ledgerTitle");
  const ledgerCount = document.getElementById("ledgerCount");
  const trayChips = document.getElementById("trayChips");
  const filenameInput = document.getElementById("filenameInput");
  const filenamePreview = document.getElementById("filenamePreview");
  const formatSelect = document.getElementById("formatSelect");
  const compressLevelSelect = document.getElementById("compressLevelSelect");
  const mergeBtn = document.getElementById("mergeBtn");
  const archiveBtn = document.getElementById("archiveBtn");
  const compressBtn = document.getElementById("compressBtn");
  const toast = document.getElementById("toast");
  const selectAllBtn = document.getElementById("selectAllBtn");
  const listViewBtn = document.getElementById("listViewBtn");
  const gridViewBtn = document.getElementById("gridViewBtn");
  const previewOverlay = document.getElementById("previewOverlay");
  const previewFrame = document.getElementById("previewFrame");
  const previewTitle = document.getElementById("previewTitle");
  const previewClose = document.getElementById("previewClose");
  const searchInput = document.getElementById("searchInput");
  const searchClearBtn = document.getElementById("searchClearBtn");
  const sortSelect = document.getElementById("sortSelect");
  const trayProgress = document.getElementById("trayProgress");
  const trayProgressStage = document.getElementById("trayProgressStage");
  const trayProgressPct = document.getElementById("trayProgressPct");
  const trayProgressFill = document.getElementById("trayProgressFill");
  const extractPagesInput = document.getElementById("extractPagesInput");
  const extractFilenameInput = document.getElementById("extractFilenameInput");
  const extractBtn = document.getElementById("extractBtn");
  const extractProgress = document.getElementById("extractProgress");
  const extractProgressFill = document.getElementById("extractProgressFill");
  const extractProgressStage = document.getElementById("extractProgressStage");
  const historyBtn = document.getElementById("historyBtn");
  const historyOverlay = document.getElementById("historyOverlay");
  const historyClose = document.getElementById("historyClose");
  const historyBody = document.getElementById("historyBody");
  const historyClearBtn = document.getElementById("historyClearBtn");
  const shortcutsBtn = document.getElementById("shortcutsBtn");
  const shortcutsOverlay = document.getElementById("shortcutsOverlay");
  const shortcutsClose = document.getElementById("shortcutsClose");

  let tree = [];
  let activeTabId = "__all__";
  let navStack = []; // pila de nodos-carpeta para navegar dentro de una pestaña
  let viewMode = "list"; // "list" | "grid"
  let searchQuery = "";
  let sortMode = "name-asc";
  let currentPreview = null; // { id, name } del PDF que está abierto en la vista previa

  /* ---------- selección (ordenada, para poder reordenar antes de unir) ---------- */

  const Selection = {
    order: [], // array de ids: define el orden de unión
    data: new Map(), // id -> { id, name, type }

    has(id) {
      return this.data.has(id);
    },
    get size() {
      return this.order.length;
    },
    toggle(id, name, type) {
      if (this.data.has(id)) {
        this.remove(id);
      } else {
        this.add(id, name, type);
      }
    },
    add(id, name, type) {
      if (!this.data.has(id)) {
        this.data.set(id, { id, name, type });
        this.order.push(id);
      }
    },
    remove(id) {
      if (this.data.has(id)) {
        this.data.delete(id);
        this.order = this.order.filter((x) => x !== id);
      }
    },
    clear() {
      this.data.clear();
      this.order = [];
    },
    ids() {
      return [...this.order];
    },
    items() {
      return this.order.map((id) => this.data.get(id));
    },
    move(id, delta) {
      const i = this.order.indexOf(id);
      if (i < 0) return;
      const j = i + delta;
      if (j < 0 || j >= this.order.length) return;
      [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
    },
    reorderBefore(draggedId, targetId) {
      if (draggedId === targetId) return;
      const from = this.order.indexOf(draggedId);
      if (from < 0) return;
      this.order.splice(from, 1);
      const to = this.order.indexOf(targetId);
      if (to < 0) {
        this.order.push(draggedId);
      } else {
        this.order.splice(to, 0, draggedId);
      }
    },
  };

  /* ---------- utilidades ---------- */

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

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function normalizeForSearch(str) {
    return (str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, ""); // quita acentos, para que "café" y "cafe" coincidan
  }

  function sanitizeFilenameLive(name) {
    // Reflejo en vivo de la limpieza que hace el servidor, solo para
    // mostrarle al usuario cómo va a quedar el nombre final.
    return (name || "").trim().replace(/[\\/:*?"<>|\r\n\t]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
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

  /* ---------- ordenar listas ---------- */

  const collator = new Intl.Collator("es", { sensitivity: "base", numeric: true });

  function sortPdfs(items, mode) {
    const arr = [...items];
    switch (mode) {
      case "name-desc":
        arr.sort((a, b) => collator.compare(b.name, a.name));
        break;
      case "date-desc":
        arr.sort((a, b) => new Date(b.modifiedTime || 0) - new Date(a.modifiedTime || 0));
        break;
      case "date-asc":
        arr.sort((a, b) => new Date(a.modifiedTime || 0) - new Date(b.modifiedTime || 0));
        break;
      case "size-desc":
        arr.sort((a, b) => (b.size || 0) - (a.size || 0));
        break;
      case "size-asc":
        arr.sort((a, b) => (a.size || 0) - (b.size || 0));
        break;
      case "name-asc":
      default:
        arr.sort((a, b) => collator.compare(a.name, b.name));
        break;
    }
    return arr;
  }

  function sortFolders(items) {
    return [...items].sort((a, b) => collator.compare(a.name, b.name));
  }

  /* ---------- buscador de archivos ---------- */

  function computeSearchResults() {
    const query = normalizeForSearch(searchQuery);
    const all = flattenAllPdfs(tree);
    const filtered = all.filter((item) => normalizeForSearch(item.name).includes(query));
    return sortPdfs(filtered, sortMode);
  }

  function renderSearchResults() {
    const results = computeSearchResults();
    ledgerTitle.textContent = `Resultados para "${searchQuery.trim()}"`;
    ledgerCount.textContent = `${results.length} documento${results.length === 1 ? "" : "s"}`;

    if (!results.length) {
      ledgerTable.innerHTML = `<p class="empty-state">No se encontraron PDFs que coincidan con tu búsqueda.</p>`;
      return;
    }
    for (const item of results) {
      ledgerTable.appendChild(
        viewMode === "grid" ? renderPdfCard(item, item.pathLabel) : renderPdfRow(item, item.pathLabel)
      );
    }
  }

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    searchClearBtn.classList.toggle("is-visible", searchQuery.length > 0);
    renderLedger();
    updateSelectAllLabel();
  });

  searchClearBtn.addEventListener("click", () => {
    searchQuery = "";
    searchInput.value = "";
    searchClearBtn.classList.remove("is-visible");
    renderLedger();
    updateSelectAllLabel();
    searchInput.focus();
  });

  sortSelect.addEventListener("change", () => {
    sortMode = sortSelect.value;
    renderLedger();
  });

  /* ---------- pestañas de carpetas ---------- */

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

  function currentFolderNode() {
    return navStack.length ? navStack[navStack.length - 1] : null;
  }

  // Devuelve los elementos visibles en la vista actual (para "seleccionar
  // todo" y para saber si ya está todo seleccionado). Si hay una búsqueda
  // activa, son los resultados de la búsqueda; si no, depende de la pestaña.
  function getCurrentViewItems() {
    if (searchQuery.trim()) {
      return computeSearchResults().map((i) => ({ id: i.id, name: i.name, type: "pdf" }));
    }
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

    if (searchQuery.trim()) {
      renderSearchResults();
      return;
    }

    if (activeTabId === "__all__") {
      ledgerTitle.textContent = "Todos los PDFs";
      const items = sortPdfs(flattenAllPdfs(tree), sortMode);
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
    const folders = sortFolders(children.filter((c) => c.type === "folder"));
    const pdfs = sortPdfs(children.filter((c) => c.type === "pdf"), sortMode);
    ledgerCount.textContent = `${folders.length} carpeta${folders.length === 1 ? "" : "s"}, ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"}`;

    if (navStack.length > 1) {
      ledgerTable.appendChild(crumb);
    }

    if (!folders.length && !pdfs.length) {
      ledgerTable.appendChild(
        Object.assign(document.createElement("p"), {
          className: "empty-state",
          textContent: "Esta carpeta está vacía.",
        })
      );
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
    checkbox.checked = Selection.has(folder.id);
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
    const spacer2 = document.createElement("span");

    row.append(checkbox, name, meta, spacer, spacer2);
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
    checkbox.checked = Selection.has(pdf.id);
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

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "row-preview-btn";
    previewBtn.title = "Vista previa y extraer páginas";
    previewBtn.setAttribute("aria-label", "Vista previa de " + pdf.name);
    previewBtn.textContent = "👁";
    previewBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPreview(pdf.id, pdf.name);
    });

    row.append(checkbox, name, modified, size, previewBtn);
    row.addEventListener("click", () => {
      checkbox.checked = !checkbox.checked;
      toggleSelection(pdf.id, pdf.name, "pdf");
    });
    return row;
  }

  /* ---------- vista de cuadrícula ---------- */

  function renderFolderCard(folder) {
    const card = document.createElement("div");
    card.className = "card is-folder" + (Selection.has(folder.id) ? " is-selected" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "card-checkbox";
    checkbox.checked = Selection.has(folder.id);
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
    card.className = "card" + (Selection.has(pdf.id) ? " is-selected" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "card-checkbox";
    checkbox.checked = Selection.has(pdf.id);
    checkbox.addEventListener("click", (e) => e.stopPropagation());
    checkbox.addEventListener("change", () => {
      toggleSelection(pdf.id, pdf.name, "pdf");
    });

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "card-preview-btn";
    previewBtn.title = "Vista previa y extraer páginas";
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

  /* ---------- vista previa (modal) + extraer páginas ---------- */

  function openPreview(id, name) {
    currentPreview = { id, name };
    previewTitle.textContent = name || "Vista previa";
    previewFrame.src = `/api/preview/${encodeURIComponent(id)}`;
    extractPagesInput.value = "";
    extractFilenameInput.value = "";
    extractProgress.classList.remove("is-visible");
    previewOverlay.classList.add("is-open");
  }

  function closePreview() {
    previewOverlay.classList.remove("is-open");
    previewFrame.src = "";
    currentPreview = null;
  }

  previewClose.addEventListener("click", closePreview);
  previewOverlay.addEventListener("click", (e) => {
    if (e.target === previewOverlay) closePreview();
  });

  extractBtn.addEventListener("click", async () => {
    if (!currentPreview) return;
    const pages = extractPagesInput.value.trim();
    if (!pages) {
      showToast("Indica qué páginas extraer (ej: 1-3,5).", true);
      return;
    }

    extractBtn.disabled = true;
    const originalLabel = extractBtn.textContent;
    extractBtn.textContent = "Extrayendo…";
    extractProgress.classList.add("is-visible");
    extractProgressFill.style.width = "0%";
    extractProgressStage.textContent = "Iniciando…";

    try {
      const response = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: currentPreview.id,
          pages,
          filename: extractFilenameInput.value.trim(),
        }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        showToast(data.error || "No se pudo iniciar la extracción.", true);
        return;
      }

      const { job_id: jobId } = await response.json();
      const finalStatus = await pollJob(jobId, (status) => {
        extractProgressFill.style.width = `${status.progress}%`;
        extractProgressStage.textContent = status.stage || "Procesando…";
      });

      const filename = await downloadJobResult(jobId, "extraido.pdf");
      showToast("Extracción lista.");
      History.add("extract", filename, `páginas: ${pages}`);
      void finalStatus;
    } catch (err) {
      showToast(err.message || "No se pudo conectar con el servidor.", true);
    } finally {
      extractBtn.disabled = false;
      extractBtn.textContent = originalLabel;
      extractProgress.classList.remove("is-visible");
    }
  });

  /* ---------- selección ---------- */

  function toggleSelection(id, name, type) {
    Selection.toggle(id, name, type);
    renderTray();
    renderLedger();
    updateSelectAllLabel();
  }

  function updateSelectAllLabel() {
    const items = getCurrentViewItems();
    const allSelected = items.length > 0 && items.every((i) => Selection.has(i.id));
    selectAllBtn.textContent = allSelected ? "Deseleccionar todo" : "Seleccionar todo";
    selectAllBtn.classList.toggle("is-active", allSelected);
    selectAllBtn.disabled = items.length === 0;
  }

  selectAllBtn.addEventListener("click", () => {
    const items = getCurrentViewItems();
    if (!items.length) return;
    const allSelected = items.every((i) => Selection.has(i.id));
    if (allSelected) {
      for (const item of items) Selection.remove(item.id);
    } else {
      for (const item of items) Selection.add(item.id, item.name, item.type);
    }
    renderAll();
  });

  /* ---------- toggle de vista ---------- */

  function setViewMode(mode) {
    if (viewMode === mode) return;
    viewMode = mode;
    listViewBtn.classList.toggle("is-active", mode === "list");
    gridViewBtn.classList.toggle("is-active", mode === "grid");
    renderLedger();
  }

  listViewBtn.addEventListener("click", () => setViewMode("list"));
  gridViewBtn.addEventListener("click", () => setViewMode("grid"));

  /* ---------- bandeja de selección: chips reordenables ---------- */

  let dragChipId = null;

  function renderTray() {
    trayChips.innerHTML = "";
    if (!Selection.size) {
      const hint = document.createElement("span");
      hint.className = "tray-hint";
      hint.textContent = "Selecciona PDFs o carpetas de la lista para empezar.";
      trayChips.appendChild(hint);
      return;
    }

    const items = Selection.items();
    items.forEach((item, index) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.draggable = true;
      chip.dataset.id = item.id;

      const order = document.createElement("span");
      order.className = "chip-order";
      order.textContent = String(index + 1);

      const label = document.createElement("span");
      label.className = "chip-label";
      label.textContent = `${item.type === "folder" ? "📁" : "📄"} ${item.name}`;

      const moveWrap = document.createElement("span");
      moveWrap.className = "chip-move";
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.textContent = "▲";
      upBtn.title = "Mover antes en el orden de unión";
      upBtn.disabled = index === 0;
      upBtn.addEventListener("click", () => {
        Selection.move(item.id, -1);
        renderTray();
      });
      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.textContent = "▼";
      downBtn.title = "Mover después en el orden de unión";
      downBtn.disabled = index === items.length - 1;
      downBtn.addEventListener("click", () => {
        Selection.move(item.id, 1);
        renderTray();
      });
      moveWrap.append(upBtn, downBtn);

      const removeBtn = document.createElement("button");
      removeBtn.className = "chip-remove";
      removeBtn.textContent = "×";
      removeBtn.title = "Quitar de la selección";
      removeBtn.addEventListener("click", () => {
        Selection.remove(item.id);
        renderTray();
        renderLedger();
        updateSelectAllLabel();
      });

      chip.append(order, label, moveWrap, removeBtn);

      chip.addEventListener("dragstart", () => {
        dragChipId = item.id;
        chip.classList.add("is-dragging");
      });
      chip.addEventListener("dragend", () => {
        dragChipId = null;
        chip.classList.remove("is-dragging");
      });
      chip.addEventListener("dragover", (e) => {
        e.preventDefault();
        chip.classList.add("is-drag-over");
      });
      chip.addEventListener("dragleave", () => {
        chip.classList.remove("is-drag-over");
      });
      chip.addEventListener("drop", (e) => {
        e.preventDefault();
        chip.classList.remove("is-drag-over");
        if (dragChipId && dragChipId !== item.id) {
          Selection.reorderBefore(dragChipId, item.id);
          renderTray();
        }
      });

      trayChips.appendChild(chip);
    });
  }

  function renderAll() {
    buildRail();
    renderLedger();
    renderTray();
    updateSelectAllLabel();
  }

  /* ---------- nombre de archivo: sanitización/preview en vivo ---------- */

  function updateFilenamePreview() {
    const clean = sanitizeFilenameLive(filenameInput.value);
    filenamePreview.textContent = clean ? `Se guardará como: ${clean}.pdf / .zip (según la acción)` : "";
  }
  filenameInput.addEventListener("input", updateFilenamePreview);

  /* ---------- trabajos en segundo plano + barra de progreso real ---------- */

  async function pollJob(jobId, onProgress) {
    for (;;) {
      const res = await fetch(`/api/jobs/${jobId}`);
      if (res.status === 401) {
        window.location.href = "/";
        throw new Error("No se pudo verificar la sesión.");
      }
      const data = await res.json();
      if (onProgress) onProgress(data);
      if (data.status === "done") return data;
      if (data.status === "error") throw new Error(data.error || "Ocurrió un error en el servidor.");
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  function parseFilenameFromHeader(response, fallback) {
    const disposition = response.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^";]+)"?/);
    return match ? match[1] : fallback;
  }

  async function downloadJobResult(jobId, fallbackName) {
    const response = await fetch(`/api/jobs/${jobId}/download`);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "No se pudo descargar el resultado.");
    }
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
    return filename;
  }

  function setTrayProgress(visible, pct, stage) {
    trayProgress.classList.toggle("is-visible", visible);
    if (visible) {
      trayProgressFill.style.width = `${pct}%`;
      trayProgressPct.textContent = `${pct}%`;
      trayProgressStage.textContent = stage || "Procesando…";
    }
  }

  async function runTrayAction(endpoint, extraBody, fallbackName, button, historyType, historyLabel) {
    if (!Selection.size) {
      showToast("Selecciona al menos un PDF o carpeta primero.", true);
      return;
    }
    const originalLabel = button.innerHTML;
    const wasStamp = button.classList.contains("btn-stamp");
    button.disabled = true;
    button.innerHTML = wasStamp
      ? `<span class="stamp-ring"></span><span class="stamp-label">Preparando…</span>`
      : "Preparando…";
    setTrayProgress(true, 0, "Iniciando…");

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: Selection.ids(),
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

      const { job_id: jobId } = await response.json();
      const finalStatus = await pollJob(jobId, (status) => {
        setTrayProgress(true, status.progress, status.stage);
      });

      const filename = await downloadJobResult(jobId, fallbackName);

      let extraInfo = "";
      if (finalStatus.extra && finalStatus.extra.original_size) {
        const before = finalStatus.extra.original_size;
        const after = finalStatus.extra.compressed_size;
        const pct = before > 0 ? Math.round((1 - after / before) * 100) : 0;
        extraInfo = ` (${formatSize(before)} → ${formatSize(after)}, -${Math.max(pct, 0)}%)`;
        showToast(`Listo${extraInfo}.`);
      } else {
        showToast("Descarga lista.");
      }

      History.add(historyType, filename, historyLabel + extraInfo);
    } catch (err) {
      showToast(err.message || "No se pudo conectar con el servidor.", true);
    } finally {
      button.disabled = false;
      button.innerHTML = originalLabel;
      setTrayProgress(false, 0, "");
    }
  }

  mergeBtn.addEventListener("click", () => {
    runTrayAction(
      "/api/merge",
      {},
      "documento_unido.pdf",
      mergeBtn,
      "merge",
      `${Selection.size} elemento${Selection.size === 1 ? "" : "s"} unidos`
    );
  });

  archiveBtn.addEventListener("click", () => {
    runTrayAction(
      "/api/archive",
      { format: formatSelect.value },
      "certificados.zip",
      archiveBtn,
      "archive",
      `${Selection.size} elemento${Selection.size === 1 ? "" : "s"} comprimidos (${formatSelect.value.toUpperCase()})`
    );
  });

  compressBtn.addEventListener("click", () => {
    runTrayAction(
      "/api/compress",
      { level: compressLevelSelect.value },
      "comprimidos.pdf",
      compressBtn,
      "compress",
      `${Selection.size} PDF${Selection.size === 1 ? "" : "s"} optimizado(s) — nivel ${compressLevelSelect.value === "high" ? "alto" : "estándar"}`
    );
  });

  /* ---------- historial (localStorage, solo informativo) ---------- */

  const History = {
    key: "legajo_history_v1",
    maxEntries: 50,
    icons: { merge: "🧩", archive: "🗜️", compress: "📉", extract: "✂" },
    labels: { merge: "Unión de PDFs", archive: "Comprimido", compress: "Optimización", extract: "Extracción de páginas" },

    load() {
      try {
        const raw = localStorage.getItem(this.key);
        return raw ? JSON.parse(raw) : [];
      } catch (err) {
        return [];
      }
    },
    save(entries) {
      try {
        localStorage.setItem(this.key, JSON.stringify(entries.slice(0, this.maxEntries)));
      } catch (err) {
        // almacenamiento no disponible (modo privado, cuota llena, etc.): se ignora
      }
    },
    add(type, filename, detail) {
      const entries = this.load();
      entries.unshift({ type, filename, detail, date: new Date().toISOString() });
      this.save(entries);
    },
    clear() {
      this.save([]);
      renderHistory();
    },
  };

  function renderHistory() {
    const entries = History.load();
    if (!entries.length) {
      historyBody.innerHTML = `<p class="empty-state">Todavía no hiciste ninguna operación. Cuando unas, comprimas, optimices o extraigas páginas, va a quedar registrado acá.</p>`;
      return;
    }
    historyBody.innerHTML = "";
    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = "history-item";
      const when = new Date(entry.date);
      row.innerHTML = `
        <span class="history-icon">${History.icons[entry.type] || "📄"}</span>
        <span class="history-main">
          <span class="history-title">${escapeHtml(History.labels[entry.type] || entry.type)}</span>
          <span class="history-filename">${escapeHtml(entry.filename || "")}</span>
          ${entry.detail ? `<span class="history-detail">${escapeHtml(entry.detail)}</span>` : ""}
        </span>
        <span class="history-date">${when.toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })}</span>
      `;
      historyBody.appendChild(row);
    }
  }

  function openModal(overlay) {
    overlay.classList.add("is-open");
  }
  function closeModal(overlay) {
    overlay.classList.remove("is-open");
  }

  historyBtn.addEventListener("click", () => {
    renderHistory();
    openModal(historyOverlay);
  });
  historyClose.addEventListener("click", () => closeModal(historyOverlay));
  historyOverlay.addEventListener("click", (e) => {
    if (e.target === historyOverlay) closeModal(historyOverlay);
  });
  historyClearBtn.addEventListener("click", () => {
    History.clear();
  });

  shortcutsBtn.addEventListener("click", () => openModal(shortcutsOverlay));
  shortcutsClose.addEventListener("click", () => closeModal(shortcutsOverlay));
  shortcutsOverlay.addEventListener("click", (e) => {
    if (e.target === shortcutsOverlay) closeModal(shortcutsOverlay);
  });

  /* ---------- atajos de teclado ---------- */

  function isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
  }

  document.addEventListener("keydown", (e) => {
    // Escape cierra cualquier ventana emergente abierta, o limpia la búsqueda.
    if (e.key === "Escape") {
      if (previewOverlay.classList.contains("is-open")) {
        closePreview();
        return;
      }
      if (historyOverlay.classList.contains("is-open")) {
        closeModal(historyOverlay);
        return;
      }
      if (shortcutsOverlay.classList.contains("is-open")) {
        closeModal(shortcutsOverlay);
        return;
      }
      if (document.activeElement === searchInput && searchQuery) {
        searchClearBtn.click();
        return;
      }
      return;
    }

    const anyModalOpen =
      previewOverlay.classList.contains("is-open") ||
      historyOverlay.classList.contains("is-open") ||
      shortcutsOverlay.classList.contains("is-open");

    if (e.key === "/" && !isTypingTarget(e.target)) {
      e.preventDefault();
      searchInput.focus();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !anyModalOpen && e.key.toLowerCase() === "a" && !isTypingTarget(e.target)) {
      e.preventDefault();
      selectAllBtn.click();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !isTypingTarget(e.target)) {
      e.preventDefault();
      mergeBtn.click();
      return;
    }

    if (!isTypingTarget(e.target) && !anyModalOpen) {
      if (e.key.toLowerCase() === "v") {
        setViewMode(viewMode === "list" ? "grid" : "list");
        return;
      }
      if (e.key.toLowerCase() === "h") {
        historyBtn.click();
        return;
      }
    }

    if (e.key === "?" && !isTypingTarget(e.target)) {
      openModal(shortcutsOverlay);
    }
  });

  /* ---------- carga inicial ---------- */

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

import {
  ImportlyClient,
  type EntityInfo,
  type FieldInfo,
  type FieldMapping,
  type ImportProgressEvent,
  type PreviewResult,
} from "./api-client.js";

const styles = `
  :host {
    display: block;
    font-family: system-ui, -apple-system, sans-serif;
    --primary: #2563eb;
    --primary-hover: #1d4ed8;
    --error: #dc2626;
    --success: #16a34a;
    --border: #d1d5db;
    --bg: #f9fafb;
    --bg-surface: #ffffff;
    --text: #111827;
    --text-muted: #6b7280;
  }
  * { box-sizing: border-box; }
  .wizard { max-width: 800px; margin: 0 auto; }
  .steps { display: flex; gap: 4px; margin-bottom: 24px; }
  .step {
    flex: 1; padding: 8px 12px; text-align: center;
    font-size: 13px; font-weight: 500; border-radius: 6px;
    background: var(--bg); color: var(--text-muted);
    border: 1px solid var(--border); transition: all 0.15s;
  }
  .step.active { background: var(--primary); color: #fff; border-color: var(--primary); }
  .step.done { background: var(--success); color: #fff; border-color: var(--success); }
  .panel { background: var(--bg-surface); border: 1px solid var(--border); border-radius: 8px; padding: 20px; }
  label { display: block; font-size: 14px; font-weight: 500; margin-bottom: 6px; color: var(--text); }
  select, textarea, input[type="text"], input[type="file"] {
    width: 100%; padding: 8px 12px; border: 1px solid var(--border); border-radius: 6px;
    font-size: 14px; font-family: inherit; background: var(--bg);
  }
  textarea { font-family: 'SF Mono', 'Fira Code', monospace; min-height: 140px; resize: vertical; }
  .filter-input { min-height: 60px; font-family: 'SF Mono', 'Fira Code', monospace; }
  .actions { display: flex; gap: 8px; margin-top: 16px; justify-content: flex-end; }
  button {
    padding: 8px 20px; border: none; border-radius: 6px; font-size: 14px;
    font-weight: 500; cursor: pointer; transition: background 0.15s;
  }
  .btn-primary { background: var(--primary); color: #fff; }
  .btn-primary:hover { background: var(--primary-hover); }
  .btn-secondary { background: var(--bg); color: var(--text); border: 1px solid var(--border); }
  .btn-primary:disabled, .btn-secondary:disabled { opacity: 0.5; cursor: not-allowed; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--border); }
  th { background: var(--bg); font-weight: 600; }
  .error-item { padding: 6px 10px; font-size: 13px; color: var(--error); border-left: 3px solid var(--error); margin: 4px 0; background: #fef2f2; border-radius: 0 4px 4px 0; }
  .progress-bar { height: 8px; background: var(--bg); border-radius: 4px; overflow: hidden; margin: 12px 0; }
  .progress-fill { height: 100%; background: var(--primary); transition: width 0.3s; border-radius: 4px; }
  .stats { display: flex; gap: 24px; font-size: 14px; margin: 12px 0; }
  .stat-label { color: var(--text-muted); }
  .stat-value { font-weight: 600; }
  .status-badge {
    display: inline-block; padding: 2px 10px; border-radius: 12px; font-size: 12px; font-weight: 600;
  }
  .status-pending { background: #fef3c7; color: #92400e; }
  .status-processing { background: #dbeafe; color: #1e40af; }
  .status-completed { background: #dcfce7; color: #166534; }
  .status-failed { background: #fee2e2; color: #991b1b; }
  .format-badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; background: #e0e7ff; color: #3730a3; margin-left: 8px; }
  .schema-tag { display: inline-block; padding: 1px 6px; border-radius: 3px; font-size: 11px; background: #f3f4f6; color: #6b7280; margin-left: 4px; }
  .mapping-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
  .mapping-row select { flex: 1; }
  .mapping-row .arrow { color: var(--text-muted); font-size: 18px; flex-shrink: 0; }
  .tabs { display: flex; gap: 0; margin-bottom: 12px; border-bottom: 2px solid var(--border); }
  .tab {
    padding: 8px 16px; font-size: 13px; font-weight: 500; cursor: pointer;
    border-bottom: 2px solid transparent; margin-bottom: -2px; color: var(--text-muted);
  }
  .tab.active { color: var(--primary); border-bottom-color: var(--primary); }
  .radio-group { display: flex; gap: 16px; margin: 8px 0 16px; }
  .radio-group label { display: flex; align-items: center; gap: 6px; font-weight: 400; cursor: pointer; }
  .drop-zone {
    border: 2px dashed var(--border); border-radius: 8px; padding: 24px;
    text-align: center; color: var(--text-muted); cursor: pointer;
    transition: border-color 0.15s, background 0.15s; margin-bottom: 12px;
  }
  .drop-zone.over { border-color: var(--primary); background: #eff6ff; }
  .drop-zone input[type="file"] { display: none; }
  .mb-12 { margin-bottom: 12px; }
  .mb-16 { margin-bottom: 16px; }
  .preview-count { font-size: 13px; color: var(--text-muted); margin-bottom: 8px; }
`;

const STEP_LABELS = ["Data", "Entity", "Mapping", "Import"];

export class ImportlyWizard extends HTMLElement {
  private shadow: ShadowRoot;
  private client: ImportlyClient;
  private currentStep = 0;

  // Step 1: Data
  private rawData = "";
  private detectedFormat = "";
  private parsedData: unknown = null;
  private sourceSchema: FieldInfo[] = [];
  private rowCount = 0;
  private dataInputMode: "paste" | "file" = "paste";

  // Step 2: Entity
  private entities: EntityInfo[] = [];
  private selectedEntity = "";
  private operationMode: "create" | "update" = "create";

  // Step 3: Mapping
  private mappings: FieldMapping[] = [];
  private mappingMode: "simple" | "advanced" = "simple";
  private filterExpr = "";

  // Step 4: Import
  private previewResult: PreviewResult | null = null;
  private jobId: string | null = null;
  private eventSource: EventSource | null = null;
  private streamStatus: ImportProgressEvent | null = null;
  private jobErrors: { row: number; error: string }[] = [];

  static get observedAttributes() {
    return ["api-url"];
  }

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.client = new ImportlyClient(this.getAttribute("api-url") || "/api");
  }

  connectedCallback() {
    this.render();
  }

  disconnectedCallback() {
    this.eventSource?.close();
  }

  attributeChangedCallback(name: string, _old: string, val: string) {
    if (name === "api-url") this.client = new ImportlyClient(val);
  }

  private render() {
    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="wizard">
        <div class="steps">${STEP_LABELS.map(
          (l, i) =>
            `<div class="step ${i === this.currentStep ? "active" : i < this.currentStep ? "done" : ""}">${l}</div>`
        ).join("")}</div>
        <div class="panel" id="panel"></div>
      </div>`;
    const panel = this.shadow.getElementById("panel")!;
    switch (this.currentStep) {
      case 0: this.renderDataStep(panel); break;
      case 1: this.renderEntityStep(panel); break;
      case 2: this.renderMappingStep(panel); break;
      case 3: this.renderImportStep(panel); break;
    }
  }

  // ── Step 1: Data Input ─────────────────────────────────

  private renderDataStep(panel: HTMLElement) {
    const formatBadge = this.detectedFormat
      ? `<span class="format-badge">${this.esc(this.detectedFormat.toUpperCase())}</span>`
      : "";
    const schemaTags = this.sourceSchema
      .map((f) => `<span class="schema-tag">${this.esc(f.name)} <small>(${f.field_type})</small></span>`)
      .join(" ");
    const schemaLine = this.sourceSchema.length > 0
      ? `<div class="mb-12"><strong>${this.rowCount} rows</strong> ${formatBadge}<br/><div style="margin-top:6px">${schemaTags}</div></div>`
      : "";

    panel.innerHTML = `
      <div class="tabs">
        <div class="tab ${this.dataInputMode === "paste" ? "active" : ""}" data-mode="paste">Paste Data</div>
        <div class="tab ${this.dataInputMode === "file" ? "active" : ""}" data-mode="file">Upload File</div>
      </div>
      ${this.dataInputMode === "paste" ? `
        <label for="data-input">Paste JSON, CSV, XML, or YAML</label>
        <textarea id="data-input" placeholder='name,email\nAlice,alice@test.com'>${this.esc(this.rawData)}</textarea>
      ` : `
        <div class="drop-zone" id="drop-zone">
          <input type="file" id="file-input" accept=".json,.csv,.xml,.yaml,.yml" />
          <p>Drop file here or <strong>click to browse</strong></p>
          <p style="font-size:12px">JSON, CSV, XML, YAML</p>
        </div>
      `}
      ${schemaLine}
      <div class="actions">
        <button class="btn-primary" id="next-btn" ${this.sourceSchema.length === 0 ? "disabled" : ""}>Next</button>
      </div>`;

    // Tab switching
    panel.querySelectorAll(".tab").forEach((tab) =>
      tab.addEventListener("click", () => {
        this.dataInputMode = (tab as HTMLElement).dataset.mode as "paste" | "file";
        this.render();
      })
    );

    // Paste mode
    const ta = panel.querySelector("#data-input") as HTMLTextAreaElement | null;
    if (ta) {
      ta.addEventListener("input", () => {
        this.rawData = ta.value;
        this.parseInputDebounced();
      });
      // Auto-parse if we already have data
      if (this.rawData && this.sourceSchema.length === 0) this.parseInput();
    }

    // File mode
    const dropZone = panel.querySelector("#drop-zone") as HTMLElement | null;
    const fileInput = panel.querySelector("#file-input") as HTMLInputElement | null;
    if (dropZone && fileInput) {
      dropZone.addEventListener("click", () => fileInput.click());
      dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("over"); });
      dropZone.addEventListener("dragleave", () => dropZone.classList.remove("over"));
      dropZone.addEventListener("drop", (e) => {
        e.preventDefault();
        dropZone.classList.remove("over");
        const file = (e as DragEvent).dataTransfer?.files[0];
        if (file) this.readFile(file);
      });
      fileInput.addEventListener("change", () => {
        if (fileInput.files?.[0]) this.readFile(fileInput.files[0]);
      });
    }

    panel.querySelector("#next-btn")!.addEventListener("click", async () => {
      if (this.sourceSchema.length === 0) return;
      // Fetch entities before going to step 2
      try {
        this.entities = await this.client.getEntities();
        if (this.entities.length > 0 && !this.selectedEntity) {
          this.selectedEntity = this.entities[0].name;
        }
      } catch { /* use cached */ }
      this.currentStep = 1;
      this.render();
    });
  }

  private parseTimer: ReturnType<typeof setTimeout> | null = null;
  private parseInputDebounced() {
    if (this.parseTimer) clearTimeout(this.parseTimer);
    this.parseTimer = setTimeout(() => this.parseInput(), 400);
  }

  private async parseInput() {
    if (!this.rawData.trim()) return;
    try {
      const result = await this.client.parse(this.rawData);
      this.detectedFormat = result.format;
      this.parsedData = result.data;
      this.sourceSchema = result.schema;
      this.rowCount = result.row_count;
      this.render();
    } catch {
      // Wait for more input
    }
  }

  private readFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      this.rawData = reader.result as string;
      this.parseInput();
    };
    reader.readAsText(file);
  }

  // ── Step 2: Entity Selection ───────────────────────────

  private renderEntityStep(panel: HTMLElement) {
    const entityOptions = this.entities
      .map((e) => `<option value="${this.esc(e.name)}" ${e.name === this.selectedEntity ? "selected" : ""}>${this.esc(e.name)}</option>`)
      .join("");

    const selectedFields = this.getSelectedEntity()?.fields || [];
    const fieldsHtml = selectedFields.length > 0
      ? `<table><thead><tr><th>Field</th><th>Type</th><th>Required</th></tr></thead><tbody>${
          selectedFields.map((f) => `<tr><td>${this.esc(f.name)}</td><td>${f.field_type}</td><td>${f.required ? "✓" : ""}</td></tr>`).join("")
        }</tbody></table>`
      : "";

    panel.innerHTML = `
      <label for="entity-select">Entity Type</label>
      <select id="entity-select" class="mb-12">${entityOptions}</select>

      <label>Operation</label>
      <div class="radio-group">
        <label><input type="radio" name="op" value="create" ${this.operationMode === "create" ? "checked" : ""} /> Create new records</label>
        <label><input type="radio" name="op" value="update" ${this.operationMode === "update" ? "checked" : ""} /> Update existing records</label>
      </div>

      ${fieldsHtml}

      <div class="actions">
        <button class="btn-secondary" id="back-btn">Back</button>
        <button class="btn-primary" id="next-btn">Next</button>
      </div>`;

    panel.querySelector("#entity-select")!.addEventListener("change", (e) => {
      this.selectedEntity = (e.target as HTMLSelectElement).value;
      this.mappings = [];
      this.render();
    });
    panel.querySelectorAll('input[name="op"]').forEach((r) =>
      r.addEventListener("change", (e) => {
        this.operationMode = (e.target as HTMLInputElement).value as "create" | "update";
      })
    );
    panel.querySelector("#back-btn")!.addEventListener("click", () => {
      this.currentStep = 0;
      this.render();
    });
    panel.querySelector("#next-btn")!.addEventListener("click", () => {
      this.initMappings();
      this.currentStep = 2;
      this.render();
    });
  }

  private getSelectedEntity(): EntityInfo | undefined {
    return this.entities.find((e) => e.name === this.selectedEntity);
  }

  private initMappings() {
    if (this.mappings.length > 0) return;
    const entity = this.getSelectedEntity();
    if (!entity) return;
    // Auto-map matching field names
    this.mappings = entity.fields.map((ef) => {
      const match = this.sourceSchema.find(
        (sf) => sf.name.toLowerCase() === ef.name.toLowerCase()
      );
      return { source: match?.name || "", target: ef.name };
    });
  }

  // ── Step 3: Field Mapping ──────────────────────────────

  private renderMappingStep(panel: HTMLElement) {
    const entity = this.getSelectedEntity();
    const sourceOptions = this.sourceSchema
      .map((f) => `<option value="${this.esc(f.name)}">${this.esc(f.name)}</option>`)
      .join("");

    let bodyHtml: string;
    if (this.mappingMode === "simple") {
      const rows = this.mappings
        .map(
          (m, i) => `
        <div class="mapping-row" data-idx="${i}">
          <select class="source-select">
            <option value="">— unmapped —</option>
            ${this.sourceSchema
              .map(
                (f) =>
                  `<option value="${this.esc(f.name)}" ${f.name === m.source ? "selected" : ""}>${this.esc(f.name)}</option>`
              )
              .join("")}
          </select>
          <span class="arrow">→</span>
          <select class="target-select" disabled>
            <option value="${this.esc(m.target)}" selected>${this.esc(m.target)}</option>
          </select>
        </div>`
        )
        .join("");

      bodyHtml = `<div id="mapping-rows">${rows}</div>`;
    } else {
      bodyHtml = `
        <label for="filter-input">jaq filter expression</label>
        <textarea id="filter-input" class="filter-input" placeholder='.[] | { name: .fullName, email: .contact.email }'>${this.esc(this.filterExpr)}</textarea>
        <p style="font-size:12px;color:var(--text-muted);margin:6px 0 0">Uses <a href="https://github.com/01mf02/jaq" target="_blank">jaq</a> syntax (jq-compatible).</p>`;
    }

    panel.innerHTML = `
      <div class="tabs">
        <div class="tab ${this.mappingMode === "simple" ? "active" : ""}" data-mode="simple">Simple Mapping</div>
        <div class="tab ${this.mappingMode === "advanced" ? "active" : ""}" data-mode="advanced">Advanced (jaq filter)</div>
      </div>
      ${bodyHtml}
      <div class="actions">
        <button class="btn-secondary" id="back-btn">Back</button>
        <button class="btn-primary" id="preview-btn">Preview & Import</button>
      </div>`;

    // Tab switching
    panel.querySelectorAll(".tab").forEach((tab) =>
      tab.addEventListener("click", async () => {
        const newMode = (tab as HTMLElement).dataset.mode as "simple" | "advanced";
        if (newMode === "advanced" && this.mappingMode === "simple") {
          // Generate filter from current mappings
          const activeMappings = this.mappings.filter((m) => m.source);
          if (activeMappings.length > 0) {
            try {
              this.filterExpr = await this.client.generateFilter(
                activeMappings,
                Array.isArray(this.parsedData)
              );
            } catch { /* keep manual */ }
          }
        }
        this.mappingMode = newMode;
        this.render();
      })
    );

    // Simple mode: source selects
    if (this.mappingMode === "simple") {
      panel.querySelectorAll(".mapping-row").forEach((row) => {
        const idx = parseInt((row as HTMLElement).dataset.idx!, 10);
        row.querySelector(".source-select")!.addEventListener("change", (e) => {
          this.mappings[idx].source = (e.target as HTMLSelectElement).value;
        });
      });
    } else {
      // Advanced mode: filter textarea
      panel.querySelector("#filter-input")?.addEventListener("input", (e) => {
        this.filterExpr = (e.target as HTMLTextAreaElement).value;
      });
    }

    panel.querySelector("#back-btn")!.addEventListener("click", () => {
      this.currentStep = 1;
      this.render();
    });

    panel.querySelector("#preview-btn")!.addEventListener("click", async () => {
      const btn = panel.querySelector("#preview-btn") as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = "Loading...";

      try {
        // Build filter
        let filter: string | null = null;
        if (this.mappingMode === "advanced") {
          filter = this.filterExpr || null;
        } else {
          const activeMappings = this.mappings.filter((m) => m.source);
          if (activeMappings.length > 0) {
            filter = await this.client.generateFilter(
              activeMappings,
              Array.isArray(this.parsedData)
            );
            this.filterExpr = filter;
          }
        }

        // Run preview
        this.previewResult = await this.client.preview({
          data: this.parsedData,
          filter,
          entity: this.selectedEntity,
        });

        this.currentStep = 3;
        this.render();
      } catch (err: unknown) {
        btn.disabled = false;
        btn.textContent = "Preview & Import";
        const msg = err instanceof Error ? err.message : String(err);
        panel.insertAdjacentHTML("beforeend", `<div class="error-item">${this.esc(msg)}</div>`);
      }
    });
  }

  // ── Step 4: Preview + Import ───────────────────────────

  private renderImportStep(panel: HTMLElement) {
    // If import is running or done, show progress
    if (this.streamStatus) {
      this.renderProgress(panel);
      return;
    }

    // Show preview
    const pr = this.previewResult!;
    const cols = pr.preview.length > 0
      ? Object.keys(pr.preview[0] as Record<string, unknown>)
      : [];
    const rows = pr.preview.slice(0, 20) as Record<string, unknown>[];

    let tableHtml = "";
    if (cols.length) {
      tableHtml = `<table>
        <thead><tr>${cols.map((c) => `<th>${this.esc(c)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((r) =>
          `<tr>${cols.map((c) => `<td>${this.esc(String(r[c] ?? ""))}</td>`).join("")}</tr>`
        ).join("")}</tbody>
      </table>`;
      if (pr.preview.length > 20) {
        tableHtml += `<p style="font-size:12px;color:var(--text-muted)">Showing 20 of ${pr.preview.length} rows</p>`;
      }
    } else {
      tableHtml = `<p style="color:var(--text-muted)">No preview data</p>`;
    }

    let errorsHtml = "";
    if (pr.validation_errors.length > 0) {
      errorsHtml = `<div class="mb-12"><strong>Validation warnings:</strong>
        ${pr.validation_errors.slice(0, 10).map((e) =>
          `<div class="error-item">Row ${e.row}: ${this.esc(e.errors.join(", "))}</div>`
        ).join("")}
        ${pr.validation_errors.length > 10 ? `<p style="font-size:12px;color:var(--text-muted)">...and ${pr.validation_errors.length - 10} more</p>` : ""}
      </div>`;
    }

    panel.innerHTML = `
      <div class="preview-count"><strong>${pr.preview.length}</strong> rows will be imported as <strong>${this.esc(this.selectedEntity)}</strong> (${this.operationMode})</div>
      ${errorsHtml}${tableHtml}
      <div class="actions">
        <button class="btn-secondary" id="back-btn">Back</button>
        <button class="btn-primary" id="import-btn">Start Import</button>
      </div>`;

    panel.querySelector("#back-btn")!.addEventListener("click", () => {
      this.currentStep = 2;
      this.render();
    });

    panel.querySelector("#import-btn")!.addEventListener("click", async () => {
      const btn = panel.querySelector("#import-btn") as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = "Starting...";
      try {
        const job = await this.client.createImport({
          entity: this.selectedEntity,
          data: this.parsedData,
          filter: this.filterExpr || null,
        });
        this.jobId = job.job_id;
        await this.client.startImport(this.jobId);

        // Start SSE stream
        this.eventSource = this.client.streamImport(
          this.jobId,
          (evt) => {
            this.streamStatus = evt;
            this.render();
          },
          async () => {
            // Load errors on completion
            if (this.jobId) {
              try {
                this.jobErrors = await this.client.getErrors(this.jobId);
              } catch { /* ignore */ }
              this.render();
            }
          }
        );
        this.streamStatus = {
          status: "processing",
          total: 0,
          processed: 0,
          failed: 0,
          progress: 0,
        };
        this.render();
      } catch (err: unknown) {
        btn.disabled = false;
        btn.textContent = "Start Import";
        const msg = err instanceof Error ? err.message : String(err);
        panel.insertAdjacentHTML("beforeend", `<div class="error-item">${this.esc(msg)}</div>`);
      }
    });
  }

  private renderProgress(panel: HTMLElement) {
    const s = this.streamStatus!;
    const pct = Math.round(s.progress * 100);

    panel.innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
        <span class="status-badge status-${s.status}">${s.status}</span>
        <span style="font-size:14px;color:var(--text-muted)">${pct}%</span>
      </div>
      <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
      <div class="stats">
        <div><span class="stat-label">Total: </span><span class="stat-value">${s.total}</span></div>
        <div><span class="stat-label">Processed: </span><span class="stat-value">${s.processed}</span></div>
        <div><span class="stat-label">Failed: </span><span class="stat-value">${s.failed}</span></div>
      </div>
      ${this.jobErrors.length > 0 ? `
        <div class="mb-12"><strong>Errors:</strong>
          ${this.jobErrors.slice(0, 10).map((e) =>
            `<div class="error-item">Row ${e.row}: ${this.esc(e.error)}</div>`
          ).join("")}
        </div>` : ""}
      ${s.status === "completed" || s.status === "failed" ? `
        <div class="actions"><button class="btn-secondary" id="reset-btn">New Import</button></div>
      ` : ""}`;

    panel.querySelector("#reset-btn")?.addEventListener("click", () => this.reset());
  }

  private reset() {
    this.currentStep = 0;
    this.rawData = "";
    this.detectedFormat = "";
    this.parsedData = null;
    this.sourceSchema = [];
    this.rowCount = 0;
    this.dataInputMode = "paste";
    this.selectedEntity = "";
    this.operationMode = "create";
    this.mappings = [];
    this.mappingMode = "simple";
    this.filterExpr = "";
    this.previewResult = null;
    this.jobId = null;
    this.streamStatus = null;
    this.jobErrors = [];
    this.eventSource?.close();
    this.eventSource = null;
    this.render();
  }

  private esc(s: string): string {
    const el = document.createElement("span");
    el.textContent = s;
    return el.innerHTML;
  }
}

customElements.define("importly-wizard", ImportlyWizard);

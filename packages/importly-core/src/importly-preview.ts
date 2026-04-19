import { ImportlyClient, type PreviewResult } from "./api-client.js";

const styles = `
  :host { display: block; font-family: system-ui, sans-serif; }
  .preview { border: 1px solid #d1d5db; border-radius: 8px; padding: 16px; background: #fff; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid #e5e7eb; }
  th { background: #f9fafb; font-weight: 600; }
  .error { color: #dc2626; font-size: 13px; margin: 4px 0; padding: 4px 8px; background: #fef2f2; border-radius: 4px; }
  .meta { font-size: 13px; color: #6b7280; margin-bottom: 8px; }
`;

export class ImportlyPreview extends HTMLElement {
  private shadow: ShadowRoot;
  private client: ImportlyClient;
  private _data: unknown = null;
  private _filter: string | null = null;
  private _entity: string | null = null;
  private result: PreviewResult | null = null;

  static get observedAttributes() {
    return ["api-url"];
  }

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.client = new ImportlyClient(this.getAttribute("api-url") || "/api");
  }

  attributeChangedCallback(name: string, _old: string, val: string) {
    if (name === "api-url") this.client = new ImportlyClient(val);
  }

  set data(val: unknown) {
    this._data = val;
  }
  set filter(val: string | null) {
    this._filter = val;
  }
  set entity(val: string | null) {
    this._entity = val;
  }

  async refresh() {
    if (this._data == null) return;
    try {
      this.result = await this.client.preview({
        data: this._data,
        filter: this._filter,
        entity: this._entity ?? undefined,
      });
    } catch (err) {
      this.result = { preview: [], validation_errors: [{ row: 0, errors: [String(err)] }] };
    }
    this.render();
  }

  private render() {
    const r = this.result;
    if (!r) {
      this.shadow.innerHTML = `<style>${styles}</style><div class="preview"><p>No data</p></div>`;
      return;
    }

    const cols =
      r.preview.length > 0 ? Object.keys(r.preview[0] as Record<string, unknown>) : [];
    const rows = r.preview.slice(0, 50) as Record<string, unknown>[];

    const table = cols.length
      ? `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
         <tbody>${rows.map((row) => `<tr>${cols.map((c) => `<td>${esc(String(row[c] ?? ""))}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      : `<p>No data</p>`;

    const errors = r.validation_errors
      .map((e) => `<div class="error">Row ${e.row}: ${esc(e.errors.join(", "))}</div>`)
      .join("");

    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="preview">
        <div class="meta">${r.preview.length} rows</div>
        ${errors}${table}
      </div>`;
  }
}

function esc(s: string): string {
  const el = document.createElement("span");
  el.textContent = s;
  return el.innerHTML;
}

customElements.define("importly-preview", ImportlyPreview);

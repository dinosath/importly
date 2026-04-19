import { ImportlyClient, type ImportError } from "./api-client.js";

const styles = `
  :host { display: block; font-family: system-ui, sans-serif; }
  .errors-card { border: 1px solid #d1d5db; border-radius: 8px; padding: 16px; background: #fff; }
  .title { font-size: 14px; font-weight: 600; margin-bottom: 8px; }
  .empty { font-size: 13px; color: #6b7280; }
  .item {
    padding: 6px 10px; font-size: 13px; color: #dc2626;
    border-left: 3px solid #dc2626; margin: 4px 0; background: #fef2f2;
    border-radius: 0 4px 4px 0;
  }
  .row-num { font-weight: 600; }
`;

export class ImportlyErrors extends HTMLElement {
  private shadow: ShadowRoot;
  private client: ImportlyClient;
  private errors: ImportError[] = [];

  static get observedAttributes() {
    return ["api-url", "job-id"];
  }

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.client = new ImportlyClient(this.getAttribute("api-url") || "/api");
  }

  connectedCallback() {
    const id = this.getAttribute("job-id");
    if (id) this.load(id);
  }

  attributeChangedCallback(name: string, _old: string, val: string) {
    if (name === "api-url") this.client = new ImportlyClient(val);
    if (name === "job-id" && val) this.load(val);
  }

  async load(jobId: string) {
    try {
      this.errors = await this.client.getErrors(jobId);
    } catch {
      this.errors = [];
    }
    this.render();
  }

  private render() {
    const items =
      this.errors.length > 0
        ? this.errors
            .map(
              (e) =>
                `<div class="item"><span class="row-num">Row ${e.row}:</span> ${esc(e.error)}</div>`
            )
            .join("")
        : `<div class="empty">No errors</div>`;

    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="errors-card">
        <div class="title">Import Errors (${this.errors.length})</div>
        ${items}
      </div>`;
  }
}

function esc(s: string): string {
  const el = document.createElement("span");
  el.textContent = s;
  return el.innerHTML;
}

customElements.define("importly-errors", ImportlyErrors);

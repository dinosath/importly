import { ImportlyClient, type ImportJobStatus } from "./api-client.js";

const styles = `
  :host { display: block; font-family: system-ui, sans-serif; }
  .status-card { border: 1px solid #d1d5db; border-radius: 8px; padding: 16px; background: #fff; }
  .header { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  .badge {
    display: inline-block; padding: 2px 10px; border-radius: 12px; font-size: 12px; font-weight: 600;
  }
  .pending { background: #fef3c7; color: #92400e; }
  .processing { background: #dbeafe; color: #1e40af; }
  .completed { background: #dcfce7; color: #166534; }
  .failed { background: #fee2e2; color: #991b1b; }
  .bar { height: 8px; background: #f3f4f6; border-radius: 4px; overflow: hidden; }
  .fill { height: 100%; background: #2563eb; transition: width 0.3s; border-radius: 4px; }
  .stats { display: flex; gap: 20px; font-size: 14px; margin-top: 10px; }
  .label { color: #6b7280; }
  .value { font-weight: 600; }
`;

export class ImportlyStatus extends HTMLElement {
  private shadow: ShadowRoot;
  private client: ImportlyClient;
  private jobId: string | null = null;
  private status: ImportJobStatus | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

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
    if (id) this.track(id);
  }

  disconnectedCallback() {
    this.stopPolling();
  }

  attributeChangedCallback(name: string, _old: string, val: string) {
    if (name === "api-url") this.client = new ImportlyClient(val);
    if (name === "job-id" && val) this.track(val);
  }

  track(jobId: string) {
    this.jobId = jobId;
    this.stopPolling();
    this.poll();
    this.timer = setInterval(() => this.poll(), 500);
  }

  private stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async poll() {
    if (!this.jobId) return;
    try {
      this.status = await this.client.getStatus(this.jobId);
      if (this.status.status === "completed" || this.status.status === "failed") {
        this.stopPolling();
        this.dispatchEvent(new CustomEvent("import-done", { detail: this.status }));
      }
      this.render();
    } catch {
      /* transient */
    }
  }

  private render() {
    const s = this.status;
    if (!s) {
      this.shadow.innerHTML = `<style>${styles}</style><div class="status-card">Loading...</div>`;
      return;
    }
    const pct = Math.round(s.progress * 100);
    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="status-card">
        <div class="header">
          <span class="badge ${s.status}">${s.status}</span>
          <span style="font-size:14px;color:#6b7280">${pct}%</span>
        </div>
        <div class="bar"><div class="fill" style="width:${pct}%"></div></div>
        <div class="stats">
          <div><span class="label">Total </span><span class="value">${s.stats.total}</span></div>
          <div><span class="label">OK </span><span class="value">${s.stats.processed}</span></div>
          <div><span class="label">Failed </span><span class="value">${s.stats.failed}</span></div>
        </div>
      </div>`;
  }
}

customElements.define("importly-status", ImportlyStatus);

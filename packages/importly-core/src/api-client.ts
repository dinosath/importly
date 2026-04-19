export interface ImportJob {
  job_id: string;
  status: string;
}

export interface ImportJobStatus {
  id: string;
  entity: string;
  status: string;
  progress: number;
  stats: { total: number; processed: number; failed: number };
  created_at: string;
}

export interface ImportError {
  row: number;
  error: string;
}

export interface PreviewResult {
  preview: unknown[];
  validation_errors: { row: number; errors: string[] }[];
}

export interface FieldInfo {
  name: string;
  field_type: string;
  sample: string | null;
}

export interface ParseResult {
  format: string;
  data: unknown;
  schema: FieldInfo[];
  row_count: number;
}

export interface EntityInfo {
  name: string;
  fields: { name: string; field_type: string; required: boolean }[];
}

export interface FieldMapping {
  source: string;
  target: string;
}

export interface ImportProgressEvent {
  status: string;
  total: number;
  processed: number;
  failed: number;
  progress: number;
}

export class ImportlyClient {
  constructor(private baseUrl: string = "/api") {}

  async parse(data: string, format?: string): Promise<ParseResult> {
    const res = await fetch(`${this.baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data, format: format || null }),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async getEntities(): Promise<EntityInfo[]> {
    const res = await fetch(`${this.baseUrl}/entities`);
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async generateFilter(
    mappings: FieldMapping[],
    isArray: boolean
  ): Promise<string> {
    const res = await fetch(`${this.baseUrl}/generate-filter`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mappings, is_array: isArray }),
    });
    if (!res.ok) throw new Error(await res.text());
    const body = await res.json();
    return body.filter;
  }

  async createImport(body: {
    entity: string;
    data?: unknown;
    filter?: string | null;
    source_type?: string;
    options?: { dry_run?: boolean; batch_size?: number };
  }): Promise<ImportJob> {
    const res = await fetch(`${this.baseUrl}/imports`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async uploadFile(jobId: string, file: File): Promise<void> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${this.baseUrl}/imports/${jobId}/upload`, {
      method: "POST",
      body: form,
    });
    if (!res.ok) throw new Error(await res.text());
  }

  async startImport(
    jobId: string,
    filter?: string | null
  ): Promise<{ status: string }> {
    const res = await fetch(`${this.baseUrl}/imports/${jobId}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filter }),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async getStatus(jobId: string): Promise<ImportJobStatus> {
    const res = await fetch(`${this.baseUrl}/imports/${jobId}`);
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async getErrors(jobId: string): Promise<ImportError[]> {
    const res = await fetch(`${this.baseUrl}/imports/${jobId}/errors`);
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async preview(body: {
    data: unknown;
    filter?: string | null;
    entity?: string;
  }): Promise<PreviewResult> {
    const res = await fetch(`${this.baseUrl}/imports/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  streamImport(
    jobId: string,
    onEvent: (evt: ImportProgressEvent) => void,
    onDone: () => void
  ): EventSource {
    const es = new EventSource(
      `${this.baseUrl}/imports/${jobId}/stream`
    );
    es.onmessage = (e) => {
      const data: ImportProgressEvent = JSON.parse(e.data);
      onEvent(data);
      if (data.status === "completed" || data.status === "failed") {
        es.close();
        onDone();
      }
    };
    es.onerror = () => {
      es.close();
      onDone();
    };
    return es;
  }
}

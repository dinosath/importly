import { test, expect } from "@playwright/test";

const API = "http://localhost:3001/api";

// ────────────────────────────────────────────
// Parse API tests
// ────────────────────────────────────────────

test.describe("Parse API", () => {
  test("POST /parse detects JSON and extracts schema", async ({ request }) => {
    const res = await request.post(`${API}/parse`, {
      data: {
        data: JSON.stringify([
          { name: "Alice", email: "alice@test.com", age: 30 },
          { name: "Bob", email: "bob@test.com", age: 25 },
        ]),
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.format).toBe("json");
    expect(body.row_count).toBe(2);
    expect(body.schema.length).toBeGreaterThanOrEqual(3);
    expect(body.schema.map((f: { name: string }) => f.name)).toContain("name");
    expect(body.schema.map((f: { name: string }) => f.name)).toContain("email");
  });

  test("POST /parse detects CSV and parses to JSON", async ({ request }) => {
    const res = await request.post(`${API}/parse`, {
      data: { data: "name,email\nAlice,alice@test.com\nBob,bob@test.com" },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.format).toBe("csv");
    expect(body.row_count).toBe(2);
    expect(body.data[0].name).toBe("Alice");
  });

  test("POST /parse detects YAML", async ({ request }) => {
    const res = await request.post(`${API}/parse`, {
      data: { data: "- name: Alice\n  email: a@b.com\n- name: Bob\n  email: b@b.com" },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.format).toBe("yaml");
    expect(body.row_count).toBe(2);
  });

  test("POST /parse detects XML", async ({ request }) => {
    const res = await request.post(`${API}/parse`, {
      data: {
        data: "<root><item><name>Alice</name><email>a@b.com</email></item></root>",
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.format).toBe("xml");
    expect(body.row_count).toBe(1);
  });
});

// ────────────────────────────────────────────
// Entities API
// ────────────────────────────────────────────

test.describe("Entities API", () => {
  test("GET /entities returns available entities with fields", async ({
    request,
  }) => {
    const res = await request.get(`${API}/entities`);
    expect(res.ok()).toBeTruthy();
    const entities = await res.json();
    expect(entities.length).toBeGreaterThan(0);
    const customer = entities.find(
      (e: { name: string }) => e.name === "Customer"
    );
    expect(customer).toBeTruthy();
    expect(customer.fields.map((f: { name: string }) => f.name)).toContain(
      "name"
    );
    expect(customer.fields.map((f: { name: string }) => f.name)).toContain(
      "email"
    );
  });
});

// ────────────────────────────────────────────
// Generate Filter API
// ────────────────────────────────────────────

test.describe("Generate Filter API", () => {
  test("POST /generate-filter creates jaq filter from mappings", async ({
    request,
  }) => {
    const res = await request.post(`${API}/generate-filter`, {
      data: {
        mappings: [
          { source: "fullName", target: "name" },
          { source: "contact.email", target: "email" },
        ],
        is_array: true,
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.filter).toContain(".fullName");
    expect(body.filter).toContain(".contact.email");
    expect(body.filter).toContain(".[]");
  });
});

// ────────────────────────────────────────────
// Import API (existing tests, updated)
// ────────────────────────────────────────────

test.describe("Import API", () => {
  test("POST /imports/preview applies jaq filter and validates", async ({
    request,
  }) => {
    const res = await request.post(`${API}/imports/preview`, {
      data: {
        data: {
          customers: [
            { fullName: "Alice", contact: { email: "alice@test.com" } },
            { fullName: "Bob", contact: { email: "bob@test.com" } },
          ],
        },
        filter: ".customers[] | { name: .fullName, email: .contact.email }",
        entity: "Customer",
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.preview).toHaveLength(2);
    expect(body.preview[0]).toEqual({
      name: "Alice",
      email: "alice@test.com",
    });
    expect(body.validation_errors).toHaveLength(0);
  });

  test("POST /imports/preview returns validation errors for bad data", async ({
    request,
  }) => {
    const res = await request.post(`${API}/imports/preview`, {
      data: {
        data: [{ name: "", email: "not-an-email" }],
        entity: "Customer",
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.validation_errors.length).toBeGreaterThan(0);
  });

  test("full import lifecycle: create → start → poll → complete", async ({
    request,
  }) => {
    const createRes = await request.post(`${API}/imports`, {
      data: {
        entity: "Customer",
        data: [
          { name: "Charlie", email: "charlie@test.com" },
          { name: "Diana", email: "diana@test.com" },
        ],
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const { job_id } = await createRes.json();
    expect(job_id).toBeTruthy();

    const startRes = await request.post(`${API}/imports/${job_id}/start`, {
      data: {},
    });
    expect(startRes.ok()).toBeTruthy();

    let status = "processing";
    let body: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const pollRes = await request.get(`${API}/imports/${job_id}`);
      body = await pollRes.json();
      status = body.status as string;
      if (status === "completed" || status === "failed") break;
    }
    expect(status).toBe("completed");
    const stats = body.stats as {
      total: number;
      processed: number;
      failed: number;
    };
    expect(stats.total).toBe(2);
    expect(stats.processed).toBe(2);
    expect(stats.failed).toBe(0);

    const errRes = await request.get(`${API}/imports/${job_id}/errors`);
    const errors = await errRes.json();
    expect(errors).toHaveLength(0);
  });

  test("import with filter transforms data before persisting", async ({
    request,
  }) => {
    const createRes = await request.post(`${API}/imports`, {
      data: {
        entity: "Customer",
        data: {
          people: [
            { fullName: "Eve", contactEmail: "eve@test.com" },
            { fullName: "Frank", contactEmail: "frank@test.com" },
          ],
        },
        filter: ".people[] | { name: .fullName, email: .contactEmail }",
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const { job_id } = await createRes.json();

    await request.post(`${API}/imports/${job_id}/start`, { data: {} });

    let status = "processing";
    let body: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const pollRes = await request.get(`${API}/imports/${job_id}`);
      body = await pollRes.json();
      status = body.status as string;
      if (status === "completed" || status === "failed") break;
    }
    expect(status).toBe("completed");
    const stats = body.stats as {
      total: number;
      processed: number;
      failed: number;
    };
    expect(stats.processed).toBe(2);
  });

  test("import with validation errors records failed rows", async ({
    request,
  }) => {
    const createRes = await request.post(`${API}/imports`, {
      data: {
        entity: "Customer",
        data: [
          { name: "Good", email: "good@test.com" },
          { name: "", email: "bad" },
          { name: "Also Good", email: "also@test.com" },
        ],
      },
    });
    const { job_id } = await createRes.json();
    await request.post(`${API}/imports/${job_id}/start`, { data: {} });

    let status = "processing";
    let body: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const pollRes = await request.get(`${API}/imports/${job_id}`);
      body = await pollRes.json();
      status = body.status as string;
      if (status === "completed" || status === "failed") break;
    }
    expect(status).toBe("completed");
    const stats = body.stats as {
      total: number;
      processed: number;
      failed: number;
    };
    expect(stats.total).toBe(3);
    expect(stats.failed).toBe(1);

    const errRes = await request.get(`${API}/imports/${job_id}/errors`);
    const errors = await errRes.json();
    expect(errors).toHaveLength(1);
    expect(errors[0].row).toBe(1);
  });
});

// ────────────────────────────────────────────
// SSE Streaming
// ────────────────────────────────────────────

test.describe("SSE Streaming", () => {
  test("GET /imports/:id/stream returns SSE events for import progress", async ({
    request,
  }) => {
    // Create and start a job
    const createRes = await request.post(`${API}/imports`, {
      data: {
        entity: "Customer",
        data: [
          { name: "SSE1", email: "sse1@test.com" },
          { name: "SSE2", email: "sse2@test.com" },
        ],
      },
    });
    const { job_id } = await createRes.json();
    await request.post(`${API}/imports/${job_id}/start`, { data: {} });

    // Read SSE stream
    const streamRes = await request.get(`${API}/imports/${job_id}/stream`);
    expect(streamRes.ok()).toBeTruthy();
    const text = await streamRes.text();
    // SSE events have "data:" prefix
    expect(text).toContain("data:");
    // Should contain a completed or processing event
    expect(text).toMatch(/"status"\s*:\s*"(completed|processing)"/);
  });
});

// ────────────────────────────────────────────
// UI integration tests (Web Components)
// ────────────────────────────────────────────

test.describe("Import Wizard UI", () => {
  test("wizard walks through full import flow with CSV", async ({ page }) => {
    await page.goto("/");

    const wizard = page.locator("importly-wizard");
    await expect(wizard).toBeVisible();

    // Step 1: Paste CSV data
    const dataInput = wizard.locator("textarea#data-input");
    await dataInput.fill(
      "name,email\nUITest1,ui1@test.com\nUITest2,ui2@test.com"
    );

    // Wait for auto-parse to detect CSV
    await expect(wizard.locator(".format-badge")).toBeVisible({
      timeout: 10_000,
    });
    await expect(wizard.locator(".format-badge")).toContainText("CSV");
    await wizard.locator("#next-btn").click();

    // Step 2: Entity selection (Customer should be pre-selected)
    await expect(wizard.locator("#entity-select")).toBeVisible();
    await wizard.locator("#next-btn").click();

    // Step 3: Mapping (should auto-map name→name, email→email)
    await expect(wizard.locator(".mapping-row")).toHaveCount(3, {
      timeout: 5_000,
    });
    await wizard.locator("#preview-btn").click();

    // Step 4: Preview table then import
    await expect(wizard.locator("table")).toBeVisible({ timeout: 10_000 });
    await wizard.locator("#import-btn").click();

    // Wait for completion via SSE
    await expect(wizard.locator(".status-completed")).toBeVisible({
      timeout: 30_000,
    });
  });

  test("wizard works with JSON paste", async ({ page }) => {
    await page.goto("/");

    const wizard = page.locator("importly-wizard");

    const dataInput = wizard.locator("textarea#data-input");
    await dataInput.fill(
      JSON.stringify([
        { name: "JSONTest1", email: "json1@test.com" },
        { name: "JSONTest2", email: "json2@test.com" },
      ])
    );

    await expect(wizard.locator(".format-badge")).toBeVisible({
      timeout: 10_000,
    });
    await expect(wizard.locator(".format-badge")).toContainText("JSON");
    await wizard.locator("#next-btn").click();

    // Entity step
    await wizard.locator("#next-btn").click();

    // Mapping step — go straight to preview
    await wizard.locator("#preview-btn").click();

    // Preview
    await expect(wizard.locator("table")).toBeVisible({ timeout: 10_000 });
    await wizard.locator("#import-btn").click();

    await expect(wizard.locator(".status-completed")).toBeVisible({
      timeout: 30_000,
    });
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { PreviewWranglerConfig } from "../../scripts/configure-preview-d1.mjs";

import {
  addPreviewD1Binding,
  PREVIEW_DATABASE_ID,
  PREVIEW_DATABASE_NAME,
  PREVIEW_WORKER_NAME,
  PREVIEW_LIMITER_NAMESPACE,
} from "../../scripts/configure-preview-d1.mjs";

const roots: string[] = [];
const migrations = [
  "group05/0005_memory_foundation.sql",
  "group06/0001_manager_core.sql",
  "group06/0002_task_retry_budget.sql",
  "group06/0003_task_queue_leases.sql",
  "group06/0004_devpilot_approvals.sql",
  "group06/0005_devpilot_durable_runs.sql",
];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doot-preview-config-"));
  roots.push(root);
  const configDir = path.join(root, ".output", "server");
  fs.mkdirSync(configDir, { recursive: true });

  for (const file of migrations) {
    const target = path.join(root, "migrations", file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "SELECT 1;");
  }

  return { root, configPath: path.join(configDir, "wrangler.json") };
}

function validConfig(): PreviewWranglerConfig {
  return {
    name: "generated-worker",
    ratelimits: [{
      name: "CHAT_RATE_LIMITER",
      namespace_id: "68427193",
      simple: { limit: 30, period: 60 },
    }],
    previews: {
      vars: {
        DEVPILOT_ENABLED: "false",
        GITHUB_REPOSITORY_ALLOWLIST: "nonstoppp125-boop/bot-banter-room",
      },
      ratelimits: [{
        name: "CHAT_RATE_LIMITER",
        namespace_id: PREVIEW_LIMITER_NAMESPACE,
        simple: { limit: 30, period: 60 },
      }],
    },
  };
}

function configure(root: string, configPath: string, config: PreviewWranglerConfig = validConfig()) {
  return addPreviewD1Binding(config, {
    configPath,
    databaseName: PREVIEW_DATABASE_NAME,
    databaseId: PREVIEW_DATABASE_ID,
    projectRoot: root,
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Preview D1 config preparation", () => {
  it("pins the exact Preview Worker and Preview D1 identity", () => {
    const { root, configPath } = fixture();
    const result = configure(root, configPath);

    expect(result.name).toBe(PREVIEW_WORKER_NAME);
    expect(result.d1_databases).toEqual([expect.objectContaining({
      binding: "ACTION_DB",
      database_name: PREVIEW_DATABASE_NAME,
      database_id: PREVIEW_DATABASE_ID,
      migrations_dir: "../../migrations",
      migrations_pattern: "../../migrations/*/*.sql",
    })]);
    expect(result.ratelimits).toHaveLength(1);
    expect(result.ratelimits![0]!.namespace_id).toBe(PREVIEW_LIMITER_NAMESPACE);
    expect(result.vars).toMatchObject({
      DEVPILOT_ENABLED: "false",
      GITHUB_REPOSITORY_ALLOWLIST: "nonstoppp125-boop/bot-banter-room",
    });
    expect(result.previews!.ratelimits![0]!.namespace_id).toBe(PREVIEW_LIMITER_NAMESPACE);
  });

  it("blocks any unrelated D1 binding to prevent production database leakage", () => {
    const { root, configPath } = fixture();
    const config = {
      ...validConfig(),
      d1_databases: [
        { binding: "OTHER_DB", database_name: "other", database_id: "other-id" },
        { binding: "ACTION_DB", database_name: "old", database_id: "old-id" },
      ],
    };

    expect(() => configure(root, configPath, config))
      .toThrow("Unexpected D1 binding");
  });

  it("rejects any database name or ID other than the verified Preview identity", () => {
    const { root, configPath } = fixture();

    expect(() => addPreviewD1Binding(validConfig(), {
      configPath,
      databaseName: "doot-production-db",
      databaseId: PREVIEW_DATABASE_ID,
      projectRoot: root,
    })).toThrow("database name mismatch");

    expect(() => addPreviewD1Binding(validConfig(), {
      configPath,
      databaseName: PREVIEW_DATABASE_NAME,
      databaseId: "3d302f90-4a16-4d12-89f9-4c9b691a7a40",
      projectRoot: root,
    })).toThrow("database ID mismatch");
  });

  it("rejects Preview config unless DevPilot is explicitly disabled", () => {
    const { root, configPath } = fixture();
    const config = validConfig();
    config.previews!.vars!["DEVPILOT_ENABLED"] = "true";

    expect(() => configure(root, configPath, config)).toThrow("safety variables");
  });

  it("rejects missing or incorrect Preview limiter configuration", () => {
    const { root, configPath } = fixture();
    const config = validConfig();
    config.previews!.ratelimits![0]!.namespace_id = "68427193";

    expect(() => configure(root, configPath, config)).toThrow("Preview limiter");
  });

  it("rejects unexpected or missing migrations", () => {
    const { root, configPath } = fixture();
    fs.writeFileSync(path.join(root, "migrations/group06/0006_unreviewed.sql"), "SELECT 1;");

    expect(() => configure(root, configPath)).toThrow("migration set");
  });

  it("keeps required runtime secrets and cron configuration", () => {
    const { root, configPath } = fixture();
    const result = configure(root, configPath);

    expect(result.secrets.required).toEqual(expect.arrayContaining([
      "GROQ_API_KEY",
      "LIZA_AUTH_EMAIL",
      "LIZA_AUTH_PASSWORD_HASH",
    ]));
    expect(result.triggers.crons).toContain("* * * * *");
  });
  it("requires remote Preview migration and schema verification before deployment", () => {
    const workflow = fs.readFileSync(
      path.resolve(process.cwd(), ".github/workflows/deploy-preview.yml"),
      "utf8",
    );
    expect(workflow).toContain("Verify applied Preview migrations");
    expect(workflow).toContain("Verify Preview D1 schema and foreign keys");
    expect(workflow).toContain("pragma_foreign_key_check");
    expect(workflow).toContain("PREVIEW_SCHEMA_OK");
    expect(workflow.indexOf("Verify Preview D1 schema and foreign keys"))
      .toBeLessThan(workflow.indexOf("Deploy Preview Worker"));
  });

  it("validates and injects all required Preview Worker secrets in the initial deployment", () => {
    const workflow = fs.readFileSync(
      path.resolve(process.cwd(), ".github/workflows/deploy-preview.yml"),
      "utf8",
    );
    for (const secret of ["GROQ_API_KEY", "LIZA_AUTH_EMAIL", "LIZA_AUTH_PASSWORD_HASH"]) {
      expect(workflow).toContain(`secrets.${secret}`);
      expect(workflow).toContain("--secrets-file");
    }
    expect(workflow).toContain("hash_pattern=");
    const secretsFile = workflow.indexOf("preview-worker-secrets.json");
    const deploy = workflow.indexOf("wrangler@4.162.0 deploy");
    expect(secretsFile).toBeGreaterThanOrEqual(0);
    expect(deploy).toBeGreaterThan(secretsFile);
  });

});

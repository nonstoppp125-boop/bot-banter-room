import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PREVIEW_DATABASE_NAME = "bot-banter-room-preview-db";
export const PREVIEW_DATABASE_ID = "deac3dfd-3cab-4bae-8ee6-0a5c0774b73a";
export const PREVIEW_WORKER_NAME = "bot-banter-room-preview";
export const PREVIEW_LIMITER_NAMESPACE = "68427194";

const EXPECTED_MIGRATIONS = [
  "group05/0005_memory_foundation.sql",
  "group06/0001_manager_core.sql",
  "group06/0002_task_retry_budget.sql",
  "group06/0003_task_queue_leases.sql",
  "group06/0004_devpilot_approvals.sql",
  "group06/0005_devpilot_durable_runs.sql",
];

export function addPreviewD1Binding(config, {
  configPath,
  databaseName,
  databaseId,
  projectRoot = process.cwd(),
}) {
  if (databaseName !== PREVIEW_DATABASE_NAME) {
    throw new Error("Preview database name mismatch; deployment blocked.");
  }
  if (databaseId !== PREVIEW_DATABASE_ID) {
    throw new Error("Preview database ID mismatch; deployment blocked.");
  }
  if (!configPath) throw new Error("Generated Wrangler config path is required.");

  const root = path.resolve(projectRoot);
  const migrationsPath = path.join(root, "migrations");
  if (!fs.existsSync(migrationsPath)) {
    throw new Error("Preview migrations directory is missing.");
  }

  const actual = fs.readdirSync(migrationsPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => fs.readdirSync(path.join(migrationsPath, entry.name))
      .filter((file) => file.endsWith(".sql"))
      .map((file) => `${entry.name}/${file}`))
    .sort();

  if (JSON.stringify(actual) !== JSON.stringify(EXPECTED_MIGRATIONS)) {
    throw new Error("Preview migration set differs from the reviewed Group 05/06 sequence.");
  }

  const limiters = config.ratelimits ?? [];
  const previewLimiters = config.previews?.ratelimits ?? [];
  const validLimiter = (items, namespace) =>
    Array.isArray(items) &&
    items.length === 1 &&
    items[0].name === "CHAT_RATE_LIMITER" &&
    items[0].namespace_id === namespace &&
    items[0].simple?.limit === 30 &&
    items[0].simple?.period === 60;

  if (!validLimiter(limiters, "68427193")) {
    throw new Error("Production limiter configuration is invalid; Preview blocked.");
  }
  if (!validLimiter(previewLimiters, PREVIEW_LIMITER_NAMESPACE)) {
    throw new Error("Preview limiter configuration is invalid; Preview blocked.");
  }

  const previewVars = config.previews?.vars ?? {};
  if (previewVars.DEVPILOT_ENABLED !== "false" ||
      previewVars.GITHUB_REPOSITORY_ALLOWLIST !== "nonstoppp125-boop/bot-banter-room") {
    throw new Error("Preview DevPilot safety variables are invalid; deployment blocked.");
  }

  const migrationsDir = path.relative(
    path.dirname(path.resolve(configPath)),
    migrationsPath,
  ).split(path.sep).join("/");

  const existingBindings = config.d1_databases ?? [];
  if (!Array.isArray(existingBindings) ||
      existingBindings.some((binding) => binding?.binding !== "ACTION_DB")) {
    throw new Error("Unexpected D1 binding detected; Preview deployment blocked.");
  }
  const bindings = existingBindings.filter((binding) => binding.binding !== "ACTION_DB");

  bindings.push({
    binding: "ACTION_DB",
    database_name: PREVIEW_DATABASE_NAME,
    database_id: PREVIEW_DATABASE_ID,
    migrations_dir: migrationsDir,
    migrations_pattern: `${migrationsDir}/*/*.sql`,
  });

  const required = new Set(config.secrets?.required ?? []);
  for (const secret of [
    "GROQ_API_KEY",
    "LIZA_AUTH_EMAIL",
    "LIZA_AUTH_PASSWORD_HASH",
  ]) required.add(secret);

  return {
    ...config,
    name: PREVIEW_WORKER_NAME,
    vars: {
      ...(config.vars ?? {}),
      DEVPILOT_ENABLED: "false",
      GITHUB_REPOSITORY_ALLOWLIST: "nonstoppp125-boop/bot-banter-room",
    },
    d1_databases: bindings,
    ratelimits: previewLimiters,
    triggers: {
      ...(config.triggers ?? {}),
      crons: [...new Set([...(config.triggers?.crons ?? []), "* * * * *"])],
    },
    secrets: { ...(config.secrets ?? {}), required: [...required] },
  };
}

async function main() {
  const configPath = process.argv[2];
  if (!configPath) {
    throw new Error("Usage: node scripts/configure-preview-d1.mjs <generated-wrangler-config>");
  }

  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const result = addPreviewD1Binding(config, {
    configPath,
    databaseName: process.env.CLOUDFLARE_D1_DATABASE_NAME,
    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
  });

  fs.writeFileSync(configPath, JSON.stringify(result, null, 2) + "\n");
  console.log("Validated isolated Preview Worker, D1, limiter and migration set.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Preview configuration failed.");
    process.exitCode = 1;
  });
}

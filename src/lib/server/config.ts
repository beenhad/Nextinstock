import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import { config as loadDotenv, parse } from "dotenv";
import type { EbayWriteMode, SystemStatus, DiscordAlerts } from "@/lib/types";

loadDotenv({
  path: path.join(process.cwd(), ".env.local"),
  override: false,
  quiet: true,
});

export function dataDirectory(): string {
  const configured = process.env.NEXTINSTOCK_DATA_DIR?.trim();
  const directory =
    configured ||
    (process.env.VERCEL ? path.join("/tmp", "nextinstock") : path.join(process.cwd(), ".nextinstock"));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export function imageDirectory(): string {
  const directory = path.join(dataDirectory(), "images");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

function secretsPath(): string {
  return path.join(dataDirectory(), "secrets.json");
}

interface LocalSecrets {
  ebayRefreshToken?: string;
  ebayGrantedScopes?: string[];
  discordWebhookUrl?: string;
  discordAlerts?: Partial<DiscordAlerts>;
  updatedAt?: string;
}

function readLocalSecrets(): LocalSecrets {
  try {
    return JSON.parse(readFileSync(secretsPath(), "utf8")) as LocalSecrets;
  } catch {
    return {};
  }
}

export function saveLocalEbayGrant(refreshToken: string, scopes: string[]) {
  const payload: LocalSecrets = {
    ...readLocalSecrets(),
    ebayRefreshToken: refreshToken,
    ebayGrantedScopes: scopes,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(secretsPath(), JSON.stringify(payload, null, 2), { mode: 0o600 });
  chmodSync(secretsPath(), 0o600);
}

export function discordWebhookUrl(): string | null {
  return readLocalSecrets().discordWebhookUrl?.trim() || null;
}

export function discordAlerts(): DiscordAlerts {
  const saved = readLocalSecrets().discordAlerts ?? {};
  return { sales: saved.sales !== false, restocks: saved.restocks !== false, needsYou: saved.needsYou !== false };
}

export function saveDiscordAlerts(alerts: Partial<DiscordAlerts>) {
  const payload = readLocalSecrets();
  const next = { ...discordAlerts(), ...alerts };
  payload.discordAlerts = { sales: Boolean(next.sales), restocks: Boolean(next.restocks), needsYou: Boolean(next.needsYou) };
  payload.updatedAt = new Date().toISOString();
  writeFileSync(secretsPath(), JSON.stringify(payload, null, 2), { mode: 0o600 });
  chmodSync(secretsPath(), 0o600);
}

export function publicAppUrl(): string {
  return (process.env.NEXTINSTOCK_PUBLIC_URL?.trim() || "http://127.0.0.1:3000").replace(/\/$/, "");
}

export function saveDiscordWebhookUrl(url: string | null) {
  const payload = readLocalSecrets();
  if (url) payload.discordWebhookUrl = url;
  else delete payload.discordWebhookUrl;
  payload.updatedAt = new Date().toISOString();
  writeFileSync(secretsPath(), JSON.stringify(payload, null, 2), { mode: 0o600 });
  chmodSync(secretsPath(), 0o600);
}

export function ebayCredentials() {
  // Preserve explicitly configured installations that predate the standalone credential flow.
  const legacyFile = process.env.SELLERMAID_ENV_FILE?.trim();
  if (legacyFile && existsSync(legacyFile)) {
    const legacy = parse(readFileSync(legacyFile));
    for (const key of ["EBAY_APP_ID", "EBAY_CERT_ID", "EBAY_REDIRECT_RU_NAME", "EBAY_REFRESH_TOKEN"]) {
      if (!process.env[key] && legacy[key]) process.env[key] = legacy[key];
    }
  }
  const local = readLocalSecrets();
  const appId = process.env.EBAY_APP_ID?.trim() ?? "";
  const certId = process.env.EBAY_CERT_ID?.trim() ?? "";
  const ruName = process.env.EBAY_REDIRECT_RU_NAME?.trim() ?? "";
  const refreshToken = local.ebayRefreshToken?.trim() || process.env.EBAY_REFRESH_TOKEN?.trim() || "";
  const source = local.ebayRefreshToken
    ? "nextinstock"
    : refreshToken
      ? legacyFile ? "sellermaid" : "environment"
      : "missing";

  return {
    appId,
    certId,
    ruName,
    refreshToken,
    grantedScopes: local.ebayGrantedScopes ?? [],
    source: source as "nextinstock" | "sellermaid" | "environment" | "missing",
  };
}

export function ebayWriteMode(): EbayWriteMode {
  return process.env.NEXTINSTOCK_EBAY_WRITE_MODE === "live" ? "live" : "dry-run";
}

export function pollSeconds(): number {
  const configured = Number(process.env.NEXTINSTOCK_POLL_SECONDS ?? 30);
  return Number.isFinite(configured) ? Math.max(15, Math.min(3600, Math.trunc(configured))) : 30;
}

export const MIN_RESTOCK_DELAY_SECONDS = 15;
export const MAX_RESTOCK_DELAY_SECONDS = 7 * 24 * 60 * 60;

export function clampRestockDelay(value: number): number {
  return Math.max(MIN_RESTOCK_DELAY_SECONDS, Math.min(MAX_RESTOCK_DELAY_SECONDS, Math.trunc(value)));
}

export function restockDelaySeconds(taskDelay?: number | null): number {
  if (typeof taskDelay === "number" && Number.isFinite(taskDelay)) return clampRestockDelay(taskDelay);
  const configured = Number(process.env.NEXTINSTOCK_RESTOCK_DELAY_SECONDS ?? 60);
  return Number.isFinite(configured) ? Math.max(15, Math.min(900, Math.trunc(configured))) : 60;
}

export function defaultItemId(): string {
  return process.env.NEXTINSTOCK_ITEM_ID?.trim() || "";
}

export function systemStatus(): SystemStatus {
  const credentials = ebayCredentials();
  const ebayConfigured = Boolean(credentials.appId && credentials.certId && credentials.refreshToken);
  const requiredWriteScope = "https://api.ebay.com/oauth/api_scope/sell.inventory";
  const hasLocalWriteGrant =
    credentials.source === "nextinstock" && credentials.grantedScopes.includes(requiredWriteScope);
  const writeMode = ebayWriteMode();
  const persistentStorage = !process.env.VERCEL;
  let liveWritesBlocker: string | null = null;
  if (writeMode !== "live") {
    liveWritesBlocker = "Write mode is dry-run.";
  } else if (!persistentStorage) {
    liveWritesBlocker = "Live restocking needs persistent storage and a hosted worker.";
  } else if (!ebayConfigured) {
    liveWritesBlocker = "Configure eBay developer credentials before enabling live restocks.";
  } else if (!hasLocalWriteGrant) {
    liveWritesBlocker = "Reconnect eBay in Nextinstock with sell.inventory permission.";
  }

  return {
    ebayConfigured,
    ebayOAuthConfigured: Boolean(credentials.appId && credentials.certId && credentials.ruName),
    ebayCredentialSource: credentials.source,
    writeMode,
    storageDriver: "local",
    storagePath: imageDirectory(),
    dataPath: dataDirectory(),
    persistentStorage,
    pollSeconds: pollSeconds(),
    restockDelaySeconds: restockDelaySeconds(),
    defaultItemId: defaultItemId(),
    liveWritesAuthorized: writeMode === "live" && persistentStorage && ebayConfigured && hasLocalWriteGrant,
    liveWritesBlocker,
    discordConnected: Boolean(discordWebhookUrl()),
    discordAlerts: discordAlerts(),
    publicUrl: publicAppUrl(),
  };
}

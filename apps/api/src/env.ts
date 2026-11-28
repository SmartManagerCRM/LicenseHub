export interface Env {
  DB: D1Database;
  HUB_MASTER_KEY: string;
  HUB_KEY_PEPPER: string;
  HUB_SIGNING_PRIVATE_JWK: string;
  HUB_SIGNING_KID: string;
  BOOTSTRAP_TOKEN?: string;
  ALLOWED_ORIGIN?: string;
  PASSWORD_HASH_ITERATIONS?: string;
}

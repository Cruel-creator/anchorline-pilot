import { getPublicEnv, type EnvSource } from "@/lib/env";

/**
 * Absolute link under the stable public origin (FND-02). Links are built from
 * PUBLIC_BASE_URL only, never from per-deployment hosts, so they keep working
 * after the next deploy. Throws EnvError when PUBLIC_BASE_URL is missing.
 */
export function publicUrl(path = "/", source?: EnvSource): string {
  const base = getPublicEnv(source).PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/${path.replace(/^\/+/, "")}`;
}

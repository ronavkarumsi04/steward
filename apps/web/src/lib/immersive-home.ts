type HomeEnvironment = {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  STEWARD_IMMERSIVE_HOME?: string;
};

/** Preview the complete homepage at / without changing the approved production page. */
export function immersiveHomeEnabled(env: HomeEnvironment): boolean {
  if (env.STEWARD_IMMERSIVE_HOME !== undefined) return env.STEWARD_IMMERSIVE_HOME === "true";
  if (env.VERCEL_ENV === "production") return false;
  return env.NODE_ENV === "development" || env.VERCEL_ENV === "preview";
}

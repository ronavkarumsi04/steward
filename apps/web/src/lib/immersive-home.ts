type HomeEnvironment = {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  STEWARD_IMMERSIVE_HOME?: string;
};

/** Approved homepage at / by default; an explicit false restores the previous page. */
export function immersiveHomeEnabled(env: HomeEnvironment): boolean {
  if (env.STEWARD_IMMERSIVE_HOME !== undefined) return env.STEWARD_IMMERSIVE_HOME === "true";
  return true;
}

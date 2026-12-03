type PublicDesignEnvironment = {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  STEWARD_PUBLIC_DESIGN?: string;
  STEWARD_PUBLIC_PREVIEW?: string;
};

export function quietPublicEnabled(env: PublicDesignEnvironment): boolean {
  if (env.VERCEL_ENV === "production") return !env.STEWARD_PUBLIC_DESIGN || env.STEWARD_PUBLIC_DESIGN === "quiet";
  return env.STEWARD_PUBLIC_DESIGN === "quiet" && (
    env.NODE_ENV === "development" || env.VERCEL_ENV === "preview" || env.STEWARD_PUBLIC_PREVIEW === "true"
  );
}

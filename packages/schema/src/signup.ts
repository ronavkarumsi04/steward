import { z } from "zod";

export const WaitlistUtm = z.string().max(80).trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/).toLowerCase();

export const WaitlistJoin = z.object({
  email: z.string().trim().pipe(z.email()),
  name: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  utm_source: WaitlistUtm.optional(),
  utm_medium: WaitlistUtm.optional(),
  utm_campaign: WaitlistUtm.optional(),
});
export type WaitlistJoin = z.infer<typeof WaitlistJoin>;
export type WaitlistAttribution = Pick<WaitlistJoin, "utm_source" | "utm_medium" | "utm_campaign">;

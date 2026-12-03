# Quiet momentum public design

Slice D applies the approved `research/steward-redesign/HANDOFF.md` to the public
family. It shares the canonical palette, Manrope, opaque surfaces and full borders
with the Quiet workspace. The homepage's product scene is explicitly illustrative:
it is not live company data and has no pretend approval controls.

## Deployment controls

Vercel production uses Quiet by default. To restore the incumbent public pages,
set `STEWARD_PUBLIC_DESIGN=legacy` and redeploy the web.
Development and Vercel preview deployments still require
`STEWARD_PUBLIC_DESIGN=quiet`. A private production-mode preview also needs
`STEWARD_PUBLIC_PREVIEW=true`.

- `/`: new Quiet homepage; no Three.js download.
- `/?experience=story`: the existing free, self-hosted 3D story in the Quiet frame.
  It retains its separate query opt-in, reduced-motion/Save-Data fallbacks,
  reversible scroll, chapter navigation and resource lifecycle. Its paper stock,
  ink, binding and fonts inherit the Quiet palette.
- `/pilot`: unchanged $49 USD once terms and validated Stripe payment-link gate.
- `/pilot/waitlist`: unchanged availability, form, validation and API contract.
- Login, register, password reset/verification and invitation routes: shared access
  family; existing signup, legal acceptance, invite and redirect behavior.
- `/legal` and documents: real configured/versioned content and metadata intact.
- `/unsubscribe/[token]`: standalone no-JavaScript, no-font-request result. GET and
  POST still record suppression via the API; statuses, headers, escaping and manual
  removal fallback are unchanged. Dark mode follows the OS without JavaScript.
- Shared 404 and error boundaries: quiet recovery, existing workspace/home/reset
  paths; the error copy makes no claim about a run's outcome.

To restore the incumbent pages in preview, remove the preview opt-in and
restart/rebuild. Neither public design uses a different data migration, API
deployment, payment setting, signup configuration or workspace shell.

The production API being behind main is a separate release issue; this slice does
not conceal API errors or substitute a success state.

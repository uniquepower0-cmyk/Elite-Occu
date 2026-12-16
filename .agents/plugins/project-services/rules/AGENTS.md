# Project Service Isolation — Hospital-Occupancy-Manager-REV

This workspace uses a project-scoped Antigravity MCP plugin (`project-services`) authenticated via isolated OAuth (`~/.mcp-auth/elite-occu`) so its cloud accounts remain strictly isolated from other repositories.

## Rules
- **ALWAYS** use this project's namespaced MCP servers below instead of global MCP servers (such as the global `vercel` plugin) to avoid cross-account mistakes.
- On first use, sign into the exact account for each service when the browser OAuth prompt opens.
- **Supabase Log Query Guardrail:** Do **not** call `query_logs` on `elite-occu-supabase` unless the user explicitly asks to inspect Supabase logs. When called, always scope `iso_timestamp_start`/`iso_timestamp_end` to a narrow window (≤ 1–2 hours unless a wider range is explicitly requested), filter by `source`, select only needed columns (never `SELECT *`), and never poll `query_logs` in a loop.

## Bound Services
- **GitHub** (`elite-occu-github`): account `uniquepower0-cmyk`, repo `uniquepower0-cmyk/Elite-Occu`
- **Supabase** (`elite-occu-supabase`): locked to project ref `uuvomcxbgldgtmuqtymk`
- **Vercel** (`elite-occu-vercel`): project `elite-occu`, orgId `team_rZ0YrT2v5bdC37jAGZppqUmu`, projectId `prj_YCcJOZS3duNb4Y4VsLGnk5Cw4qjt`

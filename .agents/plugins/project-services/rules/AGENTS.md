# Project Service Isolation — Hospital-Occupancy-Manager-REV

This workspace uses a project-scoped Antigravity MCP plugin (`project-services`) authenticated via isolated OAuth (`~/.mcp-auth/elite-occu`) so its cloud accounts remain strictly isolated from other repositories.

## Rules
- **ALWAYS** use this project's namespaced MCP servers below instead of global MCP servers (such as the global `vercel` plugin) to avoid cross-account mistakes.
- On first use, sign into the exact account for each service when the browser OAuth prompt opens.

## Bound Services
- **GitHub** (`elite-occu-github`): account `uniquepower0-cmyk`, repo `uniquepower0-cmyk/Elite-Occu`
- **Supabase** (`elite-occu-supabase`): locked to project ref `uuvomcxbgldgtmuqtymk`
- **Vercel** (`elite-occu-vercel`): project `elite-occu`, orgId `team_rZ0YrT2v5bdC37jAGZppqUmu`, projectId `prj_YCcJOZS3duNb4Y4VsLGnk5Cw4qjt`

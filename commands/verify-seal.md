---
description: Verify this repo's AxioRank Coding Session Seal offline.
---

Verify the most recent AxioRank Coding Session Seal in this workspace, offline, with no
trust in AxioRank.

1. Find the newest seal under `.axiorank/` (files named `session-*.seal.json`). If none
   exists, tell the user the session has not been sealed yet. Seals are minted at the end
   of a session only when `AXIORANK_API_KEY` is set and the workspace is on the Team plan
   or higher.
2. Run:

   ```bash
   npx -y @axiorank/audit-verify coding-seal .axiorank/session-*.seal.json
   ```

3. Report the result plainly: VERIFIED or FAILED, plus the headline numbers the CLI prints
   (tool calls governed, calls blocked, detector categories). Exit code 0 means the seal is
   genuine and internally consistent; non-zero means it failed.

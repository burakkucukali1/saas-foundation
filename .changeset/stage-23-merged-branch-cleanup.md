---
'@workspace/scripts': minor
---

The PreToolUse guard allows `git push origin --delete stage/<name>` for one stage branch whose
pull request from this repository was merged and none is open, read with `gh pr list` at the time
of the command; every other deletion stays refused.

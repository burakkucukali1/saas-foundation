---
'@workspace/scripts': patch
---

The push guard lets Claude create and push one new release tag in two exact forms, which CLAUDE.md and
ADR 0014 allow only after the user confirmed that tag. Every other `git tag` command that writes is now
refused.

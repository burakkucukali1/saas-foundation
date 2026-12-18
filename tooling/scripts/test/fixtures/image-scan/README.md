# Image scan self-test fixture

`vulnerable.cdx.json` is a fictional CycloneDX SBOM with one component: `minimist@1.2.5`, which has a
CRITICAL advisory (CVE-2021-44906, prototype pollution) fixed in 1.2.6. `pnpm images:selftest` scans it
with the pinned Trivy image and expects the vulnerability gate to fail (docs/adr/0018). Nothing here is
installed or run.

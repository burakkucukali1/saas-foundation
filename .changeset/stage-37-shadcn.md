---
'@workspace/ui': minor
'@workspace/design-tokens': minor
'@workspace/web': minor
'@workspace/web-core': patch
'@workspace/eslint-config': minor
---

The components are shadcn/ui's, installed with the shadcn CLI and themed only from the theme file
(docs/adr/0041). The theme file's colour keys are shadcn's variable names (`surface` → `card`,
`danger` → `destructive`, and new `popover`, `secondary`, `accent`), and `themeCss` writes them to
`:root` with an `@theme inline` mapping. `Select` became `NativeSelect`. The lint rule
`theme/no-literal-styles` allows arbitrary variants such as `[&_svg]:`. The page's CSP allows the one
style attribute that Radix's checkbox needs, by its hash.

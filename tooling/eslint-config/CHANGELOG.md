# @workspace/eslint-config

## 1.0.0

### Minor Changes

- ebd2492: The components are shadcn/ui's, installed with the shadcn CLI and themed only from the theme file
  (docs/adr/0041). The theme file's colour keys are shadcn's variable names (`surface` → `card`,
  `danger` → `destructive`, and new `popover`, `secondary`, `accent`), and `themeCss` writes them to
  `:root` with an `@theme inline` mapping. `Select` became `NativeSelect`. The lint rule
  `theme/no-literal-styles` allows arbitrary variants such as `[&_svg]:`. The page's CSP allows the one
  style attribute that Radix's checkbox needs, by its hash.

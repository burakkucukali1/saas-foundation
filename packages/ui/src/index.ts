// Every component of the package (shadcn/ui, docs/adr/0041). Apps import from here or from
// `@workspace/ui/components/<name>`, as shadcn/ui's CLI writes it.
export { Alert, AlertDescription, AlertTitle } from './components/alert.tsx';
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './components/alert-dialog.tsx';
export {
  Header,
  NavLink,
  Sidebar,
  SidebarHeading,
  SkipLink,
  type NavLinkProps,
  type SidebarProps,
} from './components/app-frame.tsx';
export { Badge, badgeVariants } from './components/badge.tsx';
export { Button, buttonVariants, type ButtonProps } from './components/button.tsx';
export {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './components/card.tsx';
export { Checkbox } from './components/checkbox.tsx';
// The parts of shadcn/ui's DropdownMenu that the app's menus use (docs/adr/0043). The file holds
// all of shadcn's; export another part here when a page needs it, with a specimen in the gallery
// (or, for a part of an open menu, in test-browser/open-menu.tsx and its test), including a `dark`
// value for each of its `dark:` classes, such as DropdownMenuItem's destructive focus.
export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/dropdown-menu.tsx';
export { Input } from './components/input.tsx';
export { Label } from './components/label.tsx';
export {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from './components/native-select.tsx';
// Sonner's toasts (docs/adr/0049). The web app calls `toast` in one place, its useToasts.
export { Toaster, toast, type ToasterLabels } from './components/sonner.tsx';
export { cn } from './lib/utils.ts';

import { AppShell } from "@/components/layout/app-shell";
import { ArrLanguagePage } from "@/components/arr-language/arr-language-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return <AppShell noScroll><ArrLanguagePage /></AppShell>;
}

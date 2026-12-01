import { buildMetadata } from "../../../lib/seo";

export const metadata = buildMetadata({
  title: "Nosotros",
  description:
    "Parallly es un producto de Parallext LLC. Conoce quién lo construye, dónde está registrada la empresa y cómo contactarnos.",
  path: "/nosotros",
});

export default function AboutLayout({ children }: { children: React.ReactNode }) {
  return children;
}

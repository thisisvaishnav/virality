import type { ComponentPropsWithoutRef } from "react";
import desktop from "../../assets/hero-surfer.webp";
import mobile from "../../assets/hero-surfer-960.webp";

// React can set img.src before insertion into the picture. Keep that fallback inline.
const PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

type SurferPreviewImageProps = Omit<ComponentPropsWithoutRef<"img">, "src" | "srcSet"> & {
  desktopOnly?: boolean;
};

export function SurferPreviewImage({ desktopOnly = false, ...props }: SurferPreviewImageProps) {
  return (
    <picture style={{ display: "contents" }}>
      <source media="not all and (max-width: 639px)" srcSet={desktop} />
      {!desktopOnly && <source srcSet={mobile} />}
      <img {...props} src={PLACEHOLDER} />
    </picture>
  );
}

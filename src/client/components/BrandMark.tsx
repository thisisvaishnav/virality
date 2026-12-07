import { ViralityPixelLogo } from "./ui/index.js";

export interface BrandMarkProps {
  size?: number;
}

export function BrandMark({ size = 28 }: BrandMarkProps = {}) {
  return <ViralityPixelLogo size={size} />;
}

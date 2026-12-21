import { SvgXml } from "react-native-svg";

import { WEB_ICONS, type WebIconName } from "./web-icons";

type Props = {
  name: WebIconName;
  /** Fills the icon's `currentColor` parts. */
  color?: string;
  width?: number;
  height?: number;
};

// One of the web client's icons (generated into web-icons.ts by scripts/sync-web-icons.tsx).
// Give width or height or both; the other follows the icon's viewBox aspect ratio.
export function WebIcon({ name, color, width, height }: Props) {
  const xml = WEB_ICONS[name];
  const ratio = aspectRatio(xml);
  return (
    <SvgXml
      xml={xml}
      color={color}
      width={width ?? (height ?? 24) * ratio}
      height={height ?? (width ?? 24) / ratio}
    />
  );
}

/** width / height from the root `viewBox`. */
export function aspectRatio(xml: string): number {
  const [, , w, h] = (xml.match(/viewBox="([^"]+)"/)?.[1] ?? "0 0 1 1")
    .split(/[\s,]+/)
    .map(Number);
  return w > 0 && h > 0 ? w / h : 1;
}

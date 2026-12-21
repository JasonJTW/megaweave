// The web client's brand palette (client/tailwind.config.ts) and type (D-DIN PRO), so the
// app's screens match the mobile web layout.

export const Brand = {
  forest: "#3C6432",
  forestDark: "#23361A",
  primary: "#3B6232",
  primary75: "#6C8965",
  primary15: "#E2E7E0",
  primary5: "#F4F5F3",
  secondary: "#EAEBE6",
  stone: "#B2A986",
  gold: "#FAB40F",
  goldLight: "#FADC78",
  goldBadge: "#F0AF1E",
  redDark: "#C05421",
  redLight: "#FAA06C",
  blue: "#5AAFA0",
  white: "#FFFFFF",
  gray800: "#1F2937",
  gray700: "#374151",
  gray300: "#D1D5DB",
  gray100: "#F3F4F6",
  placeholder: "#888888",
} as const;

// PostScript names of the fonts embedded by the expo-font plugin (app.json). iOS picks a
// weight by name, so each weight is its own family; CJK text falls back to the system font.
export const DDin = {
  regular: "D-DIN-PRO-Regular",
  medium: "D-DIN-PRO-Medium",
  semibold: "D-DIN-PRO-SemiBold",
  bold: "D-DIN-PRO-Bold",
} as const;

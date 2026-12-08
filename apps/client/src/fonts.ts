import { Geist, JetBrains_Mono } from "next/font/google";

/**
 * Lookout's fallback face. The interface font is the platform's own (`--font-sans` in globals.css), as in Lookout's
 * clients - Geist only fills in where there's no system UI font to ask for by name.
 */
export const geist = Geist({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"]
});

export const jetBrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"]
});
